import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict, forbidden } from '../errors.js';
import type { AddonRow } from '../types.js';
import { INTERNAL_DIR } from '../services/files.js';
import { newId, nowIso, sanitizeServerName } from '../util.js';
import {
  actorOf,
  clientIp,
  currentUser,
  hasPermission,
  parseBody,
  requireServerPermission,
  serializeServerForRequest,
} from './helpers.js';

const worldSchema = z.object({
  templateId: z.string().trim().max(80).optional().nullable(),
  worldType: z.enum(['normal', 'flat', 'superflat']).optional().nullable(),
  flatLayers: z.string().max(500).optional().nullable(),
  seed: z.string().max(40).optional().nullable(),
});

const templateCreateSchema = z.object({
  name: z.string().trim().min(2).max(50),
  description: z.string().max(300).optional().nullable(),
  worldType: z.enum(['normal', 'flat', 'superflat']).default('normal'),
  flatLayers: z.string().max(500).optional().nullable(),
  seed: z.string().max(40).optional().nullable(),
});

const templateUpdateSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  description: z.string().max(300).optional().nullable(),
  worldType: z.enum(['normal', 'flat', 'superflat']).optional(),
  flatLayers: z.string().max(500).optional().nullable(),
  seed: z.string().max(40).optional().nullable(),
});

const regenerateSchema = z.object({
  config: worldSchema.optional(),
});

const datapackToggleSchema = z.object({ enabled: z.boolean().optional() });

const cloneSchema = z.object({
  name: z.string().min(1).max(60),
  port: z.coerce.number().int().min(1024).max(65535),
});

/** Streams one multipart file field into a temporary file and verifies it is a zip/jar. */
async function saveZipUpload(
  dataDir: string,
  req: FastifyRequest,
  fieldnames: string[],
): Promise<{ tmp: string; filename: string; size: number } | null> {
  const tmpDir = path.join(dataDir, 'tmp');
  await fs.promises.mkdir(tmpDir, { recursive: true });
  let saved: { tmp: string; filename: string; size: number } | null = null;
  for await (const part of req.parts()) {
    if (part.type !== 'file') continue;
    if (saved || !fieldnames.includes(part.fieldname)) {
      part.file.resume();
      continue;
    }
    const filename = part.filename || '';
    const tmp = path.join(tmpDir, `upload-${newId()}.part`);
    try {
      await pipeline(part.file, fs.createWriteStream(tmp));
      if (part.file.truncated) throw badRequest('The uploaded file is larger than the upload limit');
      const st = await fs.promises.stat(tmp);
      if (st.size === 0) throw badRequest('The uploaded file is empty');
      const fd = await fs.promises.open(tmp, 'r');
      const header = Buffer.alloc(4);
      try {
        await fd.read(header, 0, 4, 0);
      } finally {
        await fd.close();
      }
      if (!(header[0] === 0x50 && header[1] === 0x4b)) throw badRequest('This is not a valid .zip archive');
      saved = { tmp, filename, size: st.size };
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
  return saved;
}

/** Only users whose role can manage worlds or create servers may save world templates. */
function requireTemplatePermission(req: FastifyRequest): void {
  if (!hasPermission(req, 'server.world') && !hasPermission(req, 'server.create')) {
    throw forbidden('Your role does not allow managing world templates (missing permission: server.world)', 'PERMISSION_DENIED', {
      permission: 'server.world',
    });
  }
}

export async function serverToolRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // ---------------------------------------------------------------- world settings & templates

  app.get('/api/servers/:id/world', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const user = currentUser(req);
    const status = await ctx.servers.getStatus(server, { sample: false });
    return {
      config: ctx.tools.worldConfig(server),
      templates: ctx.tools.listTemplates(user.id),
      exports: ctx.tools.listExports(server),
      running: status.containerState === 'running' || status.containerState === 'starting' || status.containerState === 'restarting',
    };
  });

  app.put('/api/servers/:id/world', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const body = parseBody(worldSchema, req.body ?? {});
    const config = await ctx.tools.applyWorldConfig(server, body, actorOf(req));
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    return {
      config,
      server: serializeServerForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })),
    };
  });

  app.post('/api/servers/:id/world/regenerate', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const body = parseBody(regenerateSchema, req.body ?? {});
    const result = await ctx.tools.regenerateWorld(server, actorOf(req), body.config);
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    return { ...result, server: serializeServerForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });

  app.get('/api/world-templates', async (req) => {
    const user = currentUser(req);
    return { templates: ctx.tools.listTemplates(user.id) };
  });

  app.post('/api/world-templates', async (req, reply) => {
    requireTemplatePermission(req);
    const user = currentUser(req);
    const body = parseBody(templateCreateSchema, req.body);
    const template = ctx.tools.createTemplate(user.id, body);
    ctx.audit.log({
      user,
      action: 'world_template.create',
      details: `Created world template "${template.name}" (${template.world_type})`,
      ip: clientIp(req),
    });
    reply.code(201);
    return { template: { ...template, builtin: false } };
  });

  app.patch('/api/world-templates/:tid', async (req) => {
    requireTemplatePermission(req);
    const user = currentUser(req);
    const body = parseBody(templateUpdateSchema, req.body ?? {});
    const template = ctx.tools.updateTemplate(user.id, (req.params as { tid: string }).tid, body);
    ctx.audit.log({ user, action: 'world_template.update', details: `Updated world template "${template.name}"`, ip: clientIp(req) });
    return { template: { ...template, builtin: false } };
  });

  app.delete('/api/world-templates/:tid', async (req) => {
    requireTemplatePermission(req);
    const user = currentUser(req);
    const tid = (req.params as { tid: string }).tid;
    ctx.tools.deleteTemplate(user.id, tid);
    ctx.audit.log({ user, action: 'world_template.delete', details: `Deleted world template ${tid}`, ip: clientIp(req) });
    return { ok: true };
  });

  // ---------------------------------------------------------------- world export / import

  app.get('/api/servers/:id/world/exports', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    return { exports: ctx.tools.listExports(server) };
  });

  app.post('/api/servers/:id/world/exports', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const result = await ctx.tools.exportWorld(server, actorOf(req));
    reply.code(201);
    return { export: result, exports: ctx.tools.listExports(server) };
  });

  app.get('/api/servers/:id/world/exports/:file', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const file = (req.params as { file: string }).file;
    const abs = ctx.tools.exportPath(server, file);
    const st = await fs.promises.stat(abs);
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Length', String(st.size))
      .header('Content-Disposition', `attachment; filename="${file}"`);
    return reply.send(fs.createReadStream(abs));
  });

  app.post('/api/servers/:id/world/import', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.world');
    const upload = await saveZipUpload(ctx.config.dataDir, req, ['file', 'world', 'zip']);
    if (!upload) throw badRequest('Choose a world .zip file to import');
    try {
      if (!/\.zip$/i.test(upload.filename)) throw badRequest('World imports must be .zip files');
      const result = await ctx.tools.importWorld(server, upload.tmp, actorOf(req));
      return result;
    } finally {
      await fs.promises.rm(upload.tmp, { force: true }).catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- datapacks

  app.get('/api/servers/:id/datapacks', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.datapacks');
    return ctx.tools.listDatapacks(server);
  });

  app.post('/api/servers/:id/datapacks', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.datapacks');
    const upload = await saveZipUpload(ctx.config.dataDir, req, ['file', 'datapack', 'zip']);
    if (!upload) throw badRequest('Choose a datapack .zip file to upload');
    try {
      if (!/\.zip$/i.test(upload.filename)) throw badRequest('Datapacks must be .zip files');
      const pack = await ctx.tools.addDatapack(server, upload.filename, upload.tmp, actorOf(req));
      reply.code(201);
      return { ...pack, ...ctx.tools.listDatapacks(server) };
    } finally {
      await fs.promises.rm(upload.tmp, { force: true }).catch(() => undefined);
    }
  });

  app.post('/api/servers/:id/datapacks/:name/toggle', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.datapacks');
    const body = parseBody(datapackToggleSchema, req.body ?? {});
    const result = await ctx.tools.toggleDatapack(server, (req.params as { name: string }).name, body.enabled, actorOf(req));
    return { ...result, ...ctx.tools.listDatapacks(server) };
  });

  app.delete('/api/servers/:id/datapacks/:name', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.datapacks');
    await ctx.tools.deleteDatapack(server, (req.params as { name: string }).name, actorOf(req));
    return { ok: true, ...ctx.tools.listDatapacks(server) };
  });

  // ---------------------------------------------------------------- performance (TPS / MSPT)

  app.get('/api/servers/:id/performance', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.view');
    const limit = Number((req.query as { limit?: string }).limit) || 240;
    return { ...ctx.tools.performance(server, limit), running: (await ctx.servers.getStatus(server, { sample: false })).containerState === 'running' };
  });

  // ---------------------------------------------------------------- clone

  app.post('/api/servers/:id/clone', async (req, reply) => {
    const source = requireServerPermission(ctx, req, 'server.clone');
    const user = currentUser(req);
    const body = parseBody(cloneSchema, req.body);
    const name = sanitizeServerName(body.name);
    if (!name) throw badRequest('Server name is required and must contain visible characters');
    const taken = ctx.db.prepare('SELECT id FROM servers WHERE port = ? LIMIT 1').get(body.port) as { id: string } | undefined;
    if (taken) throw conflict(`Port ${body.port} is already assigned to another server in RealmPanel. Pick a different port.`, 'PORT_IN_USE');
    if (process.env.REALMPANEL_SKIP_PORT_PROBE !== '1' && !(await ctx.servers.isPortFree(body.port))) {
      throw conflict(`Port ${body.port} is already in use on this machine. Pick a different port.`, 'PORT_IN_USE');
    }
    if (source.install_state === 'installing') throw conflict('Wait for the installation to finish before cloning this server', 'NOT_READY');
    const status = await ctx.servers.getStatus(source, { sample: false });
    if (status.containerState === 'running' || status.containerState === 'starting' || status.containerState === 'restarting') {
      throw conflict('Stop the server before cloning it so the world and files are copied safely.', 'SERVER_RUNNING');
    }
    const row = ctx.servers.newServerRow({
      userId: user.id,
      name,
      type: source.type,
      mcVersion: source.mc_version,
      loaderVersion: source.loader_version,
      javaVersion: source.java_version,
      ramMb: source.ram_mb,
      port: body.port,
      maxPlayers: source.max_players,
      motd: source.motd,
      onlineMode: source.online_mode === 1,
      difficulty: source.difficulty,
      gamemode: source.gamemode,
      worldType: (source.world_type as 'normal' | 'flat' | 'superflat') || 'normal',
      flatLayers: source.flat_layers,
    });
    ctx.servers.insertServer(row);
    const srcDir = ctx.servers.serverDir(source.id);
    const dstDir = ctx.servers.serverDir(row.id);
    try {
      await fs.promises.cp(srcDir, dstDir, {
        recursive: true,
        filter: (src) => {
          const rel = path.relative(srcDir, src);
          if (!rel) return true;
          const top = rel.split(path.sep)[0];
          return top !== INTERNAL_DIR && top !== 'logs' && top !== 'crash-reports';
        },
      });
      // Custom jars live in the private folder; copy only that one file, never the internal backups/logs.
      if (source.type === 'custom') {
        const srcUpload = path.join(srcDir, INTERNAL_DIR, 'upload.jar');
        if (fs.existsSync(srcUpload)) {
          await fs.promises.mkdir(path.join(dstDir, INTERNAL_DIR), { recursive: true });
          await fs.promises.copyFile(srcUpload, path.join(dstDir, INTERNAL_DIR, 'upload.jar'));
        }
      }
    } catch (err) {
      await ctx.servers.deleteServer(ctx.servers.getServerRow(row.id) ?? row, actorOf(req)).catch(() => undefined);
      throw err;
    }
    const now = nowIso(ctx.now());
    ctx.db
      .prepare(
        `UPDATE servers SET difficulty = ?, gamemode = ?, max_players = ?, motd = ?, online_mode = ?, world_type = ?, flat_layers = ?,
           launch_mode = ?, jar_file = ?, args_file = ?, auto_backup_enabled = ?, auto_backup_time = ?, auto_backup_retention = ?,
           drive_backup_enabled = ?, drive_retention = ?, world_seed = ?, world_template = ?, aikar_flags = ?, custom_jvm_args = ?, motd_icon = ?,
           alert_crash = ?, alert_join = ?, alert_security = ?, crash_restart_enabled = ?, crash_restart_max = ?, crash_restart_window_min = ?,
           anti_bot_enabled = ?, anti_bot_max_joins_per_minute = ?, anti_bot_min_playtime_sec = ?, anti_bot_whitelist_only = ?,
           proxy_mode = ?, proxy_secret = ?, whitelist_enforced = ?, max_connections_per_ip = ?, connection_throttle_ms = ?, encrypt_backups = ?,
           lockdown_mode = 0, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        source.difficulty,
        source.gamemode,
        source.max_players,
        source.motd,
        source.online_mode,
        source.world_type,
        source.flat_layers,
        source.launch_mode,
        source.jar_file,
        source.args_file,
        source.auto_backup_enabled,
        source.auto_backup_time,
        source.auto_backup_retention,
        source.drive_backup_enabled,
        source.drive_retention,
        source.world_seed,
        source.world_template,
        source.aikar_flags,
        source.custom_jvm_args,
        source.motd_icon,
        source.alert_crash,
        source.alert_join,
        source.alert_security,
        source.crash_restart_enabled,
        source.crash_restart_max,
        source.crash_restart_window_min,
        source.anti_bot_enabled,
        source.anti_bot_max_joins_per_minute,
        source.anti_bot_min_playtime_sec,
        source.anti_bot_whitelist_only,
        source.proxy_mode,
        source.proxy_secret,
        source.whitelist_enforced,
        source.max_connections_per_ip,
        source.connection_throttle_ms,
        source.encrypt_backups,
        now,
        row.id,
      );
    // Clone plugin/mod records so the copied files stay managed (enable/disable, update checks, safety).
    const addons = ctx.db.prepare('SELECT * FROM addons WHERE server_id = ?').all(source.id) as AddonRow[];
    const insertAddon = ctx.db.prepare(
      `INSERT INTO addons (id, server_id, project_id, project_title, project_icon, project_slug, version_id, version_number, filename, source, sha512, enabled, installed_at, version_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const a of addons) {
      insertAddon.run(
        newId(),
        row.id,
        a.project_id,
        a.project_title,
        a.project_icon,
        a.project_slug,
        a.version_id,
        a.version_number,
        a.filename,
        a.source,
        a.sha512,
        a.enabled,
        now,
        a.version_date,
        now,
        now,
      );
    }
    const jarFile = source.jar_file || 'server.jar';
    const hasLaunchFiles =
      (source.launch_mode === 'args' && source.args_file && fs.existsSync(path.join(dstDir, source.args_file))) ||
      fs.existsSync(path.join(dstDir, jarFile)) ||
      (source.type === 'custom' && fs.existsSync(path.join(dstDir, INTERNAL_DIR, 'upload.jar')));
    const ready = source.install_state === 'ready' && Boolean(hasLaunchFiles);
    if (ready) {
      ctx.db.prepare("UPDATE servers SET install_state = 'ready', install_progress = 'Cloned', install_error = NULL WHERE id = ?").run(row.id);
    } else {
      ctx.db.prepare("UPDATE servers SET install_state = 'installing', install_progress = 'Queued', install_error = NULL WHERE id = ?").run(row.id);
      const freshForInstall = ctx.servers.getServerRow(row.id)!;
      ctx.servers.startInstall(freshForInstall, actorOf(req), source.type === 'custom' ? { customJava: source.java_version } : {});
    }
    ctx.audit.log({
      user,
      action: 'server.clone',
      server: row,
      details: `Cloned "${source.name}" into "${name}" on port ${body.port}`,
      ip: clientIp(req),
    });
    reply.code(201);
    const fresh = ctx.servers.getServerRow(row.id)!;
    return { server: serializeServerForRequest(ctx, req, fresh, await ctx.servers.getStatus(fresh, { sample: false })) };
  });
}
