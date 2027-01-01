import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APP_VERSION } from '../config.js';
import { HttpError, badRequest, conflict } from '../errors.js';
import { isPanelAdminRole } from '../permissions.js';
import { AUDIT_ACTION_GROUPS } from '../services/audit.js';
import { clientIp, currentUser, originOf, parseBody, requireOwnerOrAdmin, requirePermission } from './helpers.js';

const settingsSchema = z.object({
  panelPort: z.coerce.number().int('Port must be a whole number').min(1024, 'Port must be between 1024 and 65535').max(65535, 'Port must be between 1024 and 65535').optional(),
  publicUrl: z.string().max(300).optional().nullable(),
});

const driveConfigSchema = z.object({
  clientId: z.string().trim().min(10, 'Client ID is too short').max(250),
  clientSecret: z.string().max(300).optional(),
  clearClientSecret: z.boolean().optional(),
});

const swapAddSchema = z.object({
  sizeMb: z.coerce.number().int('Swap size must be a whole number of megabytes').min(256, 'Swap size must be at least 256 MB').max(65536, 'Swap size must be at most 65536 MB (64 GB)'),
  confirmReplace: z.boolean().optional(),
});

function isPortListeningFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen({ port, host: '0.0.0.0', exclusive: true });
  });
}

function normalizePublicUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('Public URL must be a full address such as https://panel.example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('Public URL must start with http:// or https://');
  if (url.username || url.password) throw badRequest('Public URL must not contain a username or password');
  if (url.search || url.hash) throw badRequest('Public URL must not contain a query string or #fragment');
  if (url.pathname !== '/' && url.pathname !== '') throw badRequest('Public URL must be just the address (for example https://panel.example.com), without a path');
  return url.origin;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function callbackPage(ok: boolean, message: string): string {
  const payload = JSON.stringify({ type: 'realmpanel-drive', ok, message }).replace(/</g, '\\u003c');
  const title = ok ? 'Google Drive connected' : 'Google Drive connection failed';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#e2e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}main{max-width:440px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 10px;color:${ok ? '#2dd4bf' : '#f87171'}}p{color:#94a3b8;line-height:1.5;margin:0 0 18px}a{color:#2dd4bf}</style>
</head><body><main><h1>${escapeHtml(title)}</h1><p id="msg">${escapeHtml(message)}</p><p><a href="/?drive=${ok ? 'connected' : 'error'}">Return to RealmPanel</a></p></main>
<script>(function(){var payload=${payload};try{if(window.opener){window.opener.postMessage(payload,window.location.origin);window.close();}else{window.location.replace(payload.ok?'/?drive=connected':'/?drive=error&message='+encodeURIComponent(payload.message||''));}}catch(e){document.getElementById('msg').textContent=payload.message||'You can close this window.';}})();</script>
</body></html>`;
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  const effectivePort = () => {
    const stored = Number(ctx.settings.get('panel_port'));
    return Number.isInteger(stored) && stored >= 1 && stored <= 65535 ? stored : ctx.config.port;
  };

  // ---------------------------------------------------------------- panel settings

  app.get('/api/settings', async (req) => {
    requirePermission(req, 'panel.settings');
    return {
      panelPort: effectivePort(),
      defaultPort: ctx.config.port,
      panelPortOverridden: ctx.settings.get('panel_port') !== null,
      allowSelfRestart: ctx.config.allowSelfRestart,
      publicUrl: ctx.drive.getPublicUrl(),
      maxUploadMb: Math.round(ctx.config.maxUploadBytes / 1024 / 1024),
      sessionTtlDays: ctx.config.sessionTtlDays,
      loginMaxAttempts: ctx.config.loginMaxAttempts,
      loginWindowMinutes: Math.round(ctx.config.loginWindowMs / 60000),
      appVersion: APP_VERSION,
      dataDir: ctx.config.dataDir,
      runtime: ctx.runtime.kind,
    };
  });

  app.put('/api/settings', async (req) => {
    const admin = requirePermission(req, 'panel.settings');
    const body = parseBody(settingsSchema, req.body);
    let restartRequired = false;
    const previousPort = effectivePort();
    let newPort = previousPort;
    const changes: string[] = [];

    if (body.panelPort !== undefined && body.panelPort !== previousPort) {
      newPort = body.panelPort;
      if (!(await isPortListeningFree(newPort))) {
        throw conflict(`Port ${newPort} is already in use on this machine. Pick another port.`, 'PORT_IN_USE');
      }
      if (newPort === ctx.config.port) ctx.settings.delete('panel_port');
      else ctx.settings.set('panel_port', String(newPort));
      restartRequired = true;
      changes.push(`panel port ${previousPort} -> ${newPort}`);
    }

    if (body.publicUrl !== undefined) {
      const normalized = normalizePublicUrl(body.publicUrl ?? '');
      ctx.drive.setPublicUrl(normalized);
      changes.push(normalized ? `public URL set to ${normalized}` : 'public URL cleared');
    }

    if (changes.length) {
      ctx.audit.log({ user: admin, action: 'settings.update', details: changes.join('; '), ip: clientIp(req) });
    }
    const restarting = restartRequired && ctx.config.allowSelfRestart;
    if (restarting) {
      // The response is sent first; the process then exits and systemd restarts it on the new port.
      const timer = setTimeout(() => {
        try {
          ctx.requestRestart();
        } catch (err) {
          ctx.log?.warn?.({ err }, 'Self-restart failed');
        }
      }, 700);
      timer.unref?.();
    }
    return {
      ok: true,
      panelPort: newPort,
      restartRequired,
      restarting,
      message: restartRequired
        ? restarting
          ? `Saved. RealmPanel is restarting on port ${newPort}. Open http://<your-server-ip>:${newPort} in a moment.`
          : `Saved. Restart the RealmPanel service (sudo systemctl restart realmpanel) and then open port ${newPort}.`
        : 'Settings saved.',
    };
  });

  // ---------------------------------------------------------------- VPS stats

  app.get('/api/system/stats', async (req) => {
    const actor = requirePermission(req, 'panel.settings');
    const stats = await ctx.systemStats();
    const ownerAdminOnly = isPanelAdminRole(actor.role);
    const systemOpsEnabled = ctx.security.canExecSystem();
    return {
      ...stats,
      swap: {
        ...stats.swap,
        ownerAdminOnly,
        systemOpsEnabled,
        canManage: ownerAdminOnly && systemOpsEnabled,
      },
    };
  });

  // Swap management (Owner/Admin only, applied through the privileged helper script).
  app.post('/api/system/swap', async (req) => {
    const actor = requireOwnerOrAdmin(req);
    const body = parseBody(swapAddSchema, req.body);
    const result = await ctx.security.addSwap({ sizeMb: body.sizeMb, confirmReplace: body.confirmReplace === true });
    ctx.audit.log({
      user: actor,
      action: 'system.swap_add',
      details: `Added ${body.sizeMb} MB swap file at /swapfile${body.confirmReplace ? ' (replaced existing swap file)' : ''}`,
      ip: clientIp(req),
    });
    return result;
  });

  app.delete('/api/system/swap', async (req) => {
    const actor = requireOwnerOrAdmin(req);
    const before = await ctx.systemStats();
    const result = await ctx.security.removeSwap();
    const removedMb = result.removedMb ?? before.swap.swapfile.sizeMb ?? before.swap.totalMb;
    ctx.audit.log({
      user: actor,
      action: 'system.swap_remove',
      details: removedMb > 0 ? `Removed swap file /swapfile (${Math.round(removedMb)} MB)` : 'Removed the RealmPanel swap file /swapfile',
      ip: clientIp(req),
    });
    return result;
  });

  // ---------------------------------------------------------------- audit log

  app.get('/api/audit', async (req) => {
    requirePermission(req, 'panel.audit');
    const q = req.query as { limit?: string; offset?: string; action?: string; group?: string };
    const prefix = q.group && AUDIT_ACTION_GROUPS.includes(q.group) ? q.group : q.action && /^[a-z_.]{1,40}$/i.test(q.action) ? q.action : null;
    return { ...ctx.audit.list({ limit: Number(q.limit) || 100, offset: Number(q.offset) || 0, action: prefix }), groups: AUDIT_ACTION_GROUPS };
  });

  // CSV export of the audit log (same filters as /api/audit, up to 10,000 newest rows).
  app.get('/api/audit/export.csv', async (req, reply) => {
    requirePermission(req, 'panel.audit');
    const q = req.query as { action?: string; group?: string };
    const prefix = q.group && AUDIT_ACTION_GROUPS.includes(q.group) ? q.group : q.action && /^[a-z_.]{1,40}$/i.test(q.action) ? q.action : null;
    const where = prefix ? 'WHERE action LIKE ?' : '';
    const params = prefix ? [`${prefix}%`] : [];
    const rows = ctx.db.prepare(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 10000`).all(...params) as Array<Record<string, unknown>>;
    const esc = (v: unknown) => {
      let s = v === null || v === undefined ? '' : String(v);
      // Neutralise spreadsheet formula injection, then quote.
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['id', 'created_at', 'username', 'action', 'server_name', 'details', 'ip'];
    const csv = '\uFEFF' + [header.join(','), ...rows.map((r) => header.map((h) => esc(r[h])).join(','))].join('\r\n') + '\r\n';
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="realmpanel-audit.csv"');
    return reply.send(csv);
  });

  // ---------------------------------------------------------------- Google Drive (admin)

  app.get('/api/drive/status', async (req) => {
    requirePermission(req, 'panel.drive');
    return ctx.drive.getStatus(originOf(req));
  });

  app.put('/api/drive/config', async (req) => {
    const admin = requirePermission(req, 'panel.drive');
    const body = parseBody(driveConfigSchema, req.body);
    const clientId = body.clientId.trim();
    if (!/^[A-Za-z0-9_-]{8,}\.apps\.googleusercontent\.com$/.test(clientId)) {
      throw badRequest('That does not look like a Google OAuth Client ID. It normally ends with .apps.googleusercontent.com', 'INVALID_CLIENT_ID');
    }
    const secret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : undefined;
    if (secret && !/^\S{8,300}$/.test(secret)) throw badRequest('That does not look like a valid Google OAuth Client secret', 'INVALID_CLIENT_SECRET');
    if (body.clearClientSecret) {
      ctx.drive.setClientConfig(clientId, null);
    } else if (secret) {
      ctx.drive.setClientConfig(clientId, secret);
    } else {
      if (!ctx.drive.getClientSecret()) throw badRequest('Enter the Google OAuth Client secret as well', 'CLIENT_SECRET_REQUIRED');
      ctx.drive.setClientConfig(clientId, undefined);
    }
    ctx.audit.log({ user: admin, action: 'drive.config', details: `Updated Google OAuth client settings (${body.clearClientSecret ? 'secret cleared' : secret ? 'secret replaced' : 'secret kept'})`, ip: clientIp(req) });
    return { status: ctx.drive.getStatus(originOf(req)), message: 'Google OAuth client saved.' };
  });

  app.get('/api/drive/auth-url', async (req) => {
    const admin = requirePermission(req, 'panel.drive');
    const result = ctx.drive.buildAuthUrl(admin.id, originOf(req));
    ctx.audit.log({ user: admin, action: 'drive.connect_started', details: 'Started Google Drive connection', ip: clientIp(req) });
    return result;
  });

  app.delete('/api/drive/connection', async (req) => {
    const admin = requirePermission(req, 'panel.drive');
    await ctx.drive.disconnect();
    ctx.audit.log({ user: admin, action: 'drive.disconnect', details: 'Disconnected Google Drive and revoked the stored token', ip: clientIp(req) });
    return { ok: true, status: ctx.drive.getStatus(originOf(req)) };
  });

  // Public OAuth redirect target. Security comes from the single-use, short-lived, PKCE-bound state.
  app.get('/api/drive/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    const wantsHtml = String(req.headers.accept || '').includes('text/html');
    reply.header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    reply.header('Cache-Control', 'no-store');

    const html = (ok: boolean, message: string, status: number) => {
      reply.code(status).type('text/html; charset=utf-8');
      return callbackPage(ok, message);
    };

    if (q.error) {
      const message = `Google did not grant access: ${String(q.error_description || q.error).slice(0, 200)}`;
      if (wantsHtml) return html(false, message, 400);
      reply.code(400);
      return { ok: false, error: message, code: 'OAUTH_DENIED' };
    }
    if (!q.code || !q.state || typeof q.code !== 'string' || typeof q.state !== 'string') {
      const message = 'Missing OAuth code or state. Start the Google Drive connection again from Panel settings.';
      if (wantsHtml) return html(false, message, 400);
      reply.code(400);
      return { ok: false, error: message, code: 'OAUTH_STATE' };
    }
    try {
      const result = await ctx.drive.handleOAuthCallback(q.code.slice(0, 2000), q.state.slice(0, 500));
      const user = ctx.auth.getUser(result.userId) ?? null;
      ctx.audit.log({ user, action: 'drive.connect', details: `Connected Google Drive${result.email ? ` as ${result.email}` : ''}`, ip: clientIp(req) });
      const message = result.email ? `Connected as ${result.email}. You can close this window.` : 'Google Drive is connected. You can close this window.';
      if (wantsHtml) return html(true, message, 200);
      return { ok: true, email: result.email };
    } catch (err) {
      const message = (err as Error).message || 'Google Drive connection failed';
      const code = err instanceof HttpError ? err.code : 'OAUTH_FAILED';
      ctx.log?.warn?.({ err }, 'Google Drive OAuth callback failed');
      if (wantsHtml) return html(false, message, 400);
      reply.code(400);
      return { ok: false, error: message, code };
    }
  });

  app.get('/api/me/panel-info', async (req) => {
    const user = currentUser(req);
    return { user: { id: user.id, username: user.username, role: user.role }, appVersion: APP_VERSION };
  });

  // Small helper route used by the frontend to check whether the Drive popup callback can be expected to work.
  app.get('/api/drive/expected-redirect', async (req) => {
    requirePermission(req, 'panel.drive');
    const origin = originOf(req);
    return { redirectUri: ctx.drive.getRedirectUri(origin), publicUrl: ctx.drive.getPublicUrl(), origin };
  });
}
