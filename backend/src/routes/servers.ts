import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict, notFound } from '../errors.js';
import { JAVA_MAJORS, isSupportedJava } from '../minecraft/java.js';
import {
  applyPropertyUpdates,
  parseProperties,
  validateRawProperties,
} from '../minecraft/properties.js';
import { DOWNLOADABLE_TYPES, TYPE_LABELS, resolveDownload, type DownloadableType } from '../minecraft/versions.js';
import type { AppContext } from '../context.js';
import { computeNextRun, isValidTime } from '../services/scheduler.js';
import type { BackupActor } from '../services/backups.js';
import type { ServerRow, TaskRow, UserRow } from '../types.js';
import { isValidPlayerName, newId, nowIso, sanitizeServerName } from '../util.js';
import { INTERNAL_DIR } from '../services/files.js';
import {
  actorOf,
  clientIp,
  currentUser,
  parseBody,
  requirePermission,
  requireServerAccess,
  requireServerActionPermission,
  requireServerPermission,
  serializeServer,
  serverAccessFor,
} from './helpers.js';

export const WORLD_TYPES = ['normal', 'flat', 'superflat'] as const;
export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const;
export const GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'] as const;

const motdSchema = z
  .string()
  .max(59, 'MOTD must be 59 characters or fewer')
  // eslint-disable-next-line no-control-regex
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'MOTD must not contain control characters or line breaks');

const baseCreateFields = {
  ramMb: z.coerce.number().int('RAM must be a whole number').min(512, 'Minimum RAM is 512 MB').max(65536, 'Maximum RAM is 65536 MB'),
  port: z.coerce.number().int('Port must be a whole number').min(1024, 'Port must be between 1024 and 65535').max(65535, 'Port must be between 1024 and 65535'),
  maxPlayers: z.coerce.number().int().min(1, 'Max players must be between 1 and 500').max(500, 'Max players must be between 1 and 500').default(20),
  motd: motdSchema.default('A RealmPanel Minecraft Server'),
  onlineMode: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0', 'on', 'off', ''])])
    .optional()
    .transform((v) => (v === undefined ? true : typeof v === 'boolean' ? v : ['true', '1', 'on'].includes(v))),
  difficulty: z.enum(DIFFICULTIES).default('normal'),
  gamemode: z.enum(GAMEMODES).default('survival'),
  worldType: z.enum(WORLD_TYPES).default('normal'),
  flatLayers: z.string().max(500).optional().nullable(),
};

const createSchema = z.object({
  name: z.string().min(1, 'Server name is required').max(60, 'Server name is too long'),
  type: z.enum(DOWNLOADABLE_TYPES as [DownloadableType, ...DownloadableType[]]),
  mcVersion: z.string().min(1, 'Minecraft version is required').max(40),
  loaderVersion: z.string().max(40).optional().nullable(),
  ...baseCreateFields,
});

const updateSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  motd: motdSchema.optional(),
  maxPlayers: z.coerce.number().int().min(1, 'Max players must be between 1 and 500').max(500, 'Max players must be between 1 and 500').optional(),
  onlineMode: z.boolean().optional(),
  autoBackupEnabled: z.boolean().optional(),
  autoBackupTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Backup time must be HH:MM (24-hour)').optional(),
  autoBackupRetention: z.coerce.number().int().min(1).max(100).optional(),
  driveBackupEnabled: z.boolean().optional(),
  driveRetention: z.coerce.number().int().min(1).max(100).optional(),
});

const powerSchema = z.object({ action: z.enum(['start', 'stop', 'restart', 'kill']) });
const consoleSchema = z.object({ command: z.string().min(1, 'Command cannot be empty').max(500, 'Command is too long') });
const changeVersionSchema = z.object({
  type: z.enum(DOWNLOADABLE_TYPES as [DownloadableType, ...DownloadableType[]]),
  mcVersion: z.string().min(1).max(40),
  loaderVersion: z.string().max(40).optional().nullable(),
});
const propertiesSchema = z.object({
  raw: z.string().optional(),
  updates: z.record(z.string(), z.string().nullable()).optional(),
});
const playerActionSchema = z.object({
  action: z.enum(['kick', 'ban', 'pardon', 'op', 'deop', 'whitelist_add', 'whitelist_remove']),
  player: z.string().min(1).max(16),
  reason: z.string().max(100).optional(),
});
const taskCreateSchema = z.object({
  type: z.enum(['restart', 'command']),
  command: z.string().max(500).optional(),
  scheduleKind: z.enum(['daily', 'interval']),
  atTime: z.string().optional(),
  intervalMinutes: z.coerce.number().int().min(1).max(10080).optional(),
  enabled: z.boolean().optional(),
});
const taskUpdateSchema = z.object({
  command: z.string().max(500).optional(),
  scheduleKind: z.enum(['daily', 'interval']).optional(),
  atTime: z.string().optional(),
  intervalMinutes: z.coerce.number().int().min(1).max(10080).optional(),
  enabled: z.boolean().optional(),
});

function validateName(name: string): string {
  const clean = sanitizeServerName(name);
  if (clean.length < 1) throw badRequest('Server name is required and must contain visible characters');
  return clean;
}

async function validatePort(ctx: AppContext, port: number, ignoreServerId?: string): Promise<void> {
  const existing = ctx.db.prepare('SELECT id FROM servers WHERE port = ? LIMIT 1').get(port) as { id: string } | undefined;
  if (existing && existing.id !== ignoreServerId) {
    throw conflict(`Port ${port} is already assigned to another server in RealmPanel. Pick a different port.`, 'PORT_IN_USE');
  }
  if (process.env.REALMPANEL_SKIP_PORT_PROBE !== '1' && !(await ctx.servers.isPortFree(port))) {
    throw conflict(`Port ${port} is already in use on this machine. Pick a different port.`, 'PORT_IN_USE');
  }
}

async function createServerRecord(
  app: FastifyInstance,
  req: FastifyRequest,
  input: {
    name: string;
    type: DownloadableType;
    mcVersion: string;
    loaderVersion: string | null;
    javaVersion: number;
    ramMb: number;
    port: number;
    maxPlayers: number;
    motd: string;
    onlineMode: boolean;
    difficulty: string;
    gamemode: string;
    worldType: string;
    flatLayers: string | null;
  },
) {
  const { ctx } = app;
  const user = currentUser(req) as UserRow;
  const name = validateName(input.name);
  await validatePort(ctx, input.port);
  const world = ctx.servers.normalizeWorld(input.worldType, input.flatLayers);
  const row = ctx.servers.newServerRow({
    userId: user.id,
    name,
    type: input.type,
    mcVersion: input.mcVersion,
    loaderVersion: input.loaderVersion,
    javaVersion: input.javaVersion,
    ramMb: input.ramMb,
    port: input.port,
    maxPlayers: input.maxPlayers,
    motd: input.motd,
    onlineMode: input.onlineMode,
    difficulty: input.difficulty,
    gamemode: input.gamemode,
    worldType: world.worldType,
    flatLayers: world.flatLayers,
  });
  ctx.servers.insertServer(row);
  const actor: BackupActor = { user: { id: user.id, username: user.username }, ip: clientIp(req) };
  ctx.servers.startInstall(row, actor);
  ctx.audit.log({
    user,
    action: 'server.create',
    server: row,
    details: `Created ${TYPE_LABELS[row.type]} ${row.mc_version}${row.loader_version ? ` (${row.loader_version})` : ''} with ${row.ram_mb} MB RAM on port ${row.port}`,
    ip: clientIp(req),
  });
  const fresh = ctx.servers.getServerRow(row.id) ?? row;
  const access = serverAccessFor(ctx, user, fresh);
  return { server: serializeServer(ctx, fresh, await ctx.servers.getStatus(fresh, { sample: false }), access ?? undefined) };
}

function serializeForRequest(ctx: AppContext, req: FastifyRequest, server: ServerRow, status: ServerRowStatus) {
  const access = serverAccessFor(ctx, currentUser(req), server);
  return serializeServer(ctx, server, status, access ?? undefined);
}

type ServerRowStatus = Parameters<typeof serializeServer>[2];

export async function serverRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // ---------------------------------------------------------------- list / create

  app.get('/api/servers', async (req) => {
    const user = currentUser(req);
    const rows = ctx.db
      .prepare(
        `SELECT s.* FROM servers s
         WHERE s.user_id = ?
            OR EXISTS (SELECT 1 FROM server_access sa WHERE sa.server_id = s.id AND sa.user_id = ?)
         ORDER BY s.created_at ASC`,
      )
      .all(user.id, user.id) as ServerRow[];
    const visible = rows
      .map((row) => ({ row, access: serverAccessFor(ctx, user, row) }))
      .filter((entry): entry is { row: ServerRow; access: NonNullable<ReturnType<typeof serverAccessFor>> } =>
        Boolean(entry.access && entry.access.permissions.includes('server.view')),
      );
    const servers = await Promise.all(
      visible.map(async ({ row, access }) => {
        try {
          return serializeServer(ctx, row, await ctx.servers.getStatus(row, { sample: false }), access);
        } catch {
          return serializeServer(ctx, row, await ctx.servers.getStatus(row, { sample: false }).catch(() => buildFallbackStatus(row)), access);
        }
      }),
    );
    return { servers };
  });

  app.post('/api/servers', async (req, reply) => {
    requirePermission(req, 'server.create');
    const body = parseBody(createSchema, req.body);
    // Validate and resolve the official download before creating any DB rows or folders.
    const info = await resolveDownload(body.type, body.mcVersion, body.loaderVersion ?? null, ctx.fetchImpl);
    const result = await createServerRecord(app, req, {
      name: body.name,
      type: body.type,
      mcVersion: body.mcVersion,
      loaderVersion: info.loaderVersion,
      javaVersion: info.javaVersion,
      ramMb: body.ramMb,
      port: body.port,
      maxPlayers: body.maxPlayers,
      motd: body.motd,
      onlineMode: body.onlineMode,
      difficulty: body.difficulty,
      gamemode: body.gamemode,
      worldType: body.worldType,
      flatLayers: body.flatLayers ?? null,
    });
    reply.code(201);
    return result;
  });

  // Custom jar upload (multipart/form-data). The jar is stored in the server's private folder and installed as server.jar.
  app.post('/api/servers/custom', async (req, reply) => {
    const user = requirePermission(req, 'server.create');
    const fields: Record<string, string> = {};
    let tmpFile: string | null = null;
    let uploadName = '';
    let uploadSize = 0;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'jar') {
            part.file.resume();
            continue;
          }
          uploadName = part.filename || '';
          const dir = path.join(ctx.config.dataDir, 'tmp');
          await fs.promises.mkdir(dir, { recursive: true });
          tmpFile = path.join(dir, `upload-${newId()}.jar`);
          const out = fs.createWriteStream(tmpFile);
          await new Promise<void>((resolve, reject) => {
            part.file.on('error', reject);
            out.on('error', reject);
            out.on('finish', () => resolve());
            part.file.pipe(out);
          });
          if (part.file.truncated) throw badRequest(`The jar file is larger than the ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB upload limit`);
          uploadSize = (await fs.promises.stat(tmpFile)).size;
        } else if (typeof part.value === 'string') {
          fields[part.fieldname] = part.value;
        }
      }
      if (!tmpFile || !uploadSize) throw badRequest('Choose a .jar file to upload');
      if (!/\.jar$/i.test(uploadName)) throw badRequest('Only .jar files can be uploaded as a custom server jar');
      const fd = await fs.promises.open(tmpFile, 'r');
      const header = Buffer.alloc(4);
      await fd.read(header, 0, 4, 0);
      await fd.close();
      if (!(header[0] === 0x50 && header[1] === 0x4b)) throw badRequest('This file is not a valid .jar archive (it must be a Java jar/zip file)');

      const schema = z.object({
        name: z.string().min(1, 'Server name is required').max(60),
        mcVersion: z.string().max(40).optional(),
        javaVersion: z.coerce.number().int().refine((v) => JAVA_MAJORS.includes(v as (typeof JAVA_MAJORS)[number]), 'Choose a supported Java version (8, 16, 17, 21 or 25)'),
        ...baseCreateFields,
      });
      const parsed = schema.safeParse(fields);
      if (!parsed.success) {
        throw badRequest(`${parsed.error.issues[0]?.path.join('.') || 'input'}: ${parsed.error.issues[0]?.message ?? 'Invalid input'}`, 'VALIDATION_ERROR', parsed.error.issues);
      }
      const body = parsed.data;
      if (!isSupportedJava(body.javaVersion)) throw badRequest('Unsupported Java version');
      await validatePort(ctx, body.port);
      const name = validateName(body.name);
      const world = ctx.servers.normalizeWorld(body.worldType, body.flatLayers ?? null);
      const row = ctx.servers.newServerRow({
        userId: user.id,
        name,
        type: 'custom',
        mcVersion: body.mcVersion?.trim() || 'custom',
        loaderVersion: null,
        javaVersion: body.javaVersion,
        ramMb: body.ramMb,
        port: body.port,
        maxPlayers: body.maxPlayers,
        motd: body.motd,
        onlineMode: body.onlineMode,
        difficulty: body.difficulty,
        gamemode: body.gamemode,
        worldType: world.worldType,
        flatLayers: world.flatLayers,
      });
      ctx.servers.insertServer(row);
      const internalDir = path.join(ctx.servers.serverDir(row.id), INTERNAL_DIR);
      await fs.promises.mkdir(internalDir, { recursive: true });
      await fs.promises.copyFile(tmpFile, path.join(internalDir, 'upload.jar'));
      const actor: BackupActor = { user: { id: user.id, username: user.username }, ip: clientIp(req) };
      ctx.servers.startInstall(row, actor, { customJava: body.javaVersion });
      ctx.audit.log({
        user,
        action: 'server.create',
        server: row,
        details: `Created custom jar server from "${uploadName}" (${uploadSize} bytes) with Java ${body.javaVersion}`,
        ip: clientIp(req),
      });
      reply.code(201);
      return {
        server: serializeForRequest(ctx, req, ctx.servers.getServerRow(row.id) ?? row, await ctx.servers.getStatus(row, { sample: false })),
      };
    } finally {
      if (tmpFile) await fs.promises.rm(tmpFile, { force: true }).catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- single server

  app.get('/api/servers/:id', async (req) => {
    const access = requireServerAccess(ctx, req, 'server.view');
    const status = await ctx.servers.getStatus(access.server);
    return { server: serializeServer(ctx, access.server, status, access) };
  });

  app.patch('/api/servers/:id', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.properties');
    const user = currentUser(req);
    const body = parseBody(updateSchema, req.body);
    const updates: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      updates.push('name = ?');
      params.push(validateName(body.name));
    }
    if (body.motd !== undefined) {
      updates.push('motd = ?');
      params.push(body.motd);
    }
    if (body.maxPlayers !== undefined) {
      updates.push('max_players = ?');
      params.push(body.maxPlayers);
    }
    if (body.onlineMode !== undefined) {
      updates.push('online_mode = ?');
      params.push(body.onlineMode ? 1 : 0);
    }
    // Keep an existing server.properties in sync with the simple settings edited from the panel.
    const propsUpdates: Record<string, string | null> = {};
    if (body.motd !== undefined) propsUpdates.motd = body.motd;
    if (body.maxPlayers !== undefined) propsUpdates['max-players'] = String(body.maxPlayers);
    if (body.onlineMode !== undefined) propsUpdates['online-mode'] = body.onlineMode ? 'true' : 'false';
    if (Object.keys(propsUpdates).length) {
      const propsFile = path.join(ctx.servers.serverDir(server.id), 'server.properties');
      if (fs.existsSync(propsFile)) {
        const current = await fs.promises.readFile(propsFile, 'utf8');
        await fs.promises.writeFile(propsFile, applyPropertyUpdates(current, propsUpdates), 'utf8');
      }
    }
    if (body.autoBackupEnabled !== undefined) {
      updates.push('auto_backup_enabled = ?');
      params.push(body.autoBackupEnabled ? 1 : 0);
      if (body.autoBackupEnabled) {
        const time = body.autoBackupTime ?? server.auto_backup_time;
        const next = computeNextRun('daily', time, null, ctx.now());
        updates.push('next_auto_backup_at = ?');
        params.push(next.toISOString());
      } else {
        updates.push('next_auto_backup_at = NULL');
      }
    }
    if (body.autoBackupTime !== undefined) {
      updates.push('auto_backup_time = ?');
      params.push(body.autoBackupTime);
      if (server.auto_backup_enabled === 1 && body.autoBackupEnabled !== false) {
        const next = computeNextRun('daily', body.autoBackupTime, null, ctx.now());
        updates.push('next_auto_backup_at = ?');
        params.push(next.toISOString());
      }
    }
    if (body.autoBackupRetention !== undefined) {
      updates.push('auto_backup_retention = ?');
      params.push(body.autoBackupRetention);
    }
    if (body.driveBackupEnabled !== undefined) {
      if (body.driveBackupEnabled && !ctx.drive.isConnected()) {
        throw conflict('Google Drive is not connected. Ask an administrator to connect it in Panel settings → Google Drive.', 'DRIVE_NOT_CONNECTED');
      }
      updates.push('drive_backup_enabled = ?');
      params.push(body.driveBackupEnabled ? 1 : 0);
    }
    if (body.driveRetention !== undefined) {
      updates.push('drive_retention = ?');
      params.push(body.driveRetention);
    }
    if (updates.length) {
      updates.push('updated_at = ?');
      params.push(nowIso(ctx.now()), server.id);
      ctx.db.prepare(`UPDATE servers SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      ctx.audit.log({ user, action: 'server.update', server, details: `Updated server settings: ${Object.keys(body).join(', ')}`, ip: clientIp(req) });
    }
    const fresh = ctx.servers.getServerRow(server.id)!;
    return { server: serializeForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });

  app.delete('/api/servers/:id', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.delete');
    const actor = actorOf(req);
    await ctx.servers.deleteServer(server, actor);
    return { ok: true };
  });

  app.post('/api/servers/:id/retry-install', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.properties');
    if (server.install_state !== 'failed') throw conflict('Only a failed installation can be retried', 'NOT_FAILED');
    if (server.type === 'custom' && !fs.existsSync(path.join(ctx.servers.serverDir(server.id), INTERNAL_DIR, 'upload.jar'))) {
      throw badRequest('The uploaded jar is no longer available. Delete this server and upload the jar again.');
    }
    ctx.db.prepare("UPDATE servers SET install_state = 'installing', install_progress = 'Queued', install_error = NULL WHERE id = ?").run(server.id);
    const fresh = ctx.servers.getServerRow(server.id)!;
    ctx.servers.startInstall(fresh, actorOf(req));
    const row = ctx.servers.getServerRow(server.id)!;
    return { server: serializeForRequest(ctx, req, row, await ctx.servers.getStatus(row, { sample: false })) };
  });

  // ---------------------------------------------------------------- power & status

  app.get('/api/servers/:id/status', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.view');
    const status = await ctx.servers.getStatus(server);
    return { status };
  });

  app.post('/api/servers/:id/power', async (req) => {
    const access = requireServerAccess(ctx, req, 'server.view');
    const actor = actorOf(req);
    const body = parseBody(powerSchema, req.body);
    requireServerActionPermission(access, `server.${body.action}` as 'server.start');
    if (body.action === 'start') await ctx.servers.start(access.server, actor);
    else if (body.action === 'stop') await ctx.servers.stop(access.server, actor);
    else if (body.action === 'restart') await ctx.servers.restart(access.server, actor);
    else await ctx.servers.kill(access.server, actor);
    const fresh = ctx.servers.getServerRow(access.server.id)!;
    return { server: serializeForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });

  // ---------------------------------------------------------------- console

  app.get('/api/servers/:id/console', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.view');
    const tail = Math.min(Math.max(Number((req.query as { tail?: string }).tail) || 200, 1), 600);
    return { lines: ctx.servers.getConsoleBuffer(server.id, tail) };
  });

  app.post('/api/servers/:id/console', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.console');
    const body = parseBody(consoleSchema, req.body);
    await ctx.servers.sendCommand(server, body.command, actorOf(req));
    return { ok: true };
  });

  // ---------------------------------------------------------------- properties

  app.get('/api/servers/:id/properties', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.properties');
    const props = await ctx.servers.readProperties(server);
    return { ...props, serverPort: server.port };
  });

  app.put('/api/servers/:id/properties', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.properties');
    const user = currentUser(req);
    const body = parseBody(propertiesSchema, req.body);
    if (body.raw === undefined && body.updates === undefined) throw badRequest('Provide raw properties text or a map of updates');
    const current = await ctx.servers.readProperties(server);
    let nextRaw: string;
    if (body.raw !== undefined) {
      validateRawProperties(body.raw);
      nextRaw = body.raw.replace(/\r\n/g, '\n');
      if (!nextRaw.endsWith('\n')) nextRaw += '\n';
    } else {
      const updates = body.updates ?? {};
      for (const key of Object.keys(updates)) {
        if (!/^[A-Za-z0-9_.-]{1,100}$/.test(key)) throw badRequest(`Invalid property key: ${key}`);
      }
      nextRaw = applyPropertyUpdates(current.raw, updates);
    }
    const parsed = parseProperties(nextRaw).map;

    // Sync safe, well-known properties back to the panel database.
    const rowUpdates: Record<string, string | number | null> = {};
    if (parsed.motd !== undefined) {
      const motd = motdSchema.safeParse(parsed.motd);
      if (!motd.success) throw badRequest(`motd: ${motd.error.issues[0]?.message ?? 'invalid'}`);
      rowUpdates.motd = motd.data;
    }
    if (parsed['max-players'] !== undefined) {
      const mp = Number(parsed['max-players']);
      if (!Number.isInteger(mp) || mp < 1 || mp > 500) throw badRequest('max-players must be between 1 and 500');
      rowUpdates.max_players = mp;
    }
    if (parsed['online-mode'] !== undefined) rowUpdates.online_mode = parsed['online-mode'].toLowerCase() === 'true' ? 1 : 0;
    if (parsed.difficulty !== undefined && (DIFFICULTIES as readonly string[]).includes(parsed.difficulty)) rowUpdates.difficulty = parsed.difficulty;
    if (parsed.gamemode !== undefined && (GAMEMODES as readonly string[]).includes(parsed.gamemode)) rowUpdates.gamemode = parsed.gamemode;

    let portChanged = false;
    if (parsed['server-port'] !== undefined) {
      const newPort = Number(parsed['server-port']);
      if (!Number.isInteger(newPort) || newPort < 1024 || newPort > 65535) {
        throw badRequest('server-port must be between 1024 and 65535. Change the port from the server Settings tab instead.');
      }
      if (newPort !== server.port) {
        const status = await ctx.servers.getStatus(server, { sample: false });
        if (status.containerState === 'running' || status.containerState === 'restarting') {
          throw conflict('Stop the server before changing server-port in server.properties.', 'SERVER_RUNNING');
        }
        await validatePort(ctx, newPort, server.id);
        rowUpdates.port = newPort;
        portChanged = true;
      }
    }

    const file = path.join(ctx.servers.serverDir(server.id), 'server.properties');
    await fs.promises.writeFile(file, nextRaw, 'utf8');
    if (Object.keys(rowUpdates).length) {
      const sets = Object.keys(rowUpdates).map((k) => `${k} = ?`);
      ctx.db.prepare(`UPDATE servers SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(rowUpdates), nowIso(ctx.now()), server.id);
    }
    if (portChanged) {
      // Recreate the container on the next start so Docker publishes the new port. This also detaches
      // the old log follower/console stream, otherwise the new container would never be watched.
      await ctx.servers.removeContainerForRecreate(server.id);
    }
    ctx.audit.log({
      user,
      action: 'server.properties_update',
      server,
      details: body.raw !== undefined ? 'Edited server.properties (raw mode)' : `Updated properties: ${Object.keys(body.updates ?? {}).join(', ').slice(0, 300)}`,
      ip: clientIp(req),
    });
    const fresh = ctx.servers.getServerRow(server.id)!;
    const props = await ctx.servers.readProperties(fresh);
    return { ...props, serverPort: fresh.port, server: serializeForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });

  // ---------------------------------------------------------------- players

  app.get('/api/servers/:id/players', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const status = await ctx.servers.getStatus(server, { sample: false });
    const dir = ctx.servers.serverDir(server.id);
    return {
      online: status.state === 'online' ? status.players : [],
      serverState: status.state,
      maxPlayers: server.max_players,
      whitelist: ctx.servers.readJsonList(path.join(dir, 'whitelist.json')),
      ops: ctx.servers.readJsonList(path.join(dir, 'ops.json')),
      banned: ctx.servers.readJsonList(path.join(dir, 'banned-players.json')),
    };
  });

  app.post('/api/servers/:id/players/action', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.players');
    const body = parseBody(playerActionSchema, req.body);
    if (!isValidPlayerName(body.player)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const reason = (body.reason ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
    let command: string;
    switch (body.action) {
      case 'kick':
        command = `kick ${body.player}${reason ? ` ${reason}` : ''}`;
        break;
      case 'ban':
        command = `ban ${body.player}${reason ? ` ${reason}` : ''}`;
        break;
      case 'pardon':
        command = `pardon ${body.player}`;
        break;
      case 'op':
        command = `op ${body.player}`;
        break;
      case 'deop':
        command = `deop ${body.player}`;
        break;
      case 'whitelist_add':
        command = `whitelist add ${body.player}`;
        break;
      case 'whitelist_remove':
        command = `whitelist remove ${body.player}`;
        break;
    }
    await ctx.servers.sendCommand(server, command, actorOf(req));
    return { ok: true, command };
  });

  // ---------------------------------------------------------------- version change

  app.post('/api/servers/:id/change-version', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.versions');
    const body = parseBody(changeVersionSchema, req.body);
    await ctx.servers.changeVersion(server, { type: body.type, mcVersion: body.mcVersion, loaderVersion: body.loaderVersion ?? null }, actorOf(req));
    reply.code(202);
    const fresh = ctx.servers.getServerRow(server.id)!;
    return { ok: true, server: serializeForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });

  // ---------------------------------------------------------------- scheduled tasks

  const listTasks = (serverId: string) =>
    ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE server_id = ? ORDER BY created_at ASC').all(serverId) as TaskRow[];

  const validateTaskShape = (input: {
    type?: 'restart' | 'command';
    command?: string | null;
    scheduleKind: 'daily' | 'interval';
    atTime?: string | null;
    intervalMinutes?: number | null;
  }): { command: string | null; atTime: string | null; intervalMinutes: number | null } => {
    if (input.type === 'command') {
      const cmd = String(input.command ?? '').replace(/[\r\n]+/g, ' ').trim();
      if (!cmd) throw badRequest('Enter the console command to run at the scheduled time');
      if (cmd.length > 500) throw badRequest('Command is too long (max 500 characters)');
      input.command = cmd;
    }
    let atTime: string | null = null;
    let intervalMinutes: number | null = null;
    if (input.scheduleKind === 'daily') {
      if (!isValidTime(input.atTime)) throw badRequest('Choose a valid time of day in HH:MM format (24-hour)');
      atTime = input.atTime;
    } else {
      const n = Number(input.intervalMinutes);
      if (!Number.isInteger(n) || n < 1 || n > 10080) throw badRequest('Interval must be between 1 and 10080 minutes (7 days)');
      intervalMinutes = n;
    }
    return { command: input.type === 'command' ? input.command ?? null : null, atTime, intervalMinutes };
  };

  app.get('/api/servers/:id/tasks', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.schedules');
    return { tasks: listTasks(server.id) };
  });

  app.post('/api/servers/:id/tasks', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.schedules');
    const user = currentUser(req);
    const body = parseBody(taskCreateSchema, req.body);
    const shape = validateTaskShape(body);
    const enabled = body.enabled === false ? 0 : 1;
    const next = computeNextRun(body.scheduleKind, shape.atTime, shape.intervalMinutes, ctx.now());
    const id = newId();
    ctx.db
      .prepare(
        `INSERT INTO scheduled_tasks (id, server_id, type, command, schedule_kind, at_time, interval_minutes, enabled, next_run_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, server.id, body.type, shape.command, body.scheduleKind, shape.atTime, shape.intervalMinutes, enabled, enabled ? next.toISOString() : null, nowIso(ctx.now()));
    const task = ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as TaskRow;
    ctx.audit.log({
      user,
      action: 'task.create',
      server,
      details: `Created ${body.type} task (${body.scheduleKind === 'daily' ? `daily at ${shape.atTime}` : `every ${shape.intervalMinutes} min`})${shape.command ? `: ${shape.command}` : ''}`,
      ip: clientIp(req),
    });
    reply.code(201);
    return { task };
  });

  app.patch('/api/servers/:id/tasks/:taskId', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.schedules');
    const user = currentUser(req);
    const taskId = (req.params as { taskId: string }).taskId;
    const task = ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ? AND server_id = ?').get(taskId, server.id) as TaskRow | undefined;
    if (!task) throw notFound('Scheduled task not found');
    const body = parseBody(taskUpdateSchema, req.body);
    const nextKind = body.scheduleKind ?? task.schedule_kind;
    const nextEnabled = body.enabled === undefined ? task.enabled === 1 : body.enabled;
    const shape = validateTaskShape({
      type: task.type,
      command: body.command ?? task.command,
      scheduleKind: nextKind,
      atTime: body.atTime ?? task.at_time,
      intervalMinutes: body.intervalMinutes ?? task.interval_minutes,
    });
    const next = nextEnabled ? computeNextRun(nextKind, shape.atTime, shape.intervalMinutes, ctx.now()).toISOString() : null;
    ctx.db
      .prepare('UPDATE scheduled_tasks SET command = ?, schedule_kind = ?, at_time = ?, interval_minutes = ?, enabled = ?, next_run_at = ? WHERE id = ?')
      .run(shape.command, nextKind, shape.atTime, shape.intervalMinutes, nextEnabled ? 1 : 0, next, task.id);
    ctx.audit.log({ user, action: 'task.update', server, details: `Updated scheduled ${task.type} task`, ip: clientIp(req) });
    return { task: ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(task.id) as TaskRow };
  });

  app.delete('/api/servers/:id/tasks/:taskId', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.schedules');
    const user = currentUser(req);
    const taskId = (req.params as { taskId: string }).taskId;
    const task = ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ? AND server_id = ?').get(taskId, server.id) as TaskRow | undefined;
    if (!task) throw notFound('Scheduled task not found');
    ctx.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(task.id);
    ctx.audit.log({ user, action: 'task.delete', server, details: `Deleted scheduled ${task.type} task`, ip: clientIp(req) });
    return { ok: true };
  });
}

function buildFallbackStatus(server: ServerRow) {
  return {
    state: server.install_state === 'failed' ? ('install_failed' as const) : server.install_state === 'installing' ? ('installing' as const) : ('offline' as const),
    players: [],
    playerCount: 0,
    maxPlayers: server.max_players,
    cpuPercent: 0,
    ramMb: 0,
    ramLimitMb: server.ram_mb,
    uptimeSeconds: 0,
    containerState: null,
    exitCode: null,
    installProgress: server.install_progress,
    installError: server.install_error,
    lastCrash: null,
    history: [],
    tps: null,
    mspt: null,
    crashRestarts: 0,
  };
}
