import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PNG } from 'pngjs';
import { z } from 'zod';
import { badRequest } from '../errors.js';
import type { AppContext } from '../context.js';
import type { ServerRow } from '../types.js';
import { applyPropertyUpdates } from '../minecraft/properties.js';
import { buildPaperVelocityConfig, generateProxySecret } from '../services/security.js';
import { clientIp, currentUser, parseBody, requireServerPermission } from './helpers.js';

const alertsSchema = z.object({
  discordWebhook: z.string().max(500).optional().nullable(),
  alertCrash: z.boolean().optional(),
  alertJoin: z.boolean().optional(),
  alertSecurity: z.boolean().optional(),
  crashRestartEnabled: z.boolean().optional(),
  crashRestartMax: z.coerce.number().int().min(1).max(20).optional(),
  crashRestartWindowMin: z.coerce.number().int().min(1).max(1440).optional(),
});

const jvmSchema = z.object({
  aikarFlags: z.boolean().optional(),
  customJvmArgs: z.string().max(500).optional().nullable(),
});

const securitySchema = z.object({
  antiBotEnabled: z.boolean().optional(),
  antiBotMaxJoinsPerMinute: z.coerce.number().int().min(1).max(1000).optional(),
  antiBotMinPlaytimeSec: z.coerce.number().int().min(0).max(3600).optional(),
  antiBotWhitelistOnly: z.boolean().optional(),
  proxyMode: z.enum(['none', 'velocity', 'tcpShield', 'bungeeguard']).optional(),
  lockdownMode: z.boolean().optional(),
  whitelistEnforced: z.boolean().optional(),
  maxConnectionsPerIp: z.coerce.number().int().min(0).max(1000).optional(),
  connectionThrottleMs: z.coerce.number().int().min(0).max(60000).optional(),
  encryptBackups: z.boolean().optional(),
});

const toggleSchema = z.object({ enabled: z.boolean() });

async function syncProperties(ctx: AppContext, server: ServerRow, updates: Record<string, string | null>): Promise<void> {
  const serverDir = ctx.servers.serverDir(server.id);
  await fs.promises.mkdir(serverDir, { recursive: true });
  const propsFile = path.join(serverDir, 'server.properties');
  const raw = fs.existsSync(propsFile) ? await fs.promises.readFile(propsFile, 'utf8') : (await ctx.servers.readProperties(server)).raw;
  await fs.promises.writeFile(propsFile, applyPropertyUpdates(raw, updates), 'utf8');
}

/** Writes setting `connection-throttle` in bukkit.yml (milliseconds between connections from one IP). */
async function writeBukkitThrottle(ctx: AppContext, server: ServerRow, ms: number): Promise<void> {
  const dir = ctx.servers.serverDir(server.id);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'bukkit.yml');
  let raw = fs.existsSync(file)
    ? await fs.promises.readFile(file, 'utf8')
    : 'settings:\n  allow-end: true\n  warn-on-overload: true\n  connection-throttle: 4000\n  query-plugins: true\n  shutdown-message: Server closed\n';
  if (/^\s*connection-throttle\s*:/m.test(raw)) {
    raw = raw.replace(/^(\s*connection-throttle\s*:).*$/m, `$1 ${ms}`);
  } else if (/^settings\s*:\s*$/m.test(raw)) {
    raw = raw.replace(/^settings\s*:\s*$/m, `settings:\n  connection-throttle: ${ms}`);
  } else {
    raw = `${raw.replace(/\s*$/, '\n')}settings:\n  connection-throttle: ${ms}\n`;
  }
  await fs.promises.writeFile(file, raw, 'utf8');
}

/** Writes config/paper-global.yml so this Paper server trusts a Velocity-style proxy with modern forwarding. */
async function writeProxyConfig(ctx: AppContext, server: ServerRow, secret: string): Promise<void> {
  const dir = path.join(ctx.servers.serverDir(server.id), 'config');
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, 'paper-global.yml'), buildPaperVelocityConfig(secret, false), 'utf8');
}

function getProxySecret(ctx: AppContext, server: ServerRow): string | null {
  if (!server.proxy_secret) return null;
  try {
    return ctx.secretBox.decrypt(server.proxy_secret);
  } catch {
    return null;
  }
}

/** Server-level security & alert settings: Discord alerts, crash auto-restart, JVM flags, MOTD icon, anti-bot, proxy, lockdown. */
export async function serverSecurityRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // ---------------------------------------------------------------- alerts / crash auto-restart

  app.get('/api/servers/:id/alerts', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    return {
      configured: Boolean(server.discord_webhook),
      alertCrash: server.alert_crash === 1,
      alertJoin: server.alert_join === 1,
      alertSecurity: server.alert_security === 1,
      crashRestartEnabled: server.crash_restart_enabled === 1,
      crashRestartMax: server.crash_restart_max ?? 3,
      crashRestartWindowMin: server.crash_restart_window_min ?? 10,
    };
  });

  app.put('/api/servers/:id/alerts', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    const user = currentUser(req);
    const body = parseBody(alertsSchema, req.body ?? {});
    const changed: string[] = [];
    if (body.discordWebhook !== undefined) {
      // '' or null removes the webhook; anything else must be a valid Discord webhook URL.
      ctx.alerts.setServerWebhook(server, body.discordWebhook ?? null);
      changed.push(body.discordWebhook ? 'discord webhook' : 'discord webhook removed');
    }
    const updates: string[] = [];
    const params: unknown[] = [];
    if (body.alertCrash !== undefined) {
      updates.push('alert_crash = ?');
      params.push(body.alertCrash ? 1 : 0);
      changed.push(`crash alerts ${body.alertCrash ? 'on' : 'off'}`);
    }
    if (body.alertJoin !== undefined) {
      updates.push('alert_join = ?');
      params.push(body.alertJoin ? 1 : 0);
      changed.push(`join alerts ${body.alertJoin ? 'on' : 'off'}`);
    }
    if (body.alertSecurity !== undefined) {
      updates.push('alert_security = ?');
      params.push(body.alertSecurity ? 1 : 0);
      changed.push(`security alerts ${body.alertSecurity ? 'on' : 'off'}`);
    }
    if (body.crashRestartEnabled !== undefined) {
      updates.push('crash_restart_enabled = ?');
      params.push(body.crashRestartEnabled ? 1 : 0);
      changed.push(`crash auto-restart ${body.crashRestartEnabled ? 'on' : 'off'}`);
    }
    if (body.crashRestartMax !== undefined) {
      updates.push('crash_restart_max = ?');
      params.push(body.crashRestartMax);
      changed.push(`max restarts ${body.crashRestartMax}`);
    }
    if (body.crashRestartWindowMin !== undefined) {
      updates.push('crash_restart_window_min = ?');
      params.push(body.crashRestartWindowMin);
      changed.push(`restart window ${body.crashRestartWindowMin} min`);
    }
    if (updates.length) {
      params.push(server.id);
      ctx.db.prepare(`UPDATE servers SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }
    if (changed.length) {
      ctx.audit.log({ user, action: 'server.alerts', server, details: `Updated alerts: ${changed.join(', ')}`, ip: clientIp(req) });
    }
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    return {
      configured: Boolean(fresh.discord_webhook),
      alertCrash: fresh.alert_crash === 1,
      alertJoin: fresh.alert_join === 1,
      alertSecurity: fresh.alert_security === 1,
      crashRestartEnabled: fresh.crash_restart_enabled === 1,
      crashRestartMax: fresh.crash_restart_max ?? 3,
      crashRestartWindowMin: fresh.crash_restart_window_min ?? 10,
    };
  });

  app.post('/api/servers/:id/alerts/test', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    const res = await ctx.alerts.testServerWebhook(server);
    return { ok: res.ok, status: res.status };
  });

  // ---------------------------------------------------------------- JVM flags

  app.get('/api/servers/:id/jvm', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    return { aikarFlags: server.aikar_flags === 1, customJvmArgs: server.custom_jvm_args ?? null };
  });

  app.put('/api/servers/:id/jvm', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    const user = currentUser(req);
    const body = parseBody(jvmSchema, req.body ?? {});
    let customArgs: string | null | undefined;
    if (body.customJvmArgs !== undefined) {
      if (body.customJvmArgs === null || body.customJvmArgs.trim() === '') {
        customArgs = null;
      } else {
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u001f\u007f]/.test(body.customJvmArgs)) throw badRequest('JVM arguments must be on one line and contain no control characters');
        const tokens = body.customJvmArgs.trim().split(/\s+/);
        if (tokens.length > 60) throw badRequest('Too many JVM arguments (max 60)');
        for (const t of tokens) {
          if (!t.startsWith('-') || t.length > 300) throw badRequest(`Invalid JVM argument "${t.slice(0, 40)}". Every argument must start with "-", for example -XX:+UseG1GC`);
        }
        customArgs = tokens.join(' ');
      }
    }
    const updates: string[] = [];
    const params: unknown[] = [];
    if (body.aikarFlags !== undefined) {
      updates.push('aikar_flags = ?');
      params.push(body.aikarFlags ? 1 : 0);
    }
    if (customArgs !== undefined) {
      updates.push('custom_jvm_args = ?');
      params.push(customArgs);
    }
    if (updates.length) {
      params.push(server.id);
      ctx.db.prepare(`UPDATE servers SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      ctx.audit.log({
        user,
        action: 'server.jvm',
        server,
        details: `Updated JVM settings${body.aikarFlags !== undefined ? `, Aikar flags ${body.aikarFlags ? 'on' : 'off'}` : ''}${customArgs !== undefined ? `, custom args: ${customArgs ?? 'none'}` : ''}`,
        ip: clientIp(req),
      });
    }
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    return { aikarFlags: fresh.aikar_flags === 1, customJvmArgs: fresh.custom_jvm_args ?? null };
  });

  // ---------------------------------------------------------------- MOTD icon (64x64 PNG)

  app.get('/api/servers/:id/motd-icon', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.view');
    return { icon: server.motd_icon ?? null, configured: Boolean(server.motd_icon) };
  });

  app.post('/api/servers/:id/motd-icon', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    const user = currentUser(req);
    let buffer: Buffer | null = null;
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      if (part.fieldname !== 'icon' && part.fieldname !== 'file') {
        part.file.resume();
        continue;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of part.file) {
        total += (chunk as Buffer).length;
        if (total > 64 * 1024) throw badRequest('The MOTD icon must be a 64x64 PNG smaller than 64 KB', 'ICON_TOO_LARGE');
        chunks.push(chunk as Buffer);
      }
      buffer = Buffer.concat(chunks);
      break;
    }
    if (!buffer || !buffer.length) throw badRequest('Choose a 64x64 PNG image to upload');
    if (!(buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47)) {
      throw badRequest('The MOTD icon must be a PNG image (server-icon.png, 64x64 pixels)', 'INVALID_ICON');
    }
    let width = 0;
    let height = 0;
    try {
      const decoded = PNG.sync.read(buffer);
      width = decoded.width;
      height = decoded.height;
    } catch {
      throw badRequest('The file is not a valid PNG image', 'INVALID_ICON');
    }
    if (width !== 64 || height !== 64) {
      throw badRequest(`The MOTD icon must be exactly 64x64 pixels (yours is ${width}x${height})`, 'INVALID_ICON');
    }
    const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
    ctx.db.prepare('UPDATE servers SET motd_icon = ? WHERE id = ?').run(dataUrl, server.id);
    // Also write server-icon.png so the Minecraft server shows the icon in the multiplayer list.
    await fs.promises.mkdir(ctx.servers.serverDir(server.id), { recursive: true });
    await fs.promises.writeFile(path.join(ctx.servers.serverDir(server.id), 'server-icon.png'), buffer);
    ctx.audit.log({ user, action: 'server.motd_icon', server, details: 'Updated the server MOTD icon (server-icon.png)', ip: clientIp(req) });
    return { icon: dataUrl, configured: true };
  });

  app.delete('/api/servers/:id/motd-icon', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.alerts');
    const user = currentUser(req);
    ctx.db.prepare('UPDATE servers SET motd_icon = NULL WHERE id = ?').run(server.id);
    await fs.promises.rm(path.join(ctx.servers.serverDir(server.id), 'server-icon.png'), { force: true }).catch(() => undefined);
    ctx.audit.log({ user, action: 'server.motd_icon', server, details: 'Removed the server MOTD icon', ip: clientIp(req) });
    return { ok: true, icon: null, configured: false };
  });

  // ---------------------------------------------------------------- server security (anti-bot, proxy, lockdown)

  app.get('/api/servers/:id/security', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.security');
    const status = await ctx.servers.getStatus(server, { sample: false });
    return {
      antiBotEnabled: server.anti_bot_enabled === 1,
      antiBotMaxJoinsPerMinute: server.anti_bot_max_joins_per_minute ?? 8,
      antiBotMinPlaytimeSec: server.anti_bot_min_playtime_sec ?? 30,
      antiBotWhitelistOnly: server.anti_bot_whitelist_only === 1,
      proxyMode: server.proxy_mode ?? 'none',
      proxySecretConfigured: Boolean(server.proxy_secret),
      lockdownMode: server.lockdown_mode === 1,
      whitelistEnforced: server.whitelist_enforced === 1,
      maxConnectionsPerIp: server.max_connections_per_ip ?? 0,
      connectionThrottleMs: server.connection_throttle_ms ?? 0,
      encryptBackups: server.encrypt_backups === 1,
      serverState: status.containerState,
      canManageProxyConfig: true,
    };
  });

  app.put('/api/servers/:id/security', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.security');
    const user = currentUser(req);
    const body = parseBody(securitySchema, req.body ?? {});
    const updates: string[] = [];
    const params: unknown[] = [];
    const changed: string[] = [];
    let generatedSecret: string | undefined;

    if (body.antiBotEnabled !== undefined) {
      updates.push('anti_bot_enabled = ?');
      params.push(body.antiBotEnabled ? 1 : 0);
      changed.push(`anti-bot ${body.antiBotEnabled ? 'on' : 'off'}`);
    }
    if (body.antiBotMaxJoinsPerMinute !== undefined) {
      updates.push('anti_bot_max_joins_per_minute = ?');
      params.push(body.antiBotMaxJoinsPerMinute);
      changed.push(`max joins/min ${body.antiBotMaxJoinsPerMinute}`);
    }
    if (body.antiBotMinPlaytimeSec !== undefined) {
      updates.push('anti_bot_min_playtime_sec = ?');
      params.push(body.antiBotMinPlaytimeSec);
      changed.push(`min playtime ${body.antiBotMinPlaytimeSec}s`);
    }
    if (body.antiBotWhitelistOnly !== undefined) {
      updates.push('anti_bot_whitelist_only = ?');
      params.push(body.antiBotWhitelistOnly ? 1 : 0);
      changed.push(`whitelist-only ${body.antiBotWhitelistOnly ? 'on' : 'off'}`);
    }
    if (body.proxyMode !== undefined) {
      updates.push('proxy_mode = ?');
      params.push(body.proxyMode);
      changed.push(`proxy mode ${body.proxyMode}`);
    }
    if (body.lockdownMode !== undefined) {
      updates.push('lockdown_mode = ?');
      params.push(body.lockdownMode ? 1 : 0);
      changed.push(`lockdown ${body.lockdownMode ? 'on' : 'off'}`);
    }
    if (body.whitelistEnforced !== undefined) {
      updates.push('whitelist_enforced = ?');
      params.push(body.whitelistEnforced ? 1 : 0);
      changed.push(`whitelist ${body.whitelistEnforced ? 'enforced' : 'not enforced'}`);
      await syncProperties(ctx, server, {
        'white-list': body.whitelistEnforced ? 'true' : 'false',
        'enforce-whitelist': body.whitelistEnforced ? 'true' : 'false',
      });
    }
    if (body.maxConnectionsPerIp !== undefined) {
      updates.push('max_connections_per_ip = ?');
      params.push(body.maxConnectionsPerIp);
      changed.push(`max connections per IP ${body.maxConnectionsPerIp}`);
    }
    if (body.connectionThrottleMs !== undefined) {
      updates.push('connection_throttle_ms = ?');
      params.push(body.connectionThrottleMs);
      changed.push(`connection throttle ${body.connectionThrottleMs} ms`);
      await writeBukkitThrottle(ctx, server, body.connectionThrottleMs);
    }
    if (body.encryptBackups !== undefined) {
      updates.push('encrypt_backups = ?');
      params.push(body.encryptBackups ? 1 : 0);
      changed.push(`backup encryption ${body.encryptBackups ? 'on' : 'off'}`);
    }
    if (updates.length) {
      params.push(server.id);
      ctx.db.prepare(`UPDATE servers SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    if (fresh.proxy_mode === 'velocity' || fresh.proxy_mode === 'tcpShield') {
      let secret = getProxySecret(ctx, fresh);
      if (!secret) {
        generatedSecret = generateProxySecret();
        secret = generatedSecret;
        ctx.db.prepare('UPDATE servers SET proxy_secret = ? WHERE id = ?').run(ctx.secretBox.encrypt(secret), fresh.id);
      }
      await writeProxyConfig(ctx, fresh, secret);
      changed.push(`wrote config/paper-global.yml for ${fresh.proxy_mode} forwarding`);
    }
    if (changed.length) {
      ctx.audit.log({ user, action: 'server.security', server: fresh, details: `Updated security: ${changed.join(', ')}`, ip: clientIp(req) });
    }
    if (fresh.lockdown_mode === 1 && body.lockdownMode === true) {
      ctx.security.recordSecurityEvent('lockdown_enabled', `Lockdown enabled on "${fresh.name}"`, clientIp(req), { id: user.id, username: user.username }, false);
    }
    return {
      antiBotEnabled: fresh.anti_bot_enabled === 1,
      antiBotMaxJoinsPerMinute: fresh.anti_bot_max_joins_per_minute ?? 8,
      antiBotMinPlaytimeSec: fresh.anti_bot_min_playtime_sec ?? 30,
      antiBotWhitelistOnly: fresh.anti_bot_whitelist_only === 1,
      proxyMode: fresh.proxy_mode ?? 'none',
      // `fresh` was read before a newly generated secret was saved, so account for it explicitly.
      proxySecretConfigured: Boolean(fresh.proxy_secret) || Boolean(generatedSecret),
      lockdownMode: fresh.lockdown_mode === 1,
      whitelistEnforced: fresh.whitelist_enforced === 1,
      maxConnectionsPerIp: fresh.max_connections_per_ip ?? 0,
      connectionThrottleMs: fresh.connection_throttle_ms ?? 0,
      encryptBackups: fresh.encrypt_backups === 1,
      ...(generatedSecret ? { proxySecret: generatedSecret, proxySecretGenerated: true } : {}),
    };
  });

  // Generates a fresh modern-forwarding secret. Shown once; only "configured" is stored for the UI.
  app.post('/api/servers/:id/security/proxy-secret', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.security');
    const user = currentUser(req);
    const secret = generateProxySecret();
    ctx.db.prepare('UPDATE servers SET proxy_secret = ? WHERE id = ?').run(ctx.secretBox.encrypt(secret), server.id);
    const fresh = ctx.servers.getServerRow(server.id) ?? server;
    const mode = fresh.proxy_mode || 'none';
    if (mode === 'velocity' || mode === 'tcpShield') await writeProxyConfig(ctx, fresh, secret);
    ctx.audit.log({
      user,
      action: 'server.proxy_secret',
      server: fresh,
      details: `Generated a new proxy forwarding secret${mode === 'velocity' || mode === 'tcpShield' ? ' and wrote config/paper-global.yml' : ''}`,
      ip: clientIp(req),
    });
    return { secret, proxyMode: mode, proxySecretConfigured: true };
  });

  app.post('/api/servers/:id/lockdown', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.security');
    const user = currentUser(req);
    const body = parseBody(toggleSchema, req.body ?? {});
    ctx.db.prepare('UPDATE servers SET lockdown_mode = ? WHERE id = ?').run(body.enabled ? 1 : 0, server.id);
    ctx.audit.log({
      user,
      action: 'server.lockdown',
      server,
      details: body.enabled ? 'Enabled lockdown mode (new joins are kicked until it is turned off)' : 'Disabled lockdown mode',
      ip: clientIp(req),
    });
    if (body.enabled) {
      ctx.security.recordSecurityEvent('lockdown_enabled', `Lockdown enabled on "${server.name}"`, clientIp(req), { id: user.id, username: user.username }, false);
    }
    return { ok: true, lockdownMode: body.enabled };
  });

  app.post('/api/servers/:id/whitelist-enforce', async (req) => {
    const server = requireServerPermission(ctx, req, 'server.security');
    const user = currentUser(req);
    const body = parseBody(toggleSchema, req.body ?? {});
    ctx.db.prepare('UPDATE servers SET whitelist_enforced = ? WHERE id = ?').run(body.enabled ? 1 : 0, server.id);
    await syncProperties(ctx, server, {
      'white-list': body.enabled ? 'true' : 'false',
      'enforce-whitelist': body.enabled ? 'true' : 'false',
    });
    ctx.audit.log({
      user,
      action: 'server.whitelist_enforce',
      server,
      details: body.enabled ? 'Turned whitelist on in server.properties' : 'Turned whitelist off in server.properties',
      ip: clientIp(req),
    });
    return { ok: true, whitelistEnforced: body.enabled };
  });
}
