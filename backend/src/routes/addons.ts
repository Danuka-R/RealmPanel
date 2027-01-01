import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../errors.js';
import { loaderContextFor } from '../services/modrinth.js';
import { newId } from '../util.js';
import { actorOf, clientIp, currentUser, parseBody, requireServerPermission } from './helpers.js';

const toggleSchema = z.object({ enabled: z.boolean().optional() });
const projectSchema = z.object({
  projectId: z.string().min(2).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid project id'),
  versionId: z.string().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid version id').optional().nullable(),
});

function syncNotice(action: string, sync: { changed: boolean; restarted: boolean; wasRunning: boolean }): string {
  if (sync.restarted) return `${action}. The running server was restarted with the updated port bindings.`;
  if (sync.changed) return `${action}. The updated port bindings will be applied the next time the server starts.`;
  if (sync.wasRunning) return `${action}. Restart the server to apply the change.`;
  return `${action}.`;
}

function safeAddonFilename(name: string): string {
  const base = path.basename(name).trim();
  if (base !== name && name !== base) throw badRequest('Invalid add-on file name');
  if (!/^[A-Za-z0-9._ +()[\]-]{1,120}$/.test(base) || base.startsWith('.') || !/\.(jar|zip)$/i.test(base)) {
    throw badRequest('Add-on files must be .jar or .zip files with a safe name (letters, numbers, spaces, . _ + ( ) [ ] -)');
  }
  return base;
}

export async function addonRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  app.get('/api/servers/:id/addons', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    const checkUpdates = (req.query as { checkUpdates?: string }).checkUpdates !== '0';
    const result = await ctx.modrinth.listAddons(server, { checkUpdates });
    return { ...result, supportsModrinth: loaderContextFor(server) !== null };
  });

  // One-click add-on bundles (Geyser, Simple Voice Chat, BlueMap, ...).
  app.get('/api/servers/:id/addons/bundles', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    return { bundles: await ctx.tools.bundleStatus(server) };
  });

  app.post('/api/servers/:id/addons/bundles/:bundleId/install', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.install');
    const result = await ctx.tools.installBundle(server, (req.params as { bundleId: string }).bundleId, actorOf(req));
    return { ok: true, ...result };
  });

  // Plugin safety: checksum verification, declared permissions and warnings.
  app.get('/api/servers/:id/addons/safety', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    return await ctx.tools.addonSafety(server);
  });

  // Plugin install / update / remove history.
  app.get('/api/servers/:id/addons/history', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    const limit = Number((req.query as { limit?: string }).limit) || 200;
    return { history: ctx.tools.pluginHistory(server, limit) };
  });

  // Manual plugin/mod upload (multipart, field "file")
  app.post('/api/servers/:id/addons/upload', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.addons.install');
    const user = currentUser(req);
    if (!server.addon_kind) throw badRequest('This server type does not load plugins or mods. Use Paper, Purpur, Fabric, Forge or NeoForge.', 'NO_ADDON_SUPPORT');
    const dir = ctx.modrinth.addonsDir(server);
    await fs.promises.mkdir(dir, { recursive: true });
    let savedName: string | null = null;
    let savedSize = 0;
    let savedSha512: string | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        if (part.fieldname !== 'file' && part.fieldname !== 'addon') {
          part.file.resume();
          continue;
        }
        const name = safeAddonFilename(part.filename || '');
        const finalPath = path.join(dir, name);
        const disabledPath = `${finalPath}.disabled`;
        const tmp = path.join(dir, `.upload-${newId()}.part`);
        try {
          await pipeline(part.file, fs.createWriteStream(tmp));
          if (part.file.truncated) throw badRequest(`"${name}" is larger than the upload limit`);
          const st = await fs.promises.stat(tmp);
          if (st.size === 0) throw badRequest('The uploaded file is empty');
          const buf = await fs.promises.readFile(tmp);
          if (!(buf[0] === 0x50 && buf[1] === 0x4b)) throw badRequest('This is not a valid .jar/.zip archive');
          {
            const crypto = await import('node:crypto');
            savedSha512 = crypto.createHash('sha512').update(buf).digest('hex');
          }
          // Replace any existing file or disabled copy with the same name.
          await fs.promises.rm(finalPath, { force: true });
          await fs.promises.rm(disabledPath, { force: true });
          const existing = ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND filename = ?').get(server.id, name) as { id: string } | undefined;
          if (existing) ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(existing.id);
          await fs.promises.rename(tmp, finalPath);
          savedName = name;
          savedSize = st.size;
        } catch (err) {
          await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
        break;
      }
    } finally {
      // nothing else to clean up
    }
    if (!savedName) throw badRequest('Choose a .jar or .zip file to upload');
    ctx.modrinth.syncFiles(server);
    ctx.audit.log({
      user,
      action: 'addon.upload',
      server,
      details: `Uploaded ${savedName} (${savedSize} bytes) to ${server.addon_kind === 'mod' ? 'mods' : 'plugins'}`,
      ip: clientIp(req),
    });
    ctx.tools.recordPluginHistory(server, {
      filename: savedName,
      sha512: savedSha512,
      verified: null,
      action: 'upload',
      actor: actorOf(req),
    });
    const result = await ctx.modrinth.listAddons(server, { checkUpdates: false });
    reply.code(201);
    return { ...result, uploaded: savedName };
  });

  app.post('/api/servers/:id/addons/:aid/toggle', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.toggle');
    const body = parseBody(toggleSchema, req.body ?? {});
    const addon = await ctx.modrinth.toggleAddon(server, (req.params as { aid: string }).aid, body.enabled, actorOf(req));
    const sync = await ctx.servers.syncAddonPorts(server.id);
    return {
      addon,
      restarted: sync.restarted,
      containerRefreshed: sync.changed,
      wasRunning: sync.wasRunning,
      restartRequired: sync.wasRunning && !sync.restarted,
      notice: syncNotice(`${addon.project_title ?? addon.filename} ${addon.enabled === 1 ? 'enabled' : 'disabled'}`, sync),
    };
  });

  app.post('/api/servers/:id/addons/:aid/update', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.update');
    const addon = await ctx.modrinth.updateAddon(server, (req.params as { aid: string }).aid, actorOf(req));
    const sync = await ctx.servers.syncAddonPorts(server.id);
    return {
      addon,
      restarted: sync.restarted,
      containerRefreshed: sync.changed,
      wasRunning: sync.wasRunning,
      restartRequired: sync.wasRunning && !sync.restarted,
      notice: syncNotice(`Updated ${addon.project_title ?? addon.filename} to version ${addon.version_number ?? 'latest'}`, sync),
    };
  });

  app.delete('/api/servers/:id/addons/:aid', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.remove');
    await ctx.modrinth.deleteAddon(server, (req.params as { aid: string }).aid, actorOf(req));
    const sync = await ctx.servers.syncAddonPorts(server.id);
    return {
      ok: true,
      restarted: sync.restarted,
      containerRefreshed: sync.changed,
      wasRunning: sync.wasRunning,
      restartRequired: sync.wasRunning && !sync.restarted,
      notice: syncNotice('Removed add-on', sync),
    };
  });

  // ---------------------------------------------------------------- Modrinth browser

  app.get('/api/servers/:id/modrinth/search', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    const q = req.query as Record<string, string | undefined>;
    return await ctx.modrinth.search(server, {
      query: q.query,
      offset: Number(q.offset) || 0,
      limit: Number(q.limit) || 20,
      showIncompatible: q.showIncompatible === '1' || q.showIncompatible === 'true',
    });
  });

  app.post('/api/servers/:id/modrinth/resolve', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.addons.view');
    const body = parseBody(projectSchema, req.body);
    const resolved = await ctx.modrinth.resolveInstall(server, body.projectId, body.versionId ?? null);
    return { resolved };
  });

  app.post('/api/servers/:id/modrinth/install', async (req, reply) => {
    const server = requireServerPermission(ctx, req, 'server.addons.install');
    const body = parseBody(projectSchema, req.body);
    const resolved = await ctx.modrinth.resolveInstall(server, body.projectId, body.versionId ?? null);
    const installed = await ctx.modrinth.installResolved(server, resolved, actorOf(req));
    const sync = await ctx.servers.syncAddonPorts(server.id);
    const restartRequired = sync.wasRunning && !sync.restarted;
    const notice = sync.restarted
      ? `Installed ${installed.length} file${installed.length === 1 ? '' : 's'} — the running server was restarted with the updated port bindings.`
      : sync.changed
        ? `Installed ${installed.length} file${installed.length === 1 ? '' : 's'}. Updated port bindings will be applied the next time the server starts.`
        : `Installed ${installed.length} file${installed.length === 1 ? '' : 's'}.${restartRequired ? ' Restart the server to load them.' : ''}`;
    reply.code(201);
    return {
      installed,
      resolved,
      addons: (await ctx.modrinth.listAddons(server, { checkUpdates: false })).addons,
      restarted: sync.restarted,
      containerRefreshed: sync.changed,
      restartRequired,
      notice,
    };
  });
}
