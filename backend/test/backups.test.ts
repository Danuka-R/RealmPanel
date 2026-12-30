import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractZipSafely } from '../src/services/zip.js';
import {
  MOCK_DRIVE_CLIENT_SECRET,
  authHeaders,
  buildRawZip,
  connectDrive,
  createServer,
  createTestApp,
  power,
  setupAdmin,
  waitForState,
  type TestApp,
} from './helpers.js';

function zipEntries(file: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('could not open zip'));
      const names: string[] = [];
      zip.on('entry', (entry: yauzl.Entry) => {
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', () => resolve(names));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

describe('backups: create, restore, download, delete, retention and Google Drive', () => {
  let t: TestApp;
  let adminToken: string;
  let serverId: string;
  let serverDir: string;
  let outsideTarget: string;

  beforeAll(async () => {
    t = await createTestApp();
    adminToken = (await setupAdmin(t.app)).token;
    serverId = (await createServer(t.app, adminToken, { name: 'Backup Server', type: 'paper', mcVersion: '1.21.11' })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    outsideTarget = path.join(t.dir, 'outside-target.txt');
    fs.writeFileSync(outsideTarget, 'outside', 'utf8');
  });

  afterAll(async () => {
    await t.close();
  });

  const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(adminToken), payload: payload as never });

  it('starts with no backups and refuses a world backup before a world exists', async () => {
    const list = await req('GET', `/api/servers/${serverId}/backups`);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ backups: [], driveConnected: false, driveBackupEnabled: false, serverRunning: false });

    const world = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'world' });
    expect(world.statusCode).toBe(400);
    expect(world.json().error).toMatch(/World folder not found/);

    const bad = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'everything' });
    expect(bad.statusCode).toBe(400);
  });

  it('creates a full zip backup, lists it, downloads it and the zip excludes panel-internal files', async () => {
    const marker = path.join(serverDir, '.realmpanel', 'internal-marker.txt');
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, 'do not back up', 'utf8');
    fs.mkdirSync(path.join(serverDir, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'plugins', 'hello.jar'), 'jar-bytes', 'utf8');
    fs.writeFileSync(path.join(serverDir, 'config-note.txt'), 'original note', 'utf8');

    const created = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full', note: '  before   upgrade\nplease  ' });
    expect(created.statusCode, created.body).toBe(201);
    const backup = created.json().backup;
    expect(backup).toMatchObject({ kind: 'full', hasLocal: true, hasDrive: false, server_id: serverId, note: 'before upgrade please' });
    expect(backup.filename).toMatch(/^backup-server-full-\d{8}-\d{6}\.zip$/);
    expect(backup.size).toBeGreaterThan(0);

    const file = t.app.ctx.backups.backupPath(backup);
    expect(fs.existsSync(file)).toBe(true);
    const entries = await zipEntries(file);
    expect(entries).toContain('server.properties');
    expect(entries).toContain('config-note.txt');
    expect(entries).toContain('plugins/hello.jar');
    expect(entries.some((e) => e.startsWith('.realmpanel'))).toBe(false);
    expect(entries).not.toContain('backups');

    const list = await req('GET', `/api/servers/${serverId}/backups`);
    expect(list.json().backups).toHaveLength(1);
    expect(list.json().backups[0].id).toBe(backup.id);

    const dl = await req('GET', `/api/servers/${serverId}/backups/${backup.id}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toContain('application/zip');
    expect(String(dl.headers['content-disposition'])).toContain(backup.filename);
    expect(dl.rawPayload.length).toBe(backup.size);
    expect(dl.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });

  it('restores a full backup exactly, after the user modified and added files', async () => {
    const list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<{ id: string; kind: string }>;
    const full = list.find((b) => b.kind === 'full')!;

    fs.writeFileSync(path.join(serverDir, 'config-note.txt'), 'changed after backup', 'utf8');
    fs.writeFileSync(path.join(serverDir, 'added-later.txt'), 'should disappear after restore', 'utf8');
    fs.writeFileSync(path.join(serverDir, 'plugins', 'hello.jar'), 'corrupted', 'utf8');
    fs.rmSync(path.join(serverDir, 'ops.json'), { force: true });

    const restore = await req('POST', `/api/servers/${serverId}/backups/${full.id}/restore`);
    expect(restore.statusCode, restore.body).toBe(200);
    expect(restore.json()).toEqual({ ok: true });

    expect(fs.readFileSync(path.join(serverDir, 'config-note.txt'), 'utf8')).toBe('original note');
    expect(fs.readFileSync(path.join(serverDir, 'plugins', 'hello.jar'), 'utf8')).toBe('jar-bytes');
    expect(fs.existsSync(path.join(serverDir, 'added-later.txt'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, '.realmpanel'))).toBe(true);
    // No leftover restore temp folders.
    expect(fs.readdirSync(path.join(serverDir, '.realmpanel')).filter((n) => n.startsWith('restore-'))).toEqual([]);

    const audit = t.app.ctx.audit.list({ action: 'backup.restore', limit: 10 });
    expect(audit.entries.some((e) => e.server_id === serverId)).toBe(true);
  });

  it('creates and restores a world-only backup without touching plugins or settings', async () => {
    const worldDir = path.join(serverDir, 'world');
    fs.mkdirSync(path.join(worldDir, 'region'), { recursive: true });
    fs.writeFileSync(path.join(worldDir, 'level.dat'), 'level-v1', 'utf8');
    fs.writeFileSync(path.join(worldDir, 'region', 'r.0.0.mca'), 'chunk-v1', 'utf8');
    const netherDir = path.join(serverDir, 'world_nether');
    fs.mkdirSync(netherDir, { recursive: true });
    fs.writeFileSync(path.join(netherDir, 'DIM-1'), 'nether-v1', 'utf8');

    const created = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'world' });
    expect(created.statusCode, created.body).toBe(201);
    const backup = created.json().backup;
    const entries = await zipEntries(t.app.ctx.backups.backupPath(backup));
    expect(entries).toContain('world/level.dat');
    expect(entries).toContain('world/region/r.0.0.mca');
    expect(entries.some((e) => e.startsWith('world_nether/'))).toBe(true);
    expect(entries).not.toContain('server.properties');
    expect(entries.some((e) => e.startsWith('plugins/'))).toBe(false);

    // Change the world, the plugins and server.properties.
    fs.writeFileSync(path.join(worldDir, 'level.dat'), 'level-v2', 'utf8');
    fs.writeFileSync(path.join(worldDir, 'region', 'r.0.0.mca'), 'chunk-v2', 'utf8');
    fs.writeFileSync(path.join(worldDir, 'region', 'r.9.9.mca'), 'chunk-new', 'utf8');
    fs.rmSync(netherDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(serverDir, 'plugins', 'extra.jar'), 'extra plugin', 'utf8');
    const propsBefore = fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8');

    const restore = await req('POST', `/api/servers/${serverId}/backups/${backup.id}/restore`);
    expect(restore.statusCode, restore.body).toBe(200);
    expect(fs.readFileSync(path.join(worldDir, 'level.dat'), 'utf8')).toBe('level-v1');
    expect(fs.readFileSync(path.join(worldDir, 'region', 'r.0.0.mca'), 'utf8')).toBe('chunk-v1');
    expect(fs.existsSync(path.join(worldDir, 'region', 'r.9.9.mca'))).toBe(false);
    expect(fs.readFileSync(path.join(netherDir, 'DIM-1'), 'utf8')).toBe('nether-v1');
    // Non-world files are kept.
    expect(fs.readFileSync(path.join(serverDir, 'plugins', 'extra.jar'), 'utf8')).toBe('extra plugin');
    expect(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8')).toBe(propsBefore);
    expect(fs.existsSync(path.join(serverDir, 'config-note.txt'))).toBe(true);
  });

  it('refuses to restore while the server is running or when the backup is missing', async () => {
    const list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<{ id: string; kind: string }>;
    const world = list.find((b) => b.kind === 'world')!;

    await power(t.app, adminToken, serverId, 'start');
    await waitForState(t.app, adminToken, serverId, 'online');
    try {
      const running = await req('POST', `/api/servers/${serverId}/backups/${world.id}/restore`);
      expect(running.statusCode).toBe(409);
      expect(running.json().code).toBe('SERVER_RUNNING');
      // Backup while running is allowed.
      const whileRunning = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'world' });
      expect(whileRunning.statusCode).toBe(201);
    } finally {
      await power(t.app, adminToken, serverId, 'stop');
      await waitForState(t.app, adminToken, serverId, 'offline');
    }

    const missingBackup = await req('POST', `/api/servers/${serverId}/backups/nope/restore`);
    expect(missingBackup.statusCode).toBe(404);

    // Another server's backup id cannot be restored on this server.
    const other = await createServer(t.app, adminToken, { name: 'Other Server', type: 'paper', mcVersion: '1.21.11' });
    const otherBackup = (await req('POST', `/api/servers/${other.id as string}/backups`, { kind: 'full' })).json().backup;
    const cross = await req('POST', `/api/servers/${serverId}/backups/${otherBackup.id}/restore`);
    expect(cross.statusCode).toBe(404);
    const crossDl = await req('GET', `/api/servers/${serverId}/backups/${otherBackup.id}/download`);
    expect(crossDl.statusCode).toBe(404);

    // A backup file that vanished from disk is reported clearly and listing marks it as no longer local.
    const extra = (await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full' })).json().backup;
    fs.rmSync(t.app.ctx.backups.backupPath(extra), { force: true });
    const gone = await req('GET', `/api/servers/${serverId}/backups/${extra.id}/download`);
    expect([400, 409]).toContain(gone.statusCode);
  });

  it('deletes backups from disk and database', async () => {
    const created = (await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full' })).json().backup;
    const file = t.app.ctx.backups.backupPath(created);
    expect(fs.existsSync(file)).toBe(true);
    const del = await req('DELETE', `/api/servers/${serverId}/backups/${created.id}`);
    expect(del.statusCode).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
    const list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<{ id: string }>;
    expect(list.some((b) => b.id === created.id)).toBe(false);
    expect((await req('DELETE', `/api/servers/${serverId}/backups/${created.id}`)).statusCode).toBe(404);
  });

  it('prunes automatic backups by the retention limit but never deletes manual backups', async () => {
    const patch = await req('PATCH', `/api/servers/${serverId}`, { autoBackupRetention: 2 });
    expect(patch.statusCode).toBe(200);
    const server = t.app.ctx.servers.getServerRow(serverId)!;

    for (let i = 0; i < 4; i++) {
      await t.app.ctx.backups.create(server, 'auto', { note: `auto ${i}` });
      await new Promise((r) => setTimeout(r, 5));
    }
    const rows = t.app.ctx.backups.list(serverId);
    const autos = rows.filter((b) => b.kind === 'auto');
    expect(autos).toHaveLength(2);
    expect(autos.map((b) => b.note).sort()).toEqual(['auto 2', 'auto 3']);
    for (const b of autos) expect(fs.existsSync(t.app.ctx.backups.backupPath(b))).toBe(true);
    // Manual backups from earlier tests are still there.
    expect(rows.filter((b) => b.kind === 'full').length).toBeGreaterThan(0);
    expect(rows.filter((b) => b.kind === 'world').length).toBeGreaterThan(0);
  });

  it('extracts zips safely (zip-slip, absolute paths and symlink entries are rejected or skipped)', async () => {
    const destParent = fs.mkdtempSync(path.join(os.tmpdir(), 'realmpanel-zip-'));
    const dest = path.join(destParent, 'extract');
    fs.mkdirSync(dest);
    try {
      // Path traversal entry: the whole archive is rejected before anything is kept.
      const slipZip = path.join(t.dir, 'slip.zip');
      fs.writeFileSync(
        slipZip,
        buildRawZip([
          { name: 'world/ok.txt', data: 'fine' },
          { name: '../../zip-slip.txt', data: 'evil' },
        ]),
      );
      // yauzl rejects ".." entry names (and our own check rejects any that slip through). Entries read
      // before the hostile one may have landed in the throw-away staging folder, which restore() deletes.
      await expect(extractZipSafely(slipZip, dest)).rejects.toThrow(/invalid relative path|traversal/i);
      expect(fs.existsSync(path.join(destParent, 'zip-slip.txt'))).toBe(false);
      expect(fs.existsSync(path.join(t.dir, 'zip-slip.txt'))).toBe(false);

      // Absolute and backslash entries are rejected too.
      for (const badName of ['/etc/evil.txt', 'C:/evil.txt', 'world\\..\\..\\evil.txt']) {
        const z = path.join(t.dir, `bad-${Math.random().toString(36).slice(2)}.zip`);
        fs.writeFileSync(z, buildRawZip([{ name: badName, data: 'evil' }]));
        await expect(extractZipSafely(z, dest), badName).rejects.toThrow();
      }

      // Symlink entries and panel-internal entries are skipped; normal entries still extract.
      const mixedZip = path.join(t.dir, 'mixed.zip');
      fs.writeFileSync(
        mixedZip,
        buildRawZip([
          { name: 'world/level.dat', data: 'level' },
          { name: 'link', data: outsideTarget, unixMode: 0o120777 },
          { name: '.realmpanel/state.json', data: '{}' },
        ]),
      );
      await expect(extractZipSafely(mixedZip, dest)).resolves.toBeUndefined();
      expect(fs.readFileSync(path.join(dest, 'world', 'level.dat'), 'utf8')).toBe('level');
      expect(fs.existsSync(path.join(dest, 'link'))).toBe(false);
      expect(fs.existsSync(path.join(dest, '.realmpanel'))).toBe(false);
    } finally {
      fs.rmSync(destParent, { recursive: true, force: true });
    }
  });

  describe('Google Drive', () => {
    it('stores OAuth credentials and tokens encrypted and never exposes them', async () => {
      const status = await connectDrive(t.app, adminToken);
      expect(status).toMatchObject({ configured: true, connected: true, email: 'backups@example.com', hasClientSecret: true, scope: 'https://www.googleapis.com/auth/drive.file' });
      const publicUrl = await req('GET', '/api/drive/status');
      expect(publicUrl.statusCode).toBe(200);
      const bodyText = publicUrl.body;
      expect(bodyText).not.toContain(MOCK_DRIVE_CLIENT_SECRET);
      expect(bodyText).not.toContain('mock-refresh-token');
      expect(bodyText).not.toContain('mock-access-token');
      expect(bodyText).not.toContain('client_secret');

      // Raw SQLite values are ciphertext, not plaintext.
      const rows = t.app.ctx.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
      const map = new Map(rows.map((r) => [r.key, r.value]));
      for (const key of ['drive_client_secret', 'drive_refresh_token', 'drive_access_token']) {
        const v = map.get(key);
        expect(v, key).toBeTruthy();
        expect(v, key).not.toContain('mock');
        expect(v, key).not.toContain(MOCK_DRIVE_CLIENT_SECRET);
        expect(v, key).toMatch(/^enc:v1:/);
      }
      // The encryption key file is private.
      const keyFile = path.join(t.dir, 'secret.key');
      expect(fs.existsSync(keyFile)).toBe(true);
      if (process.platform !== 'win32') expect(fs.statSync(keyFile).mode & 0o077).toBe(0);
    });

    it('validates the OAuth callback state (single use, unknown, expired) and serves an HTML page', async () => {
      const authUrl = new URL((await req('GET', '/api/drive/auth-url')).json().url);
      expect(authUrl.hostname).toBe('accounts.google.com');
      expect(authUrl.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authUrl.searchParams.get('redirect_uri')).toMatch(/\/api\/drive\/callback$/);
      expect(authUrl.searchParams.get('client_secret')).toBeNull();
      const state = authUrl.searchParams.get('state')!;

      const unknown = await t.app.inject({ method: 'GET', url: '/api/drive/callback?code=x&state=not-a-state', headers: { accept: 'application/json' } });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.json().code).toBe('OAUTH_STATE');

      const noParams = await t.app.inject({ method: 'GET', url: '/api/drive/callback' });
      expect(noParams.statusCode).toBe(400);

      const denied = await t.app.inject({ method: 'GET', url: '/api/drive/callback?error=access_denied&error_description=User+denied', headers: { accept: 'text/html' } });
      expect(denied.statusCode).toBe(400);
      expect(denied.headers['content-type']).toContain('text/html');
      expect(denied.body).toContain('Google Drive connection failed');

      // Valid state with HTML accept: page closes the popup and reports success.
      const ok = await t.app.inject({ method: 'GET', url: `/api/drive/callback?code=abc&state=${encodeURIComponent(state)}`, headers: { accept: 'text/html' } });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toContain('text/html');
      expect(ok.body).toContain('Connected as backups@example.com');

      // Replaying the same state fails.
      const replay = await t.app.inject({ method: 'GET', url: `/api/drive/callback?code=abc&state=${encodeURIComponent(state)}`, headers: { accept: 'application/json' } });
      expect(replay.statusCode).toBe(400);
      expect(replay.json().code).toBe('OAUTH_STATE');

      // Expired state.
      const authUrl2 = new URL((await req('GET', '/api/drive/auth-url')).json().url);
      const state2 = authUrl2.searchParams.get('state')!;
      t.app.ctx.db.prepare('UPDATE oauth_states SET expires_at = ? WHERE state = ?').run('2000-01-01T00:00:00.000Z', state2);
      const expired = await t.app.inject({ method: 'GET', url: `/api/drive/callback?code=abc&state=${encodeURIComponent(state2)}`, headers: { accept: 'application/json' } });
      expect(expired.statusCode).toBe(400);
      expect(expired.json().code).toBe('OAUTH_EXPIRED');
    });

    it('uploads a backup into the "RealmPanel Backups" folder, downloads it, restores it and deletes it from Drive', async () => {
      t.upstream.state.driveFiles.clear();
      t.upstream.state.driveFolders.clear();
      t.app.ctx.settings.delete('drive_folder_id');

      const created = (await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full', note: 'to drive' })).json().backup;
      const up = await req('POST', `/api/servers/${serverId}/backups/${created.id}/drive`);
      expect(up.statusCode, up.body).toBe(200);
      const uploaded = up.json().backup;
      expect(uploaded.hasDrive).toBe(true);
      expect(uploaded.drive_file_id).toBeTruthy();
      expect(t.upstream.state.driveUploadedBytes).toBe(created.size);
      expect([...t.upstream.state.driveFolders.values()]).toContain('RealmPanel Backups');
      const stored = t.upstream.state.driveFiles.get(uploaded.drive_file_id)!;
      expect(stored.name).toBe(created.filename);
      expect(stored.bytes.length).toBe(created.size);
      expect(stored.parents[0]).toBe([...t.upstream.state.driveFolders.entries()].find(([, n]) => n === 'RealmPanel Backups')![0]);

      // Delete the local copy: the record stays as a Drive-only backup.
      const server = t.app.ctx.servers.getServerRow(serverId)!;
      await t.app.ctx.backups.removeLocal(server, t.app.ctx.backups.get(serverId, created.id), { user: { id: 'x', username: 'admin' } });
      expect(fs.existsSync(t.app.ctx.backups.backupPath(created))).toBe(false);
      let list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<Record<string, unknown>>;
      let row = list.find((b) => b.id === created.id)!;
      expect(row).toMatchObject({ hasLocal: false, hasDrive: true, local_present: 0 });

      // Downloading a Drive-only backup from the local endpoint is refused with guidance.
      expect((await req('GET', `/api/servers/${serverId}/backups/${created.id}/download`)).statusCode).toBe(400);
      // Restoring a Drive-only backup from the local endpoint is refused too.
      expect((await req('POST', `/api/servers/${serverId}/backups/${created.id}/restore`)).statusCode).toBe(400);

      // Corrupt the live server folder, then restore straight from Drive.
      fs.writeFileSync(path.join(serverDir, 'config-note.txt'), 'CORRUPTED', 'utf8');
      const restoreDrive = await req('POST', `/api/servers/${serverId}/backups/${created.id}/restore-drive`);
      expect(restoreDrive.statusCode, restoreDrive.body).toBe(200);
      expect(restoreDrive.json().backup).toMatchObject({ hasLocal: true, hasDrive: true });
      expect(fs.readFileSync(path.join(serverDir, 'config-note.txt'), 'utf8')).toBe('original note');
      expect(fs.existsSync(t.app.ctx.backups.backupPath(created))).toBe(true);

      // Delete only the Drive copy: local copy and record stay.
      const delDrive = await req('DELETE', `/api/servers/${serverId}/backups/${created.id}/drive`);
      expect(delDrive.statusCode).toBe(200);
      expect(delDrive.json().backup).toMatchObject({ hasLocal: true, hasDrive: false });
      expect(t.upstream.state.driveFiles.size).toBe(0);

      // Deleting with target=both on a Drive-only backup removes the Drive copy and the record.
      await req('POST', `/api/servers/${serverId}/backups/${created.id}/drive`);
      await req('DELETE', `/api/servers/${serverId}/backups/${created.id}?target=local`);
      list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<Record<string, unknown>>;
      row = list.find((b) => b.id === created.id)!;
      expect(row).toMatchObject({ hasLocal: false, hasDrive: true });
      const delBoth = await req('DELETE', `/api/servers/${serverId}/backups/${created.id}?target=both`);
      expect(delBoth.statusCode).toBe(200);
      list = (await req('GET', `/api/servers/${serverId}/backups`)).json().backups as Array<Record<string, unknown>>;
      expect(list.some((b) => b.id === created.id)).toBe(false);
      expect(t.upstream.state.driveFiles.size).toBe(0);
    });

    it('automatically uploads new backups when Drive backups are enabled and prunes by Drive retention', async () => {
      const patch = await req('PATCH', `/api/servers/${serverId}`, { driveBackupEnabled: true, driveRetention: 1 });
      expect(patch.statusCode).toBe(200);
      expect(patch.json().server).toMatchObject({ driveBackupEnabled: true, driveRetention: 1 });

      const first = await t.app.ctx.backups.create(t.app.ctx.servers.getServerRow(serverId)!, 'full', { note: 'auto drive 1' });
      expect(first.drive_file_id).toBeTruthy();
      await new Promise((r) => setTimeout(r, 10));
      const second = await t.app.ctx.backups.create(t.app.ctx.servers.getServerRow(serverId)!, 'full', { note: 'auto drive 2' });
      expect(second.drive_file_id).toBeTruthy();
      expect(second.drive_file_id).not.toBe(first.drive_file_id);
      // Retention = 1: the older Drive copy was pruned, the newer one stays.
      expect(t.upstream.state.driveFiles.has(second.drive_file_id!)).toBe(true);
      expect(t.upstream.state.driveFiles.has(first.drive_file_id!)).toBe(false);
      const rows = t.app.ctx.backups.list(serverId);
      expect(rows.find((b) => b.id === second.id)?.drive_file_id).toBe(second.drive_file_id);
      expect(rows.find((b) => b.id === first.id)?.drive_file_id ?? null).toBeNull();

      // Disabling Drive backups works only while connected... and can always be turned off.
      expect((await req('PATCH', `/api/servers/${serverId}`, { driveBackupEnabled: false })).statusCode).toBe(200);
    });

    it('handles a revoked refresh token gracefully and disconnects', async () => {
      // Force a refresh by expiring the access token, and make Google reject the refresh.
      t.app.ctx.settings.set('drive_access_expires_at', '2000-01-01T00:00:00.000Z');
      t.upstream.state.driveRefreshFails = true;
      const b = t.app.ctx.backups.list(serverId).find((x) => x.local_present === 1 && !x.drive_file_id)!;
      const up = await req('POST', `/api/servers/${serverId}/backups/${b.id}/drive`);
      expect([409]).toContain(up.statusCode);
      expect(up.json().code).toBe('DRIVE_RECONNECT');
      t.upstream.state.driveRefreshFails = false;

      // Not connected any more.
      expect((await req('POST', `/api/servers/${serverId}/backups/${b.id}/drive`)).json().code).toBe('DRIVE_NOT_CONNECTED');

      // Reconnect, then disconnect through the API (revokes token and clears everything).
      const status = await connectDrive(t.app, adminToken, { keepSecret: true });
      expect(status.connected).toBe(true);
      expect(status.configured).toBe(true); // existing secret kept
      const disc = await req('DELETE', '/api/drive/connection');
      expect(disc.statusCode).toBe(200);
      expect(disc.json().status).toMatchObject({ connected: false, email: null });
      const rows = t.app.ctx.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
      const keys = rows.map((r) => r.key);
      for (const k of ['drive_refresh_token', 'drive_access_token', 'drive_email', 'drive_folder_id']) expect(keys).not.toContain(k);
      // Client ID/secret are kept so the admin does not have to paste them again.
      expect(keys).toContain('drive_client_id');
      // Enabling Drive backups without a connection is refused.
      const patch = await req('PATCH', `/api/servers/${serverId}`, { driveBackupEnabled: true });
      expect(patch.statusCode).toBe(409);
      expect(patch.json().code).toBe('DRIVE_NOT_CONNECTED');
    });

    it('validates OAuth client configuration input', async () => {
      const badId = await req('PUT', '/api/drive/config', { clientId: 'not-a-google-client-id', clientSecret: 'GOCSPX-abcdefgh' });
      expect(badId.statusCode).toBe(400);
      expect(badId.json().code).toBe('INVALID_CLIENT_ID');
      const badSecret = await req('PUT', '/api/drive/config', { clientId: '12345-abc.apps.googleusercontent.com', clientSecret: 'bad secret with spaces' });
      expect(badSecret.statusCode).toBe(400);
      expect(badSecret.json().code).toBe('INVALID_CLIENT_SECRET');
      const cleared = await req('PUT', '/api/drive/config', { clientId: '12345-abc.apps.googleusercontent.com', clearClientSecret: true });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().status).toMatchObject({ configured: false, hasClientSecret: false });
      const noSecret = await req('PUT', '/api/drive/config', { clientId: '12345-abc.apps.googleusercontent.com' });
      expect(noSecret.statusCode).toBe(400);
      expect(noSecret.json().code).toBe('CLIENT_SECRET_REQUIRED');
      const authUrl = await req('GET', '/api/drive/auth-url');
      expect(authUrl.statusCode).toBe(400);
      expect(authUrl.json().code).toBe('DRIVE_NOT_CONFIGURED');
    });
  });
});
