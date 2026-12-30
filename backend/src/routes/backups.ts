import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict } from '../errors.js';
import type { BackupRow, ServerRow } from '../types.js';
import { actorOf, clientIp, currentUser, parseBody, requireServerPermission } from './helpers.js';

const createSchema = z.object({
  kind: z.enum(['world', 'full']),
  note: z.string().max(200).optional().nullable(),
});

const encryptionSchema = z.object({ enabled: z.boolean() });

interface BackupView extends BackupRow {
  hasLocal: boolean;
  hasDrive: boolean;
  isEncrypted: boolean;
}

function view(b: BackupRow): BackupView {
  return { ...b, hasLocal: b.local_present === 1, hasDrive: Boolean(b.drive_file_id), isEncrypted: b.encrypted === 1 };
}

function getBackup(ctx: FastifyInstance['ctx'], server: ServerRow, backupId: string): BackupRow {
  return ctx.backups.get(server.id, backupId);
}

export async function backupRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  app.get('/api/servers/:id/backups', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    return {
      backups: ctx.backups.list(server.id).map(view),
      driveConnected: ctx.drive.isConnected(),
      driveBackupEnabled: server.drive_backup_enabled === 1,
      encryptBackups: server.encrypt_backups === 1,
      serverRunning: (await ctx.servers.getStatus(server, { sample: false })).state !== 'offline',
    };
  });

  // Turns at-rest AES-256-GCM encryption for newly created backups on or off.
  app.put('/api/servers/:id/backups/encryption', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const user = currentUser(req);
    const body = parseBody(encryptionSchema, req.body);
    ctx.db.prepare('UPDATE servers SET encrypt_backups = ?, updated_at = ? WHERE id = ?').run(body.enabled ? 1 : 0, ctx.now().toISOString(), server.id);
    ctx.audit.log({
      user,
      action: 'backup.encryption',
      server,
      details: body.enabled ? 'Enabled backup encryption for new backups' : 'Disabled backup encryption for new backups',
      ip: clientIp(req),
    });
    return { ok: true, encryptBackups: body.enabled };
  });

  app.post('/api/servers/:id/backups', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const body = parseBody(createSchema, req.body);
    const note = body.note?.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
    const backup = await ctx.backups.create(server, body.kind, { actor: actorOf(req), note });
    reply.code(201);
    return { backup: view(backup) };
  });

  app.post('/api/servers/:id/backups/:bid/restore', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    await ctx.backups.restore(server, backup, { actor: actorOf(req) });
    return { ok: true };
  });

  app.get('/api/servers/:id/backups/:bid/download', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    if (!backup.local_present) throw badRequest('This backup is only stored in Google Drive. Download it from Google Drive instead.');
    const file = ctx.backups.backupPath(backup);
    if (!fs.existsSync(file)) throw conflict('The backup file is missing on disk', 'BACKUP_FILE_MISSING');
    const raw = await fs.promises.readFile(file);
    // Encrypted backups are decrypted on the fly so the downloaded file is always a normal, restorable .zip.
    const payload = backup.encrypted === 1 || ctx.secretBox.isEncryptedBuffer(raw) ? ctx.secretBox.decryptBuffer(raw) : raw;
    const fallback = backup.filename.replace(/["\\]/g, '_');
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Length', String(payload.length))
      .header('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(backup.filename)}`);
    return reply.send(payload);
  });

  // target=local (default) removes the panel copy; target=drive removes the Google Drive copy; target=both removes both.
  app.delete('/api/servers/:id/backups/:bid', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const actor = actorOf(req);
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    const targetRaw = String((req.query as { target?: string }).target ?? 'local');
    if (!['local', 'drive', 'both'].includes(targetRaw)) throw badRequest('target must be local, drive or both');
    if (targetRaw === 'local' || targetRaw === 'both') {
      if (backup.local_present) await ctx.backups.removeLocal(server, backup, actor);
    }
    if (targetRaw === 'drive' || targetRaw === 'both') {
      const fresh = ctx.backups.get(server.id, backup.id);
      if (fresh.drive_file_id) await ctx.backups.removeFromDrive(server, fresh, actor);
    }
    return { ok: true };
  });

  app.post('/api/servers/:id/backups/:bid/drive', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    const updated = await ctx.backups.uploadToDrive(server, backup, actorOf(req));
    return { backup: view(updated) };
  });

  app.delete('/api/servers/:id/backups/:bid/drive', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    await ctx.backups.removeFromDrive(server, backup, actorOf(req));
    const fresh = ctx.backups.list(server.id).find((b) => b.id === backup.id);
    return { ok: true, backup: fresh ? view(fresh) : null };
  });

  app.post('/api/servers/:id/backups/:bid/restore-drive', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.backups');
    const backup = getBackup(ctx, server, (req.params as { bid: string }).bid);
    const updated = await ctx.backups.restoreFromDrive(server, backup, { actor: actorOf(req) });
    return { ok: true, backup: view(updated) };
  });
}
