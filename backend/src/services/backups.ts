import fs from 'node:fs';
import path from 'node:path';
import { badRequest, conflict, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import type { BackupKind, BackupRow, ServerRow } from '../types.js';
import { parseProperties } from '../minecraft/properties.js';
import { newId, nowIso, slugify, timestampForFile, rmrf } from '../util.js';
import { createZipArchive, extractZipSafely } from './zip.js';

export interface BackupActor {
  user?: { id: string; username: string } | null;
  ip?: string | null;
}

export type CreateBackupKind = Extract<BackupKind, 'world' | 'full' | 'auto' | 'pre_change'>;

export class BackupService {
  constructor(private readonly ctx: AppContext) {}

  backupsDir(serverId: string): string {
    return path.join(this.ctx.config.dataDir, 'backups', serverId);
  }

  backupPath(backup: BackupRow): string {
    return path.join(this.backupsDir(backup.server_id), path.basename(backup.filename));
  }

  list(serverId: string): BackupRow[] {
    return this.ctx.db
      .prepare('SELECT * FROM backups WHERE server_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(serverId) as BackupRow[];
  }

  get(serverId: string, backupId: string): BackupRow {
    const row = this.ctx.db.prepare('SELECT * FROM backups WHERE id = ? AND server_id = ?').get(backupId, serverId) as
      | BackupRow
      | undefined;
    if (!row) throw notFound('Backup not found');
    if (row.local_present && !fs.existsSync(this.backupPath(row))) {
      row.local_present = 0;
      this.ctx.db.prepare('UPDATE backups SET local_present = 0 WHERE id = ?').run(row.id);
    }
    return row;
  }

  private worldTargets(serverDir: string): string[] {
    let levelName = 'world';
    try {
      const props = parseProperties(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8'));
      const value = props.map['level-name'];
      if (value && /^[A-Za-z0-9_.-]{1,64}$/.test(value) && value !== '.' && value !== '..') levelName = value;
    } catch {
      // Use default level name.
    }
    const names = [...new Set([levelName, `${levelName}_nether`, `${levelName}_the_end`])];
    return names.filter((n) => {
      try {
        return fs.statSync(path.join(serverDir, n)).isDirectory();
      } catch {
        return false;
      }
    });
  }

  /** Creates a zip backup. World backups contain the world folders, all other kinds contain the full server folder. */
  async create(
    server: ServerRow,
    kind: CreateBackupKind,
    opts: { actor?: BackupActor; note?: string | null; skipDrive?: boolean } = {},
  ): Promise<BackupRow> {
    const now = this.ctx.now();
    const serverDir = this.ctx.servers.serverDir(server.id);
    const base = slugify(server.name);
    const stamp = timestampForFile(now);
    const fileKind = kind === 'auto' ? 'scheduled' : kind === 'pre_change' ? 'pre-change' : kind;
    const dir = this.backupsDir(server.id);
    await fs.promises.mkdir(dir, { recursive: true });

    const id = newId();
    let filename = `${base}-${fileKind}-${stamp}.zip`;
    let guard = 0;
    while (fs.existsSync(path.join(dir, filename)) && guard++ < 50) {
      filename = `${base}-${fileKind}-${stamp}-${id.slice(0, 6)}.zip`;
    }
    const outPath = path.join(dir, filename);
    const worldOnly = kind === 'world' || kind === 'full' ? kind === 'world' : false;

    if (worldOnly) {
      const targets = this.worldTargets(serverDir);
      if (!targets.length) {
        throw badRequest('World folder not found yet. Start the server once so the world is generated, then create a backup.');
      }
      await createZipArchive(serverDir, targets, outPath);
    } else if (kind === 'full') {
      await createZipArchive(serverDir, 'full', outPath);
    } else {
      // auto / pre_change backups always contain the complete server folder
      await createZipArchive(serverDir, 'full', outPath);
    }

    // Optional at-rest encryption: the zip bytes are encrypted with AES-256-GCM using the panel secret key.
    const encrypt = server.encrypt_backups === 1;
    if (encrypt) {
      const plain = await fs.promises.readFile(outPath);
      await fs.promises.writeFile(outPath, this.ctx.secretBox.encryptBuffer(plain));
    }
    const size = (await fs.promises.stat(outPath)).size;
    const createdAt = nowIso(now);
    this.ctx.db
      .prepare(
        `INSERT INTO backups (id, server_id, filename, kind, size, created_at, note, local_present, encrypted)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(id, server.id, filename, kind, size, createdAt, opts.note ?? null, encrypt ? 1 : 0);

    this.ctx.audit.log({
      user: opts.actor?.user ?? null,
      action: 'backup.create',
      server,
      details: `${kind} backup ${filename} (${size} bytes${encrypt ? ', encrypted' : ''})`,
      ip: opts.actor?.ip ?? null,
    });

    if (kind === 'auto' || kind === 'pre_change') {
      await this.pruneLocal(server).catch((err) => this.ctx.log?.warn?.({ err }, 'Local backup retention failed'));
    }

    if (!opts.skipDrive && server.drive_backup_enabled && this.ctx.drive.isConnected()) {
      try {
        await this.uploadToDrive(server, this.get(server.id, id), opts.actor);
      } catch (err) {
        this.ctx.audit.log({
          user: opts.actor?.user ?? null,
          action: 'backup.drive_upload_failed',
          server,
          details: (err as Error).message,
          ip: opts.actor?.ip ?? null,
        });
      }
    }
    return this.get(server.id, id);
  }

  private async assertStopped(server: ServerRow): Promise<void> {
    const status = await this.ctx.servers.getStatus(server);
    if (status.state !== 'offline' && status.state !== 'install_failed') {
      throw conflict('Stop the server before restoring a backup.', 'SERVER_RUNNING');
    }
  }

  /** Restores a local zip into the server folder. The server must be stopped. */
  async restore(server: ServerRow, backup: BackupRow, opts: { actor?: BackupActor; skipStopCheck?: boolean } = {}): Promise<void> {
    if (!backup.local_present) throw badRequest('This backup is not stored on the panel. Restore it from Google Drive instead.');
    const zipPath = this.backupPath(backup);
    if (!fs.existsSync(zipPath)) throw notFound('Backup file is missing on disk');
    if (!opts.skipStopCheck) await this.assertStopped(server);

    const serverDir = this.ctx.servers.serverDir(server.id);
    const tmpDir = path.join(serverDir, '.realmpanel', `restore-${newId()}`);
    await fs.promises.mkdir(tmpDir, { recursive: true });
    let encryptedZipCopy: string | null = null;
    try {
      let sourceZip = zipPath;
      const raw = await fs.promises.readFile(zipPath);
      if (backup.encrypted === 1 || this.ctx.secretBox.isEncryptedBuffer(raw)) {
        // Encrypted backup: decrypt to a temporary zip inside the private .realmpanel folder.
        sourceZip = path.join(serverDir, '.realmpanel', `decrypt-${newId()}.zip`);
        await fs.promises.writeFile(sourceZip, this.ctx.secretBox.decryptBuffer(raw));
        encryptedZipCopy = sourceZip;
      }
      await extractZipSafely(sourceZip, tmpDir);
      const entries = await fs.promises.readdir(tmpDir);
      if (!entries.length) throw badRequest('The backup archive is empty');
      // World backups only replace the world folders they contain, so plugins, jars and settings are kept.
      // Full backups make the folder match the archive exactly: everything except .realmpanel is replaced.
      const isWorldOnly = backup.kind === 'world';
      if (!isWorldOnly) {
        for (const current of await fs.promises.readdir(serverDir)) {
          if (current === '.realmpanel') continue;
          await fs.promises.rm(path.join(serverDir, current), { recursive: true, force: true });
        }
      }
      for (const entry of entries) {
        if (entry === '.realmpanel') continue;
        const target = path.join(serverDir, entry);
        if (isWorldOnly) await fs.promises.rm(target, { recursive: true, force: true });
        await fs.promises.rename(path.join(tmpDir, entry), target);
      }
    } finally {
      if (encryptedZipCopy) await fs.promises.rm(encryptedZipCopy, { force: true }).catch(() => undefined);
      rmrf(tmpDir);
    }

    this.ctx.audit.log({
      user: opts.actor?.user ?? null,
      action: 'backup.restore',
      server,
      details: `restored ${backup.kind} backup ${backup.filename}`,
      ip: opts.actor?.ip ?? null,
    });
  }

  /** Deletes the local copy. A Drive-only copy is kept (and the record stays as a Drive backup). */
  async removeLocal(server: ServerRow, backup: BackupRow, actor?: BackupActor, reason = 'deleted by user'): Promise<void> {
    const file = this.backupPath(backup);
    await fs.promises.rm(file, { force: true });
    if (backup.drive_file_id) {
      this.ctx.db.prepare('UPDATE backups SET local_present = 0 WHERE id = ?').run(backup.id);
    } else {
      this.ctx.db.prepare('DELETE FROM backups WHERE id = ?').run(backup.id);
    }
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'backup.delete',
      server,
      details: `${backup.kind} backup ${backup.filename} (${reason})`,
      ip: actor?.ip ?? null,
    });
  }

  async uploadToDrive(server: ServerRow, backup: BackupRow, actor?: BackupActor): Promise<BackupRow> {
    if (!backup.local_present) throw badRequest('The local backup file is no longer available');
    const file = this.backupPath(backup);
    if (!fs.existsSync(file)) throw notFound('Backup file is missing on disk');
    const res = await this.ctx.drive.uploadBackup(
      { id: backup.id, serverId: server.id, serverName: server.name },
      file,
      backup.filename,
      backup.size,
    );
    this.ctx.db
      .prepare('UPDATE backups SET drive_file_id = ?, drive_uploaded_at = ?, drive_size = ? WHERE id = ?')
      .run(res.fileId, res.uploadedAt, res.size, backup.id);
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'backup.drive_upload',
      server,
      details: `uploaded ${backup.filename} to Google Drive`,
      ip: actor?.ip ?? null,
    });
    const updated = this.get(server.id, backup.id);
    await this.pruneDrive(server).catch((err) => this.ctx.log?.warn?.({ err }, 'Drive backup retention failed'));
    return updated;
  }

  async removeFromDrive(server: ServerRow, backup: BackupRow, actor?: BackupActor, reason = 'deleted by user'): Promise<void> {
    if (!backup.drive_file_id) throw badRequest('This backup is not stored in Google Drive');
    await this.ctx.drive.deleteFile(backup.drive_file_id);
    this.ctx.db
      .prepare('UPDATE backups SET drive_file_id = NULL, drive_uploaded_at = NULL, drive_size = NULL WHERE id = ?')
      .run(backup.id);
    if (!backup.local_present) this.ctx.db.prepare('DELETE FROM backups WHERE id = ?').run(backup.id);
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'backup.drive_delete',
      server,
      details: `deleted ${backup.filename} from Google Drive (${reason})`,
      ip: actor?.ip ?? null,
    });
  }

  /** Downloads a Drive backup, keeps a local copy and restores it. */
  async restoreFromDrive(server: ServerRow, backup: BackupRow, opts: { actor?: BackupActor } = {}): Promise<BackupRow> {
    if (!backup.drive_file_id) throw badRequest('This backup is not stored in Google Drive');
    await this.assertStopped(server);
    const dir = this.backupsDir(server.id);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmpPath = path.join(dir, `.download-${backup.id}.zip`);
    try {
      await this.ctx.drive.downloadFile(backup.drive_file_id, tmpPath);
      const size = (await fs.promises.stat(tmpPath)).size;
      if (size === 0) throw badRequest('The Google Drive backup is empty');
      const head = Buffer.alloc(6);
      const fd = await fs.promises.open(tmpPath, 'r');
      try {
        await fd.read(head, 0, 6, 0);
      } finally {
        await fd.close();
      }
      const isEnc = head.toString('ascii') === 'RPENC1';
      await fs.promises.rename(tmpPath, this.backupPath(backup));
      this.ctx.db.prepare('UPDATE backups SET local_present = 1, size = ?, encrypted = ? WHERE id = ?').run(size, isEnc ? 1 : 0, backup.id);
    } finally {
      await fs.promises.rm(tmpPath, { force: true });
    }
    const updated = this.get(server.id, backup.id);
    await this.restore(server, updated, { actor: opts.actor, skipStopCheck: true });
    this.ctx.audit.log({
      user: opts.actor?.user ?? null,
      action: 'backup.drive_restore',
      server,
      details: `restored ${backup.filename} from Google Drive`,
      ip: opts.actor?.ip ?? null,
    });
    return updated;
  }

  /** Keeps only the newest N automatic/pre-change backups on disk (manual backups are never pruned). */
  async pruneLocal(server: ServerRow): Promise<number> {
    const keep = Math.min(Math.max(server.auto_backup_retention, 1), 100);
    const rows = this.ctx.db
      .prepare(
        `SELECT * FROM backups WHERE server_id = ? AND kind IN ('auto','pre_change') AND local_present = 1
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(server.id) as BackupRow[];
    let removed = 0;
    for (const row of rows.slice(keep)) {
      await this.removeLocal(server, row, undefined, 'retention limit');
      removed++;
    }
    return removed;
  }

  /** Keeps only the newest N Drive backups for a server. */
  async pruneDrive(server: ServerRow): Promise<number> {
    const keep = Math.min(Math.max(server.drive_retention, 1), 100);
    const rows = this.ctx.db
      .prepare(
        `SELECT * FROM backups WHERE server_id = ? AND drive_file_id IS NOT NULL
         ORDER BY COALESCE(drive_uploaded_at, created_at) DESC, rowid DESC`,
      )
      .all(server.id) as BackupRow[];
    let removed = 0;
    for (const row of rows.slice(keep)) {
      try {
        await this.removeFromDrive(server, row, undefined, 'retention limit');
        removed++;
      } catch (err) {
        this.ctx.log?.warn?.({ err, backupId: row.id }, 'Failed to prune Drive backup');
      }
    }
    return removed;
  }
}
