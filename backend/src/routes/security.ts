import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden, notFound } from '../errors.js';
import { isValidIp } from '../services/security.js';
import { clientIp, parseBody, requirePermission } from './helpers.js';

const blockIpSchema = z.object({
  ip: z.string().trim().min(2).max(64),
  reason: z.string().max(300).optional().nullable(),
  durationMinutes: z.coerce.number().int().min(0).max(525600).optional().nullable(),
});

const fail2banSchema = z.object({
  enabled: z.boolean(),
  maxRetries: z.coerce.number().int().min(3).max(50).optional(),
  bantimeMin: z.coerce.number().int().min(1).max(1440).optional(),
});

const httpsSchema = z.object({
  domain: z.string().trim().min(4).max(253),
  email: z.string().trim().max(200).optional().nullable(),
  proxyKind: z.enum(['caddy', 'nginx']).optional(),
});

const firewallSchema = z.object({
  backend: z.enum(['ufw', 'iptables', 'nftables']).optional(),
  sshPort: z.coerce.number().int().min(1).max(65535).optional(),
  panelPort: z.coerce.number().int().min(1).max(65535).optional(),
  https: z.boolean().optional(),
});

const webhookSchema = z.object({ url: z.string().max(500).optional().nullable() });
const updateApplySchema = z.object({ action: z.enum(['update', 'rollback']) });

/** Panel-level security: blocked IPs, fail2ban-style blocking, HTTPS, firewall, alerts webhook, panel updates. */
export async function securityRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // ---------------------------------------------------------------- blocked IPs / fail2ban

  app.get('/api/security/blocked-ips', async (req) => {
    requirePermission(req, 'panel.security');
    return { ips: ctx.security.listBlockedIps() };
  });

  app.post('/api/security/blocked-ips', async (req, reply) => {
    const actor = requirePermission(req, 'panel.security');
    const body = parseBody(blockIpSchema, req.body);
    if (!isValidIp(body.ip)) throw badRequest('Enter a valid IPv4 or IPv6 address', 'INVALID_IP');
    const entry = ctx.security.blockIp(body.ip, body.reason ?? null, 'manual', body.durationMinutes ?? null);
    ctx.audit.log({ user: actor, action: 'security.ip_block', details: `Blocked ${entry.ip}${body.durationMinutes ? ` for ${body.durationMinutes} minute(s)` : ' permanently'}${body.reason ? `: ${body.reason}` : ''}`, ip: clientIp(req) });
    reply.code(201);
    return { entry };
  });

  app.delete('/api/security/blocked-ips/:ip', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const ip = (req.params as { ip: string }).ip;
    ctx.security.unblockIp(ip);
    ctx.audit.log({ user: actor, action: 'security.ip_unblock', details: `Unblocked ${ip}`, ip: clientIp(req) });
    return { ok: true };
  });

  app.get('/api/security/fail2ban', async (req) => {
    requirePermission(req, 'panel.security');
    return {
      enabled: ctx.settings.get('fail2ban_enabled') === '1',
      maxRetries: Math.max(3, Number(ctx.settings.get('fail2ban_max_retries')) || ctx.config.loginMaxAttempts),
      bantimeMin: Math.min(1440, Math.max(1, Number(ctx.settings.get('fail2ban_bantime_min')) || 15)),
      windowMinutes: Math.round(ctx.config.loginWindowMs / 60000),
    };
  });

  app.put('/api/security/fail2ban', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const body = parseBody(fail2banSchema, req.body);
    if (body.enabled) ctx.settings.set('fail2ban_enabled', '1');
    else ctx.settings.delete('fail2ban_enabled');
    if (body.maxRetries !== undefined) ctx.settings.set('fail2ban_max_retries', String(body.maxRetries));
    if (body.bantimeMin !== undefined) ctx.settings.set('fail2ban_bantime_min', String(body.bantimeMin));
    ctx.audit.log({ user: actor, action: 'security.fail2ban', details: `Automatic IP blocking ${body.enabled ? 'enabled' : 'disabled'}`, ip: clientIp(req) });
    return {
      enabled: ctx.settings.get('fail2ban_enabled') === '1',
      maxRetries: Number(ctx.settings.get('fail2ban_max_retries')) || ctx.config.loginMaxAttempts,
      bantimeMin: Number(ctx.settings.get('fail2ban_bantime_min')) || 15,
    };
  });

  app.get('/api/security/events', async (req) => {
    requirePermission(req, 'panel.security');
    const limit = Number((req.query as { limit?: string }).limit) || 100;
    return { events: ctx.security.listSecurityEvents(limit) };
  });

  // ---------------------------------------------------------------- HTTPS (Caddy / nginx helper)

  app.get('/api/security/https', async (req) => {
    requirePermission(req, 'panel.security');
    return ctx.security.httpsStatus();
  });

  app.post('/api/security/https/apply', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const body = parseBody(httpsSchema, req.body);
    const result = await ctx.security.applyHttps({ domain: body.domain, email: body.email ?? null, proxyKind: body.proxyKind });
    ctx.audit.log({ user: actor, action: 'security.https_apply', details: `Configured HTTPS for ${result.domain} (${result.proxyKind})`, ip: clientIp(req) });
    return result;
  });

  app.post('/api/security/https/remove', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const result = await ctx.security.removeHttps();
    ctx.audit.log({ user: actor, action: 'security.https_remove', details: 'Removed the HTTPS reverse proxy configuration', ip: clientIp(req) });
    return result;
  });

  // ---------------------------------------------------------------- firewall

  app.get('/api/security/firewall', async (req) => {
    requirePermission(req, 'panel.security');
    return ctx.security.firewallPreview();
  });

  app.post('/api/security/firewall/preview', async (req) => {
    requirePermission(req, 'panel.security');
    const body = parseBody(firewallSchema, req.body ?? {});
    return ctx.security.firewallPreview(body);
  });

  app.post('/api/security/firewall/apply', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const body = parseBody(firewallSchema, req.body ?? {});
    const result = await ctx.security.applyFirewall(body);
    ctx.audit.log({ user: actor, action: 'security.firewall_apply', details: `Firewall (${result.spec.backend}) ${result.applied ? 'applied' : 'rules generated'}`, ip: clientIp(req) });
    return result;
  });

  // ---------------------------------------------------------------- panel Discord webhook

  app.get('/api/security/webhook', async (req) => {
    requirePermission(req, 'panel.security');
    return { configured: Boolean(ctx.alerts.panelWebhook()) };
  });

  app.put('/api/security/webhook', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const body = parseBody(webhookSchema, req.body);
    ctx.alerts.setPanelWebhook(body.url ?? null);
    ctx.audit.log({ user: actor, action: 'security.webhook', details: body.url ? 'Updated the panel Discord alert webhook' : 'Removed the panel Discord alert webhook', ip: clientIp(req) });
    return { ok: true, configured: Boolean(ctx.alerts.panelWebhook()) };
  });

  app.post('/api/security/webhook/test', async (req) => {
    requirePermission(req, 'panel.security');
    const url = ctx.alerts.panelWebhook();
    if (!url) throw badRequest('Save a Discord webhook URL first', 'NO_WEBHOOK');
    const res = await ctx.alerts.sendTo(url, {
      title: 'RealmPanel test alert',
      description: 'Panel security alerts will appear in this channel.',
      color: 0x14b8a6,
    });
    return { ok: res.ok, status: res.status };
  });

  // ---------------------------------------------------------------- panel updates

  app.get('/api/security/update', async (req) => {
    requirePermission(req, 'panel.update');
    const result = await ctx.security.checkPanelUpdate();
    return {
      ...result,
      lastCheck: ctx.settings.get('panel_update_last_check'),
      repoConfigured: Boolean(ctx.config.repoUrl || ctx.settings.get('panel_update_repo')),
      canApply: ctx.security.canExecSystem(),
    };
  });

  app.post('/api/security/update/apply', async (req) => {
    const actor = requirePermission(req, 'panel.update');
    const body = parseBody(updateApplySchema, req.body);
    const result = await ctx.security.applyPanelUpdate(body.action);
    ctx.audit.log({ user: actor, action: `security.panel_${body.action}`, details: `Panel ${body.action}: ${result.message}`, ip: clientIp(req) });
    return result;
  });

  // ---------------------------------------------------------------- administrator 2FA reset

  app.post('/api/users/:id/2fa/reset', async (req) => {
    const actor = requirePermission(req, 'panel.security');
    const target = ctx.auth.getUser((req.params as { id: string }).id);
    if (!target) throw notFound('User not found');
    if (target.role === 'owner' && actor.role !== 'owner') throw forbidden('Only an Owner can reset two-factor authentication for an Owner account', 'OWNER_ONLY');
    if (target.id === actor.id) throw badRequest('Disable two-factor authentication from your own account settings instead', 'SELF_RESET');
    ctx.security.resetTwoFactor(target.id);
    ctx.audit.log({ user: actor, action: 'user.2fa_reset', details: `Reset two-factor authentication for "${target.username}"`, ip: clientIp(req) });
    return { ok: true };
  });
}
