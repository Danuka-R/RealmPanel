import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/crypto.js';
import { NET_HELPER_PATH, type CommandExecutor } from '../src/services/security.js';
import { hotp, totpStep } from '../src/services/totp.js';
import { extractZipSafely } from '../src/services/zip.js';
import {
  USER_PASSWORD,
  authHeaders,
  createServer,
  createTestApp,
  createUser,
  login,
  setupAdmin,
  waitFor,
  type TestApp,
} from './helpers.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const WEBHOOK_URL = 'https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const WEBHOOK_TOKEN_PART = 'AbCdEfGhIjKlMnOpQrStUvWxYz';

// =====================================================================================================================
// A. Panel security: blocked IPs, fail2ban-style auto blocking, security events and panel permission gates
// =====================================================================================================================

describe('panel security: blocked IPs, fail2ban, security events and panel permissions', () => {
  let t: TestApp;
  let token: string;
  let adminId: string;
  let bobId: string;
  let viewerToken: string;
  let moderatorToken: string;

  const req = (method: Method, url: string, payload?: unknown, tk = token) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  const loginFrom = (ip: string, username: string, password: string, code?: string) =>
    t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: code === undefined ? { username, password } : { username, password, code },
      remoteAddress: ip,
    });

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await setupAdmin(t.app);
    token = admin.token;
    adminId = admin.user.id;
    bobId = (await createUser(t.app, token, 'bob', USER_PASSWORD, 'user')).id;
    await createUser(t.app, token, 'viewer1', USER_PASSWORD, 'viewer');
    await createUser(t.app, token, 'mod1', USER_PASSWORD, 'moderator');
    viewerToken = await login(t.app, 'viewer1', USER_PASSWORD);
    moderatorToken = await login(t.app, 'mod1', USER_PASSWORD);
  });

  afterAll(async () => {
    await t.close();
  });

  it('blocks, lists, expires and unblocks IP addresses and refuses sign-ins from blocked IPs', async () => {
    expect((await req('GET', '/api/security/blocked-ips')).json()).toEqual({ ips: [] });

    // Permanent manual block.
    const created = await req('POST', '/api/security/blocked-ips', { ip: '198.51.100.10', reason: 'Abuse report' });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().entry).toMatchObject({ ip: '198.51.100.10', reason: 'Abuse report', source: 'manual', expires_at: null });
    expect(Date.parse(created.json().entry.created_at)).toBeGreaterThan(Date.now() - 10_000);

    // Blocking the same IP again updates the existing entry (with an expiry) instead of duplicating it.
    const updated = await req('POST', '/api/security/blocked-ips', { ip: '198.51.100.10', reason: 'Second reason', durationMinutes: 30 });
    expect(updated.statusCode, updated.body).toBe(201);
    expect(updated.json().entry).toMatchObject({ ip: '198.51.100.10', reason: 'Second reason', source: 'manual' });
    const expiresAt = Date.parse(updated.json().entry.expires_at);
    expect(expiresAt).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 31 * 60_000);

    // IPv6 addresses are supported; no reason or duration is fine too.
    const v6 = await req('POST', '/api/security/blocked-ips', { ip: '2001:db8::99' });
    expect(v6.statusCode, v6.body).toBe(201);
    expect(v6.json().entry).toMatchObject({ ip: '2001:db8::99', reason: null, expires_at: null });

    const list = (await req('GET', '/api/security/blocked-ips')).json().ips as Array<{ ip: string }>;
    expect(list.map((e) => e.ip).sort()).toEqual(['198.51.100.10', '2001:db8::99']);

    // Validation.
    for (const bad of ['999.1.1.1', 'not-an-ip', '1.2.3', '1.2.3.4.5', '12345', 'gggg::1']) {
      const res = await req('POST', '/api/security/blocked-ips', { ip: bad });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().code, bad).toBe('INVALID_IP');
    }
    for (const payload of [{}, { ip: '' }, { ip: 123 }, { ip: '198.51.100.20', durationMinutes: -1 }, { ip: '198.51.100.20', durationMinutes: 525601 }, { ip: '198.51.100.20', durationMinutes: 'soon' }, { ip: '198.51.100.20', reason: 5 }]) {
      const res = await req('POST', '/api/security/blocked-ips', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await t.app.inject({ method: 'GET', url: '/api/security/blocked-ips' })).statusCode).toBe(401);

    // A blocked IP cannot sign in - not even with the correct password - and the reason is shown.
    const block = await req('POST', '/api/security/blocked-ips', { ip: '203.0.113.50', reason: 'Brute force', durationMinutes: 15 });
    expect(block.statusCode).toBe(201);
    const blockedLogin = await loginFrom('203.0.113.50', 'bob', USER_PASSWORD);
    expect(blockedLogin.statusCode).toBe(403);
    expect(blockedLogin.json().code).toBe('IP_BLOCKED');
    expect(blockedLogin.json().error).toContain('Brute force');
    expect((await loginFrom('203.0.113.50', 'bob', 'WrongPassword1')).statusCode).toBe(403);
    // Other IPs are unaffected.
    expect((await loginFrom('203.0.113.51', 'bob', USER_PASSWORD)).statusCode).toBe(200);

    // Unblocking lets the IP sign in again; unblocking an unknown IP is harmless.
    expect((await req('DELETE', '/api/security/blocked-ips/203.0.113.50')).json()).toEqual({ ok: true });
    expect((await loginFrom('203.0.113.50', 'bob', USER_PASSWORD)).statusCode).toBe(200);
    expect((await req('DELETE', '/api/security/blocked-ips/203.0.113.50')).statusCode).toBe(200);

    // Expired blocks are ignored on sign-in and cleaned up from the list.
    await req('POST', '/api/security/blocked-ips', { ip: '203.0.113.52', reason: 'Soon over', durationMinutes: 1 });
    t.app.ctx.db.prepare('UPDATE blocked_ips SET expires_at = ? WHERE ip = ?').run(new Date(Date.now() - 1000).toISOString(), '203.0.113.52');
    expect((await loginFrom('203.0.113.52', 'bob', USER_PASSWORD)).statusCode).toBe(200);
    expect(t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM blocked_ips WHERE ip = ?').get('203.0.113.52')).toEqual({ c: 0 });
    t.app.ctx.db
      .prepare('INSERT INTO blocked_ips (ip, reason, source, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run('198.51.100.99', 'old', 'manual', new Date(Date.now() - 7_200_000).toISOString(), new Date(Date.now() - 3_600_000).toISOString());
    const afterPrune = (await req('GET', '/api/security/blocked-ips')).json().ips as Array<{ ip: string }>;
    expect(afterPrune.some((e) => e.ip === '198.51.100.99')).toBe(false);
    expect(t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM blocked_ips WHERE ip = ?').get('198.51.100.99')).toEqual({ c: 0 });

    // Both actions are audited.
    const actions = t.app.ctx.audit.list({ action: 'security.ip_', limit: 50 }).entries.map((e) => e.action);
    expect(actions).toContain('security.ip_block');
    expect(actions).toContain('security.ip_unblock');
  });

  it('auto-blocks an IP after repeated failed sign-ins when fail2ban mode is enabled', async () => {
    const initial = await req('GET', '/api/security/fail2ban');
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ enabled: false, maxRetries: 5, bantimeMin: 15, windowMinutes: 15 });

    // Validation.
    for (const payload of [{}, { enabled: 'yes' }, { enabled: true, maxRetries: 2 }, { enabled: true, maxRetries: 51 }, { enabled: true, bantimeMin: 0 }, { enabled: true, bantimeMin: 1441 }]) {
      expect((await req('PUT', '/api/security/fail2ban', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }

    const configured = await req('PUT', '/api/security/fail2ban', { enabled: true, maxRetries: 3, bantimeMin: 10 });
    expect(configured.statusCode, configured.body).toBe(200);
    expect(configured.json()).toEqual({ enabled: true, maxRetries: 3, bantimeMin: 10 });
    expect((await req('GET', '/api/security/fail2ban')).json()).toEqual({ enabled: true, maxRetries: 3, bantimeMin: 10, windowMinutes: 15 });

    // Two failures are not enough.
    const ip = '203.0.113.60';
    for (let i = 0; i < 2; i++) {
      const res = await loginFrom(ip, 'bob', 'WrongPass123');
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
      expect(t.app.ctx.security.isIpBlocked(ip)).toBeNull();
    }
    // The third failure triggers the automatic block.
    const third = await loginFrom(ip, 'bob', 'WrongPass123');
    expect(third.statusCode).toBe(401);
    const row = t.app.ctx.security.isIpBlocked(ip);
    expect(row).toMatchObject({ ip, source: 'fail2ban', reason: 'Automatic block: 3 failed sign-ins for "bob"' });
    expect(row).not.toBeNull();
    const expiresAt = Date.parse(row!.expires_at!);
    expect(expiresAt).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 10 * 60_000 + 2000);

    // Even the right password is refused now, and the admin sees the block in the list.
    const refused = await loginFrom(ip, 'bob', USER_PASSWORD);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('IP_BLOCKED');
    expect(refused.json().error).toContain('Automatic block');
    const list = (await req('GET', '/api/security/blocked-ips')).json().ips as Array<{ ip: string; source: string }>;
    expect(list.find((e) => e.ip === ip)?.source).toBe('fail2ban');

    // The security event log records it and can be limited.
    const events = (await req('GET', '/api/security/events')).json().events as Array<Record<string, unknown>>;
    const auto = events.find((e) => e.kind === 'ip_autoblocked');
    expect(auto).toMatchObject({ kind: 'ip_autoblocked', ip, detail: expect.stringContaining('10 minute(s) after 3 failed sign-ins') });
    expect((await req('GET', '/api/security/events?limit=1')).json().events).toHaveLength(1);
    expect((await req('GET', '/api/security/events?limit=0')).json().events.length).toBeLessThanOrEqual(500);

    // Unblocking works and a successful sign-in clears the failed attempts for that user.
    expect((await req('DELETE', `/api/security/blocked-ips/${ip}`)).statusCode).toBe(200);
    expect((await loginFrom(ip, 'bob', USER_PASSWORD)).statusCode).toBe(200);

    // With fail2ban switched off, repeated failures are not auto-blocked (the normal rate limit still applies at 5).
    const off = await req('PUT', '/api/security/fail2ban', { enabled: false });
    expect(off.json()).toMatchObject({ enabled: false, maxRetries: 3, bantimeMin: 10 });
    const ip2 = '203.0.113.61';
    for (let i = 0; i < 3; i++) expect((await loginFrom(ip2, 'bob', 'WrongPass123')).statusCode).toBe(401);
    expect(t.app.ctx.security.isIpBlocked(ip2)).toBeNull();
    const eventsAfter = (await req('GET', '/api/security/events')).json().events as Array<Record<string, unknown>>;
    expect(eventsAfter.filter((e) => e.kind === 'ip_autoblocked')).toHaveLength(1);
    expect((await loginFrom(ip2, 'bob', USER_PASSWORD)).statusCode).toBe(200);

    const ip3 = '203.0.113.62';
    for (let i = 0; i < 5; i++) expect((await loginFrom(ip3, 'bob', 'WrongPass123')).statusCode).toBe(401);
    const limited = await loginFrom(ip3, 'bob', USER_PASSWORD);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('RATE_LIMITED');
    expect(limited.json().details.retryAfterSec).toBeGreaterThan(0);
    expect(t.app.ctx.security.isIpBlocked(ip3)).toBeNull();

    // Reset the in-memory rate-limit table for the remaining tests.
    t.app.ctx.db.prepare('DELETE FROM login_attempts').run();
    expect((await loginFrom(ip3, 'bob', USER_PASSWORD)).statusCode).toBe(200);
  });

  it('gates every panel security, update, audit and role endpoint behind the right permission', async () => {
    // Built-in roles without panel permissions get a precise 403.
    const panelSecurityCalls: Array<{ method: Method; url: string; payload?: unknown }> = [
      { method: 'GET', url: '/api/security/blocked-ips' },
      { method: 'POST', url: '/api/security/blocked-ips', payload: { ip: '198.51.100.1' } },
      { method: 'DELETE', url: '/api/security/blocked-ips/198.51.100.1' },
      { method: 'GET', url: '/api/security/fail2ban' },
      { method: 'PUT', url: '/api/security/fail2ban', payload: { enabled: true } },
      { method: 'GET', url: '/api/security/events' },
      { method: 'GET', url: '/api/security/https' },
      { method: 'POST', url: '/api/security/https/apply', payload: { domain: 'panel.example.com' } },
      { method: 'POST', url: '/api/security/https/remove' },
      { method: 'GET', url: '/api/security/firewall' },
      { method: 'POST', url: '/api/security/firewall/preview', payload: {} },
      { method: 'POST', url: '/api/security/firewall/apply', payload: {} },
      { method: 'GET', url: '/api/security/webhook' },
      { method: 'PUT', url: '/api/security/webhook', payload: { url: null } },
      { method: 'POST', url: '/api/security/webhook/test' },
      { method: 'POST', url: `/api/users/${bobId}/2fa/reset` },
    ];
    for (const [name, tk] of [['viewer', viewerToken], ['moderator', moderatorToken]] as const) {
      for (const c of panelSecurityCalls) {
        const res = await req(c.method, c.url, c.payload, tk);
        expect(res.statusCode, `${name} ${c.method} ${c.url} -> ${res.body}`).toBe(403);
        expect(res.json().code).toBe('PERMISSION_DENIED');
        expect(res.json().details.permission).toBe('panel.security');
      }
      // Panel updates need panel.update.
      for (const c of [
        { method: 'GET' as Method, url: '/api/security/update' },
        { method: 'POST' as Method, url: '/api/security/update/apply', payload: { action: 'update' } },
      ]) {
        const res = await req(c.method, c.url, c.payload, tk);
        expect(res.statusCode, `${name} ${c.method} ${c.url}`).toBe(403);
        expect(res.json().details.permission).toBe('panel.update');
      }
      // Audit log + CSV export need panel.audit.
      for (const url of ['/api/audit', '/api/audit/export.csv']) {
        const res = await req('GET', url, undefined, tk);
        expect(res.statusCode, `${name} ${url}`).toBe(403);
        expect(res.json().details.permission).toBe('panel.audit');
      }
      // Role management needs panel.roles; user management needs panel.users.
      for (const c of [
        { method: 'GET' as Method, url: '/api/roles' },
        { method: 'POST' as Method, url: '/api/roles', payload: { name: 'Nope Role', permissions: ['panel.security'] } },
        { method: 'PATCH' as Method, url: '/api/roles/some-id', payload: { name: 'Renamed' } },
        { method: 'DELETE' as Method, url: '/api/roles/some-id' },
      ]) {
        const res = await req(c.method, c.url, c.payload, tk);
        expect(res.statusCode, `${name} ${c.method} ${c.url}`).toBe(403);
        expect(res.json().details.permission).toBe('panel.roles');
      }
      const usersRes = await req('POST', '/api/users', { username: `nope_${name}`, password: USER_PASSWORD, role: 'user' }, tk);
      expect(usersRes.statusCode).toBe(403);
      expect(usersRes.json().details.permission).toBe('panel.users');
      // The permission catalog is readable by every signed-in user.
      expect((await req('GET', '/api/permissions', undefined, tk)).statusCode).toBe(200);
    }
    // Built-in role permissions reported by /api/auth/me.
    expect((await req('GET', '/api/auth/me', undefined, viewerToken)).json().user.permissions).toEqual(['server.view', 'server.files.read', 'server.addons.view']);
    const modPerms = (await req('GET', '/api/auth/me', undefined, moderatorToken)).json().user.permissions as string[];
    expect(modPerms).toContain('server.players');
    expect(modPerms).not.toContain('server.delete');
    expect(modPerms.some((p) => p.startsWith('panel.'))).toBe(false);
    // Nothing changed because of the rejected calls.
    expect((await req('GET', '/api/security/blocked-ips')).json().ips.some((e: { ip: string }) => e.ip === '198.51.100.1')).toBe(false);
    expect((await req('GET', '/api/security/fail2ban')).json().enabled).toBe(false);

    // A custom role can be granted only panel.security; everything else stays closed.
    const roleRes = await req('POST', '/api/roles', { name: 'Security Watcher', description: 'Only panel security', permissions: ['panel.security', 'panel.security', 'bogus.permission'] });
    expect(roleRes.statusCode, roleRes.body).toBe(201);
    const roleKey = roleRes.json().role.key as string;
    expect(roleKey).toMatch(/^custom:/);
    expect(roleRes.json().role.permissions).toEqual(['panel.security']);
    const watcher = await createUser(t.app, token, 'secwatch', USER_PASSWORD, roleKey);
    const watcherToken = await login(t.app, 'secwatch', USER_PASSWORD);
    expect((await req('GET', '/api/auth/me', undefined, watcherToken)).json().user).toMatchObject({ username: 'secwatch', role: roleKey, permissions: ['panel.security'] });

    for (const url of ['/api/security/blocked-ips', '/api/security/fail2ban', '/api/security/events', '/api/security/https', '/api/security/firewall', '/api/security/webhook']) {
      expect((await req('GET', url, undefined, watcherToken)).statusCode, url).toBe(200);
    }
    const added = await req('POST', '/api/security/blocked-ips', { ip: '198.51.100.77', reason: 'watcher' }, watcherToken);
    expect(added.statusCode, added.body).toBe(201);
    expect((await req('DELETE', '/api/security/blocked-ips/198.51.100.77', undefined, watcherToken)).statusCode).toBe(200);
    for (const [method, url, payload, permission] of [
      ['GET', '/api/security/update', undefined, 'panel.update'],
      ['POST', '/api/security/update/apply', { action: 'rollback' }, 'panel.update'],
      ['GET', '/api/audit', undefined, 'panel.audit'],
      ['GET', '/api/audit/export.csv', undefined, 'panel.audit'],
      ['GET', '/api/roles', undefined, 'panel.roles'],
      ['POST', '/api/users', { username: 'nope_watcher', password: USER_PASSWORD, role: 'user' }, 'panel.users'],
    ] as Array<[Method, string, unknown, string]>) {
      const res = await req(method, url, payload, watcherToken);
      expect(res.statusCode, `${method} ${url} -> ${res.body}`).toBe(403);
      expect(res.json().code).toBe('PERMISSION_DENIED');
      expect(res.json().details.permission).toBe(permission);
    }
    // 2FA reset is allowed by panel.security, but not for yourself.
    const selfReset = await req('POST', `/api/users/${watcher.id}/2fa/reset`, undefined, watcherToken);
    expect(selfReset.statusCode).toBe(400);
    expect(selfReset.json().code).toBe('SELF_RESET');
    const resetBob = await req('POST', `/api/users/${bobId}/2fa/reset`, undefined, watcherToken);
    expect(resetBob.statusCode, resetBob.body).toBe(200);
    expect(resetBob.json()).toEqual({ ok: true });
    const resetAudit = t.app.ctx.audit.list({ action: 'user.2fa_reset', limit: 5 }).entries[0];
    expect(resetAudit).toMatchObject({ username: 'secwatch', action: 'user.2fa_reset' });
    expect(resetAudit!.details).toContain('"bob"');
    // Admin-only endpoints still refuse the custom role even though it can read /api/security.
    expect((await req('GET', '/api/settings', undefined, watcherToken)).statusCode).toBe(403);
    expect(adminId).toBeTruthy();
  });
});

// =====================================================================================================================
// B. HTTPS, firewall, panel updates and panel webhook - disabled environment vs fake system helper
// =====================================================================================================================

describe('panel security: HTTPS, firewall, panel updates and webhook (system operations)', () => {
  let off: TestApp;
  let on: TestApp;
  let offToken: string;
  let onToken: string;
  let execCalls: Array<{ command: string; args: string[] }> = [];
  let execResult = { code: 0, stdout: 'ok\n', stderr: '' };
  const fakeExec: CommandExecutor = async (command, args) => {
    execCalls.push({ command, args: [...args] });
    return { ...execResult };
  };

  const offReq = (method: Method, url: string, payload?: unknown, tk = offToken) => off.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });
  const onReq = (method: Method, url: string, payload?: unknown, tk = onToken) => on.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  beforeAll(async () => {
    off = await createTestApp();
    offToken = (await setupAdmin(off.app)).token;
    on = await createTestApp({
      env: {
        REALMPANEL_UPDATE_URL: 'https://api.github.com/repos/example/realmpanel/releases/latest',
        REALMPANEL_REPO: 'https://github.com/example/realmpanel.git',
        REALMPANEL_BRANCH: 'stable',
      },
      systemExec: fakeExec,
    });
    onToken = (await setupAdmin(on.app)).token;
  });

  afterAll(async () => {
    await off.close();
    await on.close();
  });

  it('saves HTTPS settings and previews without touching the system when system operations are disabled', async () => {
    const status = (await offReq('GET', '/api/security/https')).json();
    expect(status).toMatchObject({ domain: null, enabled: false, proxyKind: 'caddy', email: null, panelPort: 3001, canApply: false });
    expect(status.instructions).toContain("Let's Encrypt");

    // Domain is normalised (scheme, path, trailing dot, upper case removed) and a Caddyfile preview is produced.
    const apply = await offReq('POST', '/api/security/https/apply', { domain: 'https://Panel.Example.com/some/path', email: 'ops@example.com' });
    expect(apply.statusCode, apply.body).toBe(200);
    const result = apply.json();
    expect(result).toMatchObject({ ok: true, domain: 'panel.example.com', proxyKind: 'caddy' });
    expect(result.preview).toContain('panel.example.com {');
    expect(result.preview).toContain('reverse_proxy 127.0.0.1:3001');
    expect(result.preview).toContain('email ops@example.com');
    expect(result.preview).toContain('Strict-Transport-Security');
    expect(result.output).toContain('System changes are disabled');
    // Settings and the preview file are saved, but HTTPS is not marked as active because nothing was applied.
    expect(off.app.ctx.settings.get('panel_domain')).toBe('panel.example.com');
    expect(off.app.ctx.settings.get('panel_proxy_kind')).toBe('caddy');
    expect(off.app.ctx.settings.get('panel_https_email')).toBe('ops@example.com');
    expect(off.app.ctx.settings.get('panel_https_enabled')).toBeNull();
    expect(off.app.ctx.settings.get('panel_public_url')).toBeNull();
    expect(fs.readFileSync(path.join(off.dir, 'proxy', 'realmpanel.Caddyfile'), 'utf8')).toBe(result.preview);

    const after = (await offReq('GET', '/api/security/https')).json();
    expect(after).toMatchObject({ domain: 'panel.example.com', enabled: false, proxyKind: 'caddy', email: 'ops@example.com', canApply: false });

    // nginx variant: HTTP -> HTTPS redirect + certbot certificate paths.
    const nginx = await offReq('POST', '/api/security/https/apply', { domain: 'mc.example.org', proxyKind: 'nginx' });
    expect(nginx.statusCode, nginx.body).toBe(200);
    const nres = nginx.json();
    expect(nres).toMatchObject({ ok: true, domain: 'mc.example.org', proxyKind: 'nginx' });
    expect(nres.preview).toContain('server_name mc.example.org;');
    expect(nres.preview).toContain('return 301 https://$host$request_uri;');
    expect(nres.preview).toContain('listen 443 ssl;');
    expect(nres.preview).toContain('ssl_certificate /etc/letsencrypt/live/mc.example.org/fullchain.pem;');
    expect(nres.preview).toContain('proxy_pass http://127.0.0.1:3001;');
    expect(fs.readFileSync(path.join(off.dir, 'proxy', 'realmpanel.conf'), 'utf8')).toBe(nres.preview);
    expect((await offReq('GET', '/api/security/https')).json()).toMatchObject({ domain: 'mc.example.org', proxyKind: 'nginx', email: null, enabled: false });

    // Input validation.
    for (const [payload, code] of [
      [{ domain: 'localhost' }, 'INVALID_DOMAIN'],
      [{ domain: 'not a domain.com' }, 'INVALID_DOMAIN'],
      [{ domain: '-bad.example.com' }, 'INVALID_DOMAIN'],
      [{ domain: 'https://' }, 'INVALID_DOMAIN'],
      [{ domain: 42 }, 'VALIDATION_ERROR'],
      [{ domain: 'panel.example.com', email: 'not-an-email' }, 'INVALID_EMAIL'],
      [{ domain: 'panel.example.com', proxyKind: 'apache' }, 'VALIDATION_ERROR'],
    ] as Array<[Record<string, unknown>, string]>) {
      const res = await offReq('POST', '/api/security/https/apply', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().code, JSON.stringify(payload)).toBe(code);
    }
    // Still the last valid settings.
    expect(off.app.ctx.settings.get('panel_domain')).toBe('mc.example.org');

    // Removing HTTPS is a safe no-op when nothing was applied and leaves no active HTTPS settings.
    expect((await offReq('POST', '/api/security/https/remove')).json()).toEqual({ ok: true });
    expect(off.app.ctx.settings.get('panel_https_enabled')).toBeNull();
    expect(off.app.ctx.settings.get('panel_public_url')).toBeNull();
    // Audit entries exist and never contain secrets.
    const actions = off.app.ctx.audit.list({ limit: 100 }).entries.map((e) => e.action);
    expect(actions).toContain('security.https_apply');
    expect(actions).toContain('security.https_remove');
  });

  it('previews and saves firewall rules for ufw, iptables and nftables', async () => {
    const iptables = (await offReq('POST', '/api/security/firewall/preview', { backend: 'iptables', sshPort: 2222, panelPort: 3080, https: false })).json();
    expect(iptables.spec).toEqual({
      backend: 'iptables',
      sshPort: 2222,
      panelPort: 3080,
      https: false,
      gamePorts: [],
      extraPorts: [{ port: 24454, protocol: 'udp', note: 'Simple Voice Chat (when installed)' }],
    });
    expect(iptables.canApply).toBe(false);
    expect(iptables.ufw).toBeNull();
    expect(iptables.nftables).toBeNull();
    expect(iptables.rules).toEqual([
      { protocol: 'tcp', port: 2222, action: 'allow', note: 'SSH (do not lock yourself out)' },
      { protocol: 'tcp', port: 3080, action: 'allow', note: 'RealmPanel web panel' },
      { protocol: 'udp', port: 24454, action: 'allow', note: 'Simple Voice Chat (when installed)' },
    ]);
    expect(iptables.iptables[0]).toEqual(['iptables', '-F', 'INPUT']);
    expect(iptables.iptables).toContainEqual(['iptables', '-A', 'INPUT', '-i', 'lo', '-j', 'ACCEPT']);
    expect(iptables.iptables).toContainEqual(['iptables', '-A', 'INPUT', '-p', 'tcp', '--dport', '2222', '-j', 'ACCEPT']);
    expect(iptables.iptables).toContainEqual(['iptables', '-A', 'INPUT', '-p', 'tcp', '--dport', '3080', '-j', 'ACCEPT']);
    expect(iptables.iptables).not.toContainEqual(['iptables', '-A', 'INPUT', '-p', 'tcp', '--dport', '80', '-j', 'ACCEPT']);
    expect(iptables.iptables[iptables.iptables.length - 1]).toEqual(['iptables', '-P', 'INPUT', 'DROP']);

    // With HTTPS enabled the panel port itself is closed and 80/443 are opened instead.
    const httpsRules = (await offReq('POST', '/api/security/firewall/preview', { backend: 'ufw', sshPort: 22, panelPort: 3080, https: true })).json();
    expect(httpsRules.rules.map((r: { port: number; protocol: string }) => `${r.port}/${r.protocol}`)).toEqual(['22/tcp', '80/tcp', '443/tcp', '24454/udp']);
    expect(httpsRules.iptables).toBeNull();
    expect(httpsRules.nftables).toBeNull();
    expect(httpsRules.ufw).toEqual([
      ['ufw', 'allow', '22/tcp', 'comment', 'SSH (do not lock yourself out)'],
      ['ufw', 'allow', '80/tcp', 'comment', "HTTP (Let's Encrypt certificate check + redirect)"],
      ['ufw', 'allow', '443/tcp', 'comment', 'HTTPS (panel through reverse proxy)'],
      ['ufw', 'allow', '24454/udp', 'comment', 'Simple Voice Chat (when installed)'],
      ['ufw', '--force', 'enable'],
    ]);

    const nft = (await offReq('POST', '/api/security/firewall/preview', { backend: 'nftables' })).json();
    expect(nft.ufw).toBeNull();
    expect(nft.iptables).toBeNull();
    expect(nft.spec).toMatchObject({ backend: 'nftables', sshPort: 22, panelPort: 3001, https: false });
    expect(nft.nftables).toContain('table inet realmpanel {');
    expect(nft.nftables).toContain('policy drop;');
    expect(nft.nftables).toContain('tcp dport 22 accept');
    expect(nft.nftables).toContain('tcp dport 3001 accept comment "RealmPanel web panel"');
    expect(nft.nftables).toContain('udp dport 24454 accept comment "Simple Voice Chat (when installed)"');

    // Default preview uses saved settings (no HTTPS, default port 3001, backend ufw).
    const def = (await offReq('GET', '/api/security/firewall')).json();
    expect(def.spec).toMatchObject({ backend: 'ufw', sshPort: 22, panelPort: 3001, https: false });
    expect(def.ufw).toContainEqual(['ufw', 'allow', '3001/tcp', 'comment', 'RealmPanel web panel']);
    expect(def.enabled).toBe(false);

    for (const payload of [{ backend: 'firewalld' }, { sshPort: 0 }, { sshPort: 70000 }, { sshPort: 'abc' }, { panelPort: -1 }, { https: 'sometimes' }]) {
      expect((await offReq('POST', '/api/security/firewall/preview', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }

    // Applying in this environment only writes the rules/spec files and records the chosen settings.
    execCalls = [];
    const apply = await offReq('POST', '/api/security/firewall/apply', { backend: 'ufw', sshPort: 2200, panelPort: 3001, https: false });
    expect(apply.statusCode, apply.body).toBe(200);
    expect(apply.json()).toMatchObject({ ok: true, applied: false });
    expect(apply.json().spec).toMatchObject({ backend: 'ufw', sshPort: 2200, panelPort: 3001, https: false });
    expect(apply.json().output).toContain('system changes are disabled');
    expect(execCalls).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.json'), 'utf8'))).toEqual(apply.json().spec);
    expect(fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.ufw'), 'utf8')).toContain("ufw allow 2200/tcp comment 'SSH (do not lock yourself out)'");
    expect(fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.iptables'), 'utf8').split('\n')[0]).toBe('iptables -F INPUT');
    expect(fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.nft'), 'utf8')).toContain('tcp dport 2200 accept');
    expect(off.app.ctx.settings.get('firewall_backend')).toBe('ufw');
    expect(off.app.ctx.settings.get('firewall_ssh_port')).toBe('2200');
    expect(off.app.ctx.settings.get('firewall_managed')).toBeNull();
    const saved = (await offReq('GET', '/api/security/firewall')).json();
    expect(saved).toMatchObject({ enabled: false, canApply: false });
    expect(saved.spec).toMatchObject({ backend: 'ufw', sshPort: 2200, panelPort: 3001 });
    expect(off.app.ctx.audit.list({ limit: 50 }).entries.some((e) => e.action === 'security.firewall_apply')).toBe(true);
  });

  it('adds 80/tcp and 443/tcp rules while the HTTP/HTTPS toggle is on and removes them when it is off', async () => {
    const ports = (rules: Array<{ port: number; protocol: string }>) => rules.map((r) => `${r.port}/${r.protocol}`);
    const preview = async (https: boolean) =>
      (await offReq('POST', '/api/security/firewall/preview', { backend: 'ufw', sshPort: 22, panelPort: 3001, https })).json();

    const offRules = await preview(false);
    expect(ports(offRules.rules)).toEqual(['22/tcp', '3001/tcp', '24454/udp']);
    expect(offRules.ufw.map((cmd: string[]) => cmd[2])).not.toContain('80/tcp');
    expect(offRules.ufw.map((cmd: string[]) => cmd[2])).not.toContain('443/tcp');

    const onRules = await preview(true);
    expect(ports(onRules.rules)).toEqual(['22/tcp', '80/tcp', '443/tcp', '24454/udp']);
    expect(onRules.ufw).toContainEqual(['ufw', 'allow', '80/tcp', 'comment', "HTTP (Let's Encrypt certificate check + redirect)"]);
    expect(onRules.ufw).toContainEqual(['ufw', 'allow', '443/tcp', 'comment', 'HTTPS (panel through reverse proxy)']);

    // Applying with the toggle on writes the ufw commands and remembers the choice for the next preview.
    const appliedOn = await offReq('POST', '/api/security/firewall/apply', { backend: 'ufw', sshPort: 22, panelPort: 3001, https: true });
    expect(appliedOn.statusCode, appliedOn.body).toBe(200);
    expect(appliedOn.json().spec.https).toBe(true);
    const ufwOn = fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.ufw'), 'utf8');
    expect(ufwOn).toContain('ufw allow 80/tcp');
    expect(ufwOn).toContain('ufw allow 443/tcp');
    const savedOn = (await offReq('GET', '/api/security/firewall')).json();
    expect(savedOn.spec.https).toBe(true);
    expect(ports(savedOn.rules)).toEqual(expect.arrayContaining(['80/tcp', '443/tcp']));

    // Turning the toggle off again removes both rules from the preview, saved spec and ufw file.
    const appliedOff = await offReq('POST', '/api/security/firewall/apply', { backend: 'ufw', sshPort: 22, panelPort: 3001, https: false });
    expect(appliedOff.statusCode, appliedOff.body).toBe(200);
    expect(appliedOff.json().spec.https).toBe(false);
    const ufwOff = fs.readFileSync(path.join(off.dir, 'proxy', 'firewall.ufw'), 'utf8');
    expect(ufwOff).not.toContain('ufw allow 80/tcp');
    expect(ufwOff).not.toContain('ufw allow 443/tcp');
    const savedOff = (await offReq('GET', '/api/security/firewall')).json();
    expect(savedOff.spec.https).toBe(false);
    expect(ports(savedOff.rules)).not.toContain('80/tcp');
    expect(ports(savedOff.rules)).not.toContain('443/tcp');
  });

  it('uses the official GitHub repository and compares versions correctly by default', async () => {
    off.upstream.state.githubRelease = {
      tag_name: 'v1.2.0',
      name: 'RealmPanel 1.2.0',
      body: 'Release notes',
      html_url: 'https://github.com/Danuka-R/RealmPanel/releases/tag/v1.2.0',
      published_at: '2026-12-20T12:00:00Z',
    };
    const check = await offReq('GET', '/api/security/update');
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      updateAvailable: true,
      repoConfigured: true,
      canApply: false,
      changelog: 'Release notes',
      htmlUrl: 'https://github.com/Danuka-R/RealmPanel/releases/tag/v1.2.0',
      publishedAt: '2026-12-20T12:00:00Z',
    });
    expect(check.json().error).toBeUndefined();
    expect(off.upstream.calls).toContain('https://api.github.com/repos/Danuka-R/RealmPanel/releases/latest');
    // Numeric comparison: newer patch/minor/major versions are updates, equal and older tags are not.
    for (const [tag, available] of [
      ['1.0.1', true],
      ['v1.10.0', true],
      ['v1.0.0', false],
      ['v0.9.9', false],
      ['v1.0.0-rc1', false],
    ] as Array<[string, boolean]>) {
      off.upstream.state.githubRelease.tag_name = tag;
      const res = (await offReq('GET', '/api/security/update')).json();
      expect(res.latestVersion, tag).toBe(tag.replace(/^v/i, ''));
      expect(res.updateAvailable, tag).toBe(available);
    }
    // A release name can carry the version too.
    off.upstream.state.githubRelease = {
      tag_name: '',
      name: 'RealmPanel 1.4.0',
      body: '',
      html_url: '',
      published_at: '',
    };
    expect((await offReq('GET', '/api/security/update')).json()).toMatchObject({ latestVersion: '1.4.0', updateAvailable: true });
    // Repositories with tags only fall back to the GitHub tags endpoint.
    off.upstream.state.githubRelease = null;
    off.upstream.state.githubTags = [{ name: 'v1.9.9' }, { name: 'v1.10.0' }, { name: 'v1.2.0' }];
    const tags = await offReq('GET', '/api/security/update');
    expect(tags.json()).toMatchObject({
      latestVersion: '1.10.0',
      updateAvailable: true,
      htmlUrl: 'https://github.com/Danuka-R/RealmPanel/releases/tag/v1.10.0',
    });
    expect(off.upstream.calls).toContain('https://api.github.com/repos/Danuka-R/RealmPanel/tags?per_page=100');
    off.upstream.state.githubTags = null;
  });

  it('reports panel update apply and rollback as unavailable in the disabled environment', async () => {
    // The default repository is configured even without REALMPANEL_REPO, but nothing is executed here.
    const update = await offReq('POST', '/api/security/update/apply', { action: 'update' });
    expect(update.statusCode, update.body).toBe(200);
    expect(update.json()).toMatchObject({ ok: true, started: false });
    expect(update.json().message).toContain('Nothing was changed here');
    const rollback = await offReq('POST', '/api/security/update/apply', { action: 'rollback' });
    expect(rollback.statusCode).toBe(200);
    expect(rollback.json()).toMatchObject({ ok: true, started: false });
    expect((await offReq('POST', '/api/security/update/apply', { action: 'restore' })).statusCode).toBe(400);
  });

  it('applies HTTPS, firewall and panel updates through the root helper script when system operations are enabled', async () => {
    execCalls = [];
    execResult = { code: 0, stdout: 'Caddy configured and reloaded\n', stderr: '' };

    // ---- HTTPS apply (Caddy)
    const apply = await onReq('POST', '/api/security/https/apply', { domain: 'Play.Example.com', email: 'ops@example.com' });
    expect(apply.statusCode, apply.body).toBe(200);
    expect(apply.json()).toMatchObject({
      ok: true,
      domain: 'play.example.com',
      proxyKind: 'caddy',
      output: 'Caddy configured and reloaded',
    });
    expect(apply.json().preview).toContain('reverse_proxy 127.0.0.1:3001');
    expect(execCalls).toEqual([
      { command: 'sudo', args: ['-n', NET_HELPER_PATH, 'https-apply', 'caddy', 'play.example.com', '3001', 'ops@example.com'] },
    ]);
    expect(NET_HELPER_PATH).toBe('/opt/realmpanel/scripts/realmpanel-net.sh');
    expect(on.app.ctx.settings.get('panel_https_enabled')).toBe('1');
    expect(on.app.ctx.settings.get('panel_public_url')).toBe('https://play.example.com');
    expect(on.app.ctx.settings.get('panel_domain')).toBe('play.example.com');
    expect(fs.existsSync(path.join(on.dir, 'proxy', 'realmpanel.Caddyfile'))).toBe(true);
    expect((await onReq('GET', '/api/security/https')).json()).toMatchObject({
      domain: 'play.example.com',
      enabled: true,
      proxyKind: 'caddy',
      email: 'ops@example.com',
      panelPort: 3001,
      canApply: true,
    });

    // ---- A failing helper produces a 409 and keeps HTTPS disabled.
    execCalls = [];
    execResult = { code: 1, stdout: '', stderr: 'caddy: command not found' };
    const failed = await onReq('POST', '/api/security/https/apply', { domain: 'play.example.com' });
    expect(failed.statusCode).toBe(409);
    expect(failed.json().code).toBe('HTTPS_HELPER_FAILED');
    expect(failed.json().error).toContain('exit 1');
    expect(failed.json().error).toContain('caddy: command not found');
    expect(on.app.ctx.settings.get('panel_https_enabled')).toBe('1'); // untouched from the earlier success
    // Removing also reports a helper failure.
    const failedRemove = await onReq('POST', '/api/security/https/remove');
    expect(failedRemove.statusCode).toBe(409);
    expect(failedRemove.json().code).toBe('HTTPS_HELPER_FAILED');
    expect(execCalls[execCalls.length - 1]).toEqual({ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'https-remove', 'caddy', 'play.example.com'] });

    // ---- Successful remove clears the active HTTPS settings.
    execCalls = [];
    execResult = { code: 0, stdout: 'removed\n', stderr: '' };
    expect((await onReq('POST', '/api/security/https/remove')).json()).toEqual({ ok: true });
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'https-remove', 'caddy', 'play.example.com'] }]);
    expect(on.app.ctx.settings.get('panel_https_enabled')).toBeNull();
    expect(on.app.ctx.settings.get('panel_public_url')).toBeNull();
    expect((await onReq('GET', '/api/security/https')).json()).toMatchObject({ domain: 'play.example.com', enabled: false });

    // ---- nginx without an email passes an empty email argument; a custom panel port is honoured.
    execCalls = [];
    on.app.ctx.settings.set('panel_port', '8080');
    const nginx = await onReq('POST', '/api/security/https/apply', { domain: 'mc.example.org', proxyKind: 'nginx' });
    expect(nginx.statusCode, nginx.body).toBe(200);
    expect(nginx.json().preview).toContain('proxy_pass http://127.0.0.1:8080;');
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'https-apply', 'nginx', 'mc.example.org', '8080', ''] }]);
    expect(on.app.ctx.settings.get('panel_public_url')).toBe('https://mc.example.org');
    expect(on.app.ctx.settings.get('panel_https_enabled')).toBe('1');
    // An out-of-range stored port falls back to the configured default (3001).
    on.app.ctx.settings.set('panel_port', '70000');
    expect((await onReq('GET', '/api/security/https')).json().panelPort).toBe(3001);
    on.app.ctx.settings.delete('panel_port');
    expect((await onReq('GET', '/api/security/https')).json()).toMatchObject({ domain: 'mc.example.org', enabled: true, proxyKind: 'nginx', panelPort: 3001 });

    // ---- Firewall: a helper failure is reported and does not mark the firewall as managed.
    execCalls = [];
    execResult = { code: 2, stdout: '', stderr: 'nft: permission denied' };
    const fwFail = await onReq('POST', '/api/security/firewall/apply', { backend: 'nftables', sshPort: 2222, panelPort: 3080, https: true });
    expect(fwFail.statusCode).toBe(409);
    expect(fwFail.json().code).toBe('FIREWALL_HELPER_FAILED');
    expect(fwFail.json().error).toContain('exit 2');
    // The service builds this path with forward slashes (Linux paths).
    const specPath = `${on.dir}/proxy/firewall.json`;
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'firewall-apply', specPath] }]);
    expect(on.app.ctx.settings.get('firewall_managed')).toBeNull();

    execCalls = [];
    execResult = { code: 0, stdout: 'Firewall applied\n', stderr: '' };
    const fw = await onReq('POST', '/api/security/firewall/apply', { backend: 'nftables', sshPort: 2222, panelPort: 3080, https: true });
    expect(fw.statusCode, fw.body).toBe(200);
    expect(fw.json()).toMatchObject({ ok: true, applied: true, output: 'Firewall applied' });
    expect(fw.json().spec).toMatchObject({ backend: 'nftables', sshPort: 2222, panelPort: 3080, https: true });
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'firewall-apply', specPath] }]);
    expect(JSON.parse(fs.readFileSync(specPath, 'utf8'))).toEqual(fw.json().spec);
    expect(on.app.ctx.settings.get('firewall_managed')).toBe('1');
    expect(on.app.ctx.settings.get('firewall_backend')).toBe('nftables');
    expect(on.app.ctx.settings.get('firewall_ssh_port')).toBe('2222');
    const saved = (await onReq('GET', '/api/security/firewall')).json();
    expect(saved).toMatchObject({ enabled: true, canApply: true });
    // The saved settings are the backend, SSH port and (from HTTPS) the 80/443 rules; the panel port always follows the panel's own port setting.
    expect(saved.spec).toMatchObject({ backend: 'nftables', sshPort: 2222, panelPort: 3001, https: true });
    expect(fs.readFileSync(path.join(on.dir, 'proxy', 'firewall.nft'), 'utf8')).toContain('tcp dport 2222 accept');
    expect(fs.readFileSync(path.join(on.dir, 'proxy', 'firewall.ufw'), 'utf8')).toContain('ufw allow 2222/tcp');
    expect(fs.readFileSync(path.join(on.dir, 'proxy', 'firewall.ufw'), 'utf8')).toContain('ufw allow 80/tcp');
    expect(fs.readFileSync(path.join(on.dir, 'proxy', 'firewall.iptables'), 'utf8')).toContain('--dport 443');

    // ---- Panel update check against the mocked GitHub release endpoint.
    on.upstream.state.githubRelease = {
      tag_name: 'v1.2.0',
      name: 'RealmPanel 1.2.0',
      body: 'New stuff\n- Faster backups',
      html_url: 'https://github.com/example/realmpanel/releases/tag/v1.2.0',
      published_at: '2026-01-01T00:00:00Z',
    };
    const check = await onReq('GET', '/api/security/update');
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      updateAvailable: true,
      changelog: 'New stuff\n- Faster backups',
      htmlUrl: 'https://github.com/example/realmpanel/releases/tag/v1.2.0',
      publishedAt: '2026-01-01T00:00:00Z',
      repoConfigured: true,
      canApply: true,
    });
    expect(typeof check.json().lastCheck).toBe('string');
    expect(check.json().error).toBeUndefined();
    expect(on.app.ctx.settings.get('panel_update_latest')).toBe('1.2.0');
    expect(on.upstream.calls).toContain('https://api.github.com/repos/example/realmpanel/releases/latest');
    expect(on.config.updateUrl).toBe('https://api.github.com/repos/example/realmpanel/releases/latest');
    expect(on.config.repoUrl).toBe('https://github.com/example/realmpanel.git');

    // Current version (or older) is not an update; a tag without "v" is normalised.
    on.upstream.state.githubRelease.tag_name = '1.0.1';
    const minor = (await onReq('GET', '/api/security/update')).json();
    expect(minor).toMatchObject({ latestVersion: '1.0.1', updateAvailable: true });
    on.upstream.state.githubRelease.tag_name = 'v1.0.0';
    expect((await onReq('GET', '/api/security/update')).json()).toMatchObject({ latestVersion: '1.0.0', updateAvailable: false });
    on.upstream.state.githubRelease.tag_name = 'v0.9.5';
    expect((await onReq('GET', '/api/security/update')).json()).toMatchObject({ latestVersion: '0.9.5', updateAvailable: false });
    // Broken response: missing tag, and HTTP errors.
    on.upstream.state.githubRelease = { tag_name: '', name: '', body: '', html_url: '', published_at: '' };
    expect((await onReq('GET', '/api/security/update')).json()).toMatchObject({ latestVersion: null, updateAvailable: false, error: 'The update server did not return a version number.' });
    on.upstream.state.githubRelease = null;
    expect((await onReq('GET', '/api/security/update')).json()).toMatchObject({ latestVersion: null, updateAvailable: false, error: 'Update server returned HTTP 404' });

    // ---- Applying an update / rollback calls the helper with the configured repository and branch.
    execCalls = [];
    execResult = { code: 0, stdout: 'Fast-forwarded to origin/stable\n', stderr: '' };
    const update = await onReq('POST', '/api/security/update/apply', { action: 'update' });
    expect(update.statusCode, update.body).toBe(200);
    expect(update.json()).toEqual({ ok: true, started: true, output: 'Fast-forwarded to origin/stable', message: 'Update started. The panel restarts automatically.' });
    expect(execCalls).toEqual([
      { command: 'sudo', args: ['-n', NET_HELPER_PATH, 'panel-update', 'https://github.com/example/realmpanel.git', 'stable'] },
    ]);
    const rollback = await onReq('POST', '/api/security/update/apply', { action: 'rollback' });
    expect(rollback.statusCode, rollback.body).toBe(200);
    expect(rollback.json()).toEqual({ ok: true, started: true, output: 'Fast-forwarded to origin/stable', message: 'Rollback started. The panel restarts automatically.' });
    expect(execCalls[1]).toEqual({ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'panel-rollback'] });

    // Saved repository/branch settings override the environment defaults.
    execCalls = [];
    on.app.ctx.settings.set('panel_update_repo', 'https://github.com/other/realm.git');
    on.app.ctx.settings.set('panel_update_branch', 'dev');
    expect((await onReq('POST', '/api/security/update/apply', { action: 'update' })).statusCode).toBe(200);
    expect(execCalls[0]).toEqual({ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'panel-update', 'https://github.com/other/realm.git', 'dev'] });
    on.app.ctx.settings.delete('panel_update_repo');
    on.app.ctx.settings.delete('panel_update_branch');

    // A failing helper is a 409 and an invalid action never calls the helper.
    execCalls = [];
    execResult = { code: 1, stdout: '', stderr: 'fatal: not a git repository' };
    const failedUpdate = await onReq('POST', '/api/security/update/apply', { action: 'update' });
    expect(failedUpdate.statusCode).toBe(409);
    expect(failedUpdate.json().code).toBe('PANEL_UPDATE_FAILED');
    expect(failedUpdate.json().error).toContain('exit 1');
    execCalls = [];
    expect((await onReq('POST', '/api/security/update/apply', { action: 'reinstall' })).statusCode).toBe(400);
    expect(execCalls).toEqual([]);

    const auditActions = on.app.ctx.audit.list({ limit: 100 }).entries.map((e) => e.action);
    for (const expected of ['security.https_apply', 'security.https_remove', 'security.firewall_apply', 'security.panel_update', 'security.panel_rollback']) {
      expect(auditActions, expected).toContain(expected);
    }
  });

  it('stores the panel Discord webhook encrypted, tests it and sends alerts for security events', async () => {
    expect((await onReq('GET', '/api/security/webhook')).json()).toEqual({ configured: false });
    const noWebhook = await onReq('POST', '/api/security/webhook/test');
    expect(noWebhook.statusCode).toBe(400);
    expect(noWebhook.json().code).toBe('NO_WEBHOOK');

    // Only real Discord webhook URLs are accepted.
    for (const bad of [
      'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789',
      'https://evil.example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789',
      'https://discord.com/api/webhooks/12345/short',
      'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789/extra',
      'https://discord.com/channels/123456789012345678/123456789012345678',
      'not a url',
    ]) {
      const res = await onReq('PUT', '/api/security/webhook', { url: bad });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().code, bad).toBe('INVALID_WEBHOOK');
    }
    expect(on.app.ctx.settings.get('panel_discord_webhook')).toBeNull();

    const save = await onReq('PUT', '/api/security/webhook', { url: `  ${WEBHOOK_URL}  ` });
    expect(save.statusCode, save.body).toBe(200);
    expect(save.json()).toEqual({ ok: true, configured: true });
    // Encrypted at rest and never returned by the API.
    const stored = on.app.ctx.settings.get('panel_discord_webhook')!;
    expect(stored.startsWith('enc:v1:')).toBe(true);
    expect(stored).not.toContain(WEBHOOK_TOKEN_PART);
    expect(stored).not.toContain('discord.com');
    expect(on.app.ctx.alerts.panelWebhook()).toBe(WEBHOOK_URL);
    const status = await onReq('GET', '/api/security/webhook');
    expect(status.json()).toEqual({ configured: true });
    expect(status.body).not.toContain(WEBHOOK_TOKEN_PART);
    expect(status.body).not.toContain('discord.com');
    expect(JSON.stringify(on.app.ctx.audit.list({ limit: 100 }))).not.toContain(WEBHOOK_TOKEN_PART);
    expect((on.app.ctx.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE details LIKE '%discord.com/api/webhooks%' OR details LIKE ?").get(`%${WEBHOOK_TOKEN_PART}%`) as { c: number }).c).toBe(0);
    expect(on.upstream.state.discordCalls).toEqual([]);

    // Test message.
    const callsBefore = on.upstream.state.discordCalls.length;
    const test = await onReq('POST', '/api/security/webhook/test');
    expect(test.statusCode).toBe(200);
    expect(test.json()).toEqual({ ok: true, status: 204 });
    expect(on.upstream.state.discordCalls.length).toBe(callsBefore + 1);
    const sent = on.upstream.state.discordCalls[callsBefore]!;
    expect(sent.url).toBe(WEBHOOK_URL);
    expect(sent.body.username).toBe('RealmPanel');
    expect(sent.body.allowed_mentions).toEqual({ parse: [] });
    const embed = (sent.body.embeds as Array<Record<string, unknown>>)[0]!;
    expect(embed).toMatchObject({ title: 'RealmPanel test alert', description: 'Panel security alerts will appear in this channel.', color: 0x14b8a6 });
    expect(test.body).not.toContain(WEBHOOK_TOKEN_PART);

    // A failing webhook reports the failure without throwing.
    on.upstream.state.discordFail = true;
    const failed = await onReq('POST', '/api/security/webhook/test');
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toEqual({ ok: false, status: 500 });
    on.upstream.state.discordFail = false;

    // Security events trigger a panel alert (throttled per kind) with the IP field.
    const alertBefore = on.upstream.state.discordCalls.length;
    on.app.ctx.security.recordSecurityEvent('ip_autoblocked', 'Blocked 203.0.113.9 for 15 minute(s) after 10 failed sign-ins', '203.0.113.9');
    const alertCall = await waitFor(() => on.upstream.state.discordCalls.slice(alertBefore).find((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Security alert: ip autoblocked'), 3000);
    const alertEmbed = (alertCall.body.embeds as Array<{ title: string; description: string; color: number; fields: Array<{ name: string; value: string; inline?: boolean }> }>)[0]!;
    expect(alertCall.url).toBe(WEBHOOK_URL);
    expect(alertEmbed).toMatchObject({
      title: 'Security alert: ip autoblocked',
      description: 'Blocked 203.0.113.9 for 15 minute(s) after 10 failed sign-ins',
      color: 0xef4444,
      fields: [{ name: 'IP', value: '203.0.113.9', inline: true }],
    });
    const countAfterFirst = on.upstream.state.discordCalls.length;
    on.app.ctx.security.recordSecurityEvent('ip_autoblocked', 'Second event of the same kind within a minute', '203.0.113.10');
    // Different kind alerts immediately; the same kind is throttled.
    on.app.ctx.security.recordSecurityEvent('other_event', 'Different kind', '203.0.113.11');
    await waitFor(() => on.upstream.state.discordCalls.slice(countAfterFirst).some((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Security alert: other event'), 3000);
    await new Promise((r) => setTimeout(r, 100));
    expect(on.upstream.state.discordCalls.slice(countAfterFirst).filter((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Security alert: ip autoblocked')).toHaveLength(0);
    // Events recorded without the alert flag never reach Discord.
    const quietBefore = on.upstream.state.discordCalls.length;
    on.app.ctx.security.recordSecurityEvent('quiet_event', 'No alert for this one', '203.0.113.12', null, false);
    await new Promise((r) => setTimeout(r, 100));
    expect(on.upstream.state.discordCalls.length).toBe(quietBefore);
    const events = (await onReq('GET', '/api/security/events')).json().events as Array<{ kind: string }>;
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['ip_autoblocked', 'other_event', 'quiet_event']));

    // Removing the webhook with an empty value or null clears it.
    const cleared = await onReq('PUT', '/api/security/webhook', { url: '' });
    expect(cleared.json()).toEqual({ ok: true, configured: false });
    expect((await onReq('GET', '/api/security/webhook')).json()).toEqual({ configured: false });
    expect(on.app.ctx.settings.get('panel_discord_webhook')).toBeNull();
    expect((await onReq('POST', '/api/security/webhook/test')).json().code).toBe('NO_WEBHOOK');
    expect((await onReq('PUT', '/api/security/webhook', { url: null })).json()).toEqual({ ok: true, configured: false });
    const hookAudit = on.app.ctx.audit.list({ action: 'security.webhook', limit: 20 }).entries;
    expect(hookAudit.length).toBeGreaterThanOrEqual(3);
    expect(hookAudit.every((e) => !String(e.details).includes('discord.com'))).toBe(true);
  });
});

// =====================================================================================================================
// C. Two-factor authentication and session management
// =====================================================================================================================

/** Recovery codes returned once by the first 2FA enable call (shared between the tests in the block below). */
let lastRecoveryCodes: string[] = [];

/** A six digit code that is definitely not valid for the current time (checked against the +-2 step window). */
function wrongTotp(secret: string): string {
  const step = totpStep(Date.now());
  const valid = new Set<string>();
  for (let d = -2; d <= 2; d++) valid.add(hotp(secret, Math.max(0, step + d)));
  for (let i = 0; i < 50; i++) {
    const code = String(i).padStart(6, '0');
    if (!valid.has(code)) return code;
  }
  return '999999';
}

describe('two-factor authentication and session management', () => {
  let t: TestApp;
  let adminToken: string;
  let adminId: string;
  let twofaUserId: string;
  let twofaToken: string;

  const req = (method: Method, url: string, payload?: unknown, tk = adminToken) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  const rawLogin = (username: string, password: string, code?: string, headers: Record<string, string> = {}, remoteAddress?: string) =>
    t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers,
      remoteAddress,
      payload: (code === undefined ? { username, password } : { username, password, code }) as never,
    });

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await setupAdmin(t.app);
    adminToken = admin.token;
    adminId = admin.user.id;
    const twofa = await createUser(t.app, adminToken, 'twofa', USER_PASSWORD, 'user');
    twofaUserId = twofa.id;
    twofaToken = await login(t.app, 'twofa', USER_PASSWORD);
  });

  afterAll(async () => {
    await t.close();
  });

  it('enrols a user in TOTP two-factor authentication with QR code, recovery codes and encrypted storage', async () => {
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json()).toEqual({ enabled: false, pending: false, recoveryCodesLeft: 0 });
    expect((await req('GET', '/api/auth/me', undefined, twofaToken)).json().twoFactor).toEqual({ enabled: false, pending: false, recoveryCodesLeft: 0 });

    // Confirming before starting fails cleanly.
    const early = await req('POST', '/api/auth/2fa/enable', { code: '123456' }, twofaToken);
    expect(early.statusCode).toBe(400);
    expect(early.json().code).toBe('TOTP_NOT_STARTED');

    const setup = await req('POST', '/api/auth/2fa/setup', undefined, twofaToken);
    expect(setup.statusCode, setup.body).toBe(200);
    const { secret, otpauthUrl, qrDataUrl } = setup.json() as { secret: string; otpauthUrl: string; qrDataUrl: string };
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(otpauthUrl).toContain('otpauth://totp/RealmPanel:twofa?');
    expect(otpauthUrl).toContain(`secret=${secret}`);
    expect(otpauthUrl).toContain('issuer=RealmPanel');
    expect(qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(Buffer.from(qrDataUrl.split(',')[1]!, 'base64').subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // The pending secret is stored encrypted, never in plain text.
    const pendingRow = t.app.ctx.db.prepare('SELECT totp_enabled, totp_pending_secret, totp_secret FROM users WHERE id = ?').get(twofaUserId) as { totp_enabled: number; totp_pending_secret: string; totp_secret: string | null };
    expect(pendingRow.totp_enabled).toBe(0);
    expect(pendingRow.totp_secret).toBeNull();
    expect(pendingRow.totp_pending_secret.startsWith('enc:v1:')).toBe(true);
    expect(pendingRow.totp_pending_secret).not.toContain(secret);
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json()).toEqual({ enabled: false, pending: true, recoveryCodesLeft: 0 });

    // A wrong code does not enable 2FA.
    const badCode = wrongTotp(secret);
    const wrong = await req('POST', '/api/auth/2fa/enable', { code: badCode }, twofaToken);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe('INVALID_TOTP');
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json().enabled).toBe(false);
    for (const code of ['', '12345', 'abcdef', '1234567']) {
      expect((await req('POST', '/api/auth/2fa/enable', { code }, twofaToken)).statusCode, code).toBe(400);
    }

    // The current code enables it and returns ten single-use recovery codes once.
    const step = totpStep(Date.now());
    const enable = await req('POST', '/api/auth/2fa/enable', { code: hotp(secret, step) }, twofaToken);
    expect(enable.statusCode, enable.body).toBe(200);
    const enabled = enable.json() as { enabled: boolean; recoveryCodes: string[] };
    lastRecoveryCodes = enabled.recoveryCodes;
    expect(enabled.enabled).toBe(true);
    expect(enabled.recoveryCodes).toHaveLength(10);
    expect(new Set(enabled.recoveryCodes).size).toBe(10);
    for (const c of enabled.recoveryCodes) expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    // Recovery codes are stored hashed only, the TOTP secret is encrypted, and /me reports the status.
    const row = t.app.ctx.db.prepare('SELECT totp_enabled, totp_secret, totp_pending_secret, totp_recovery, totp_last_used_step FROM users WHERE id = ?').get(twofaUserId) as {
      totp_enabled: number;
      totp_secret: string;
      totp_pending_secret: string | null;
      totp_recovery: string;
      totp_last_used_step: number | null;
    };
    expect(row.totp_enabled).toBe(1);
    expect(row.totp_secret.startsWith('enc:v1:')).toBe(true);
    expect(row.totp_secret).not.toContain(secret);
    expect(row.totp_pending_secret).toBeNull();
    const hashes = JSON.parse(row.totp_recovery) as string[];
    expect(hashes).toHaveLength(10);
    expect(hashes.every((h) => /^[a-f0-9]{64}$/.test(h))).toBe(true);
    expect(row.totp_recovery).not.toContain(enabled.recoveryCodes[0]!);
    expect(row.totp_last_used_step).not.toBeNull();
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json()).toEqual({ enabled: true, pending: false, recoveryCodesLeft: 10 });
    expect((await req('GET', '/api/auth/me', undefined, twofaToken)).json().twoFactor).toEqual({ enabled: true, pending: false, recoveryCodesLeft: 10 });
    // Starting setup again while enabled is refused.
    const again = await req('POST', '/api/auth/2fa/setup', undefined, twofaToken);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('TOTP_ALREADY_ENABLED');
    // The setup response never leaks the secret through audit logs.
    expect(JSON.stringify(t.app.ctx.audit.list({ limit: 200 }))).not.toContain(secret);
  });

  it('requires a valid code at sign-in, rejects replays and accepts each recovery code once', async () => {
    const row = t.app.ctx.db.prepare('SELECT totp_secret, totp_recovery FROM users WHERE id = ?').get(twofaUserId) as { totp_secret: string; totp_recovery: string };
    const secret = t.app.ctx.secretBox.decrypt(row.totp_secret);
    // The plain recovery codes are only ever returned once - by the enable call in the previous test.
    const recoveryCodes = lastRecoveryCodes;

    // Correct password but no code: the login is not completed and no session is created.
    const sessionsBefore = (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(twofaUserId) as { c: number }).c;
    const missing = await rawLogin('twofa', USER_PASSWORD);
    expect(missing.statusCode).toBe(401);
    expect(missing.json().code).toBe('TOTP_REQUIRED');
    expect(missing.json().token).toBeUndefined();

    // Wrong password still fails with the normal error (does not reveal that 2FA is enabled).
    const wrongPw = await rawLogin('twofa', 'WrongPass123');
    expect(wrongPw.statusCode).toBe(401);
    expect(wrongPw.json().code).toBe('INVALID_CREDENTIALS');

    // Wrong code.
    const wrongCode = await rawLogin('twofa', USER_PASSWORD, wrongTotp(secret));
    expect(wrongCode.statusCode).toBe(401);
    expect(wrongCode.json().code).toBe('INVALID_TOTP');
    expect(wrongCode.json().token).toBeUndefined();

    // The code used during setup cannot be replayed.
    const step = totpStep(Date.now());
    const replaySetupCode = await rawLogin('twofa', USER_PASSWORD, hotp(secret, step));
    expect(replaySetupCode.statusCode).toBe(401);
    expect(replaySetupCode.json().code).toBe('INVALID_TOTP');

    // The next code works once; replaying it fails.
    const nextCode = hotp(secret, step + 1);
    const ok = await rawLogin('twofa', USER_PASSWORD, nextCode);
    expect(ok.statusCode, ok.body).toBe(200);
    const okToken = ok.json().token as string;
    expect(typeof okToken).toBe('string');
    expect(ok.json().user).toMatchObject({ username: 'twofa', role: 'user' });
    expect(Array.isArray(ok.json().user.permissions)).toBe(true);
    expect((await req('GET', '/api/auth/me', undefined, okToken)).statusCode).toBe(200);
    const replay = await rawLogin('twofa', USER_PASSWORD, nextCode);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe('INVALID_TOTP');
    // Attempts do not create extra sessions.
    const sessionsAfter = (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(twofaUserId) as { c: number }).c;
    expect(sessionsAfter).toBe(sessionsBefore + 1);

    // Recovery code: case-insensitive, dash optional, single use.
    expect(recoveryCodes).toHaveLength(10);
    const rc1 = recoveryCodes[1]!;
    const normalized = rc1.replace('-', '').toLowerCase();
    const viaRecovery = await rawLogin('twofa', USER_PASSWORD, normalized);
    expect(viaRecovery.statusCode, viaRecovery.body).toBe(200);
    expect((await req('GET', '/api/auth/2fa/status', undefined, viaRecovery.json().token)).json()).toEqual({ enabled: true, pending: false, recoveryCodesLeft: 9 });
    const reuse = await rawLogin('twofa', USER_PASSWORD, rc1);
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().code).toBe('INVALID_TOTP');
    const rc2 = await rawLogin('twofa', USER_PASSWORD, recoveryCodes[2]!);
    expect(rc2.statusCode).toBe(200);
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json().recoveryCodesLeft).toBe(8);
    // A made-up recovery-style code is rejected.
    expect((await rawLogin('twofa', USER_PASSWORD, 'ZZZZ-ZZZZ')).json().code).toBe('INVALID_TOTP');
    expect(JSON.stringify(t.app.ctx.audit.list({ limit: 200 }))).not.toContain(rc1);
    expect(JSON.stringify(t.app.ctx.audit.list({ limit: 200 }))).not.toContain(rc1.replace('-', ''));
  });

  it('disables 2FA with a valid code or recovery code and lets administrators reset a locked-out user', async () => {
    const row = t.app.ctx.db.prepare('SELECT totp_secret, totp_last_used_step FROM users WHERE id = ?').get(twofaUserId) as { totp_secret: string; totp_last_used_step: number | null };
    const secret = t.app.ctx.secretBox.decrypt(row.totp_secret);

    // Wrong code does not disable it.
    const wrong = await req('POST', '/api/auth/2fa/disable', { code: wrongTotp(secret) }, twofaToken);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe('INVALID_TOTP');
    expect((await req('GET', '/api/auth/2fa/status', undefined, twofaToken)).json().enabled).toBe(true);

    // A recovery code disables it (the first remaining unused code).
    const disable = await req('POST', '/api/auth/2fa/disable', { code: lastRecoveryCodes[3]! }, twofaToken);
    expect(disable.statusCode, disable.body).toBe(200);
    expect(disable.json()).toEqual({ ok: true, enabled: false, pending: false, recoveryCodesLeft: 0 });
    const cleared = t.app.ctx.db.prepare('SELECT totp_enabled, totp_secret, totp_pending_secret, totp_recovery, totp_last_used_step FROM users WHERE id = ?').get(twofaUserId) as Record<string, unknown>;
    expect(cleared).toEqual({ totp_enabled: 0, totp_secret: null, totp_pending_secret: null, totp_recovery: null, totp_last_used_step: null });
    // Login without a code works again.
    expect((await rawLogin('twofa', USER_PASSWORD)).statusCode).toBe(200);
    // Disabling again reports that 2FA is not enabled.
    const notEnabled = await req('POST', '/api/auth/2fa/disable', { code: '123456' }, twofaToken);
    expect(notEnabled.statusCode).toBe(409);
    expect(notEnabled.json().code).toBe('TOTP_NOT_ENABLED');

    // Enrol again to test administrator resets.
    const setup = await req('POST', '/api/auth/2fa/setup', undefined, twofaToken);
    const newSecret = setup.json().secret as string;
    const enable = await req('POST', '/api/auth/2fa/enable', { code: hotp(newSecret, totpStep(Date.now())) }, twofaToken);
    expect(enable.statusCode, enable.body).toBe(200);
    expect((await t.app.ctx.security.twoFactorStatus({ id: twofaUserId } as never)).enabled).toBe(true);

    // Create an Owner, a second Admin, and a regular user without panel permissions.
    const owner = await t.app.ctx.auth.createUser('owner1', USER_PASSWORD, 'owner');
    const ownerToken = await login(t.app, 'owner1', USER_PASSWORD);
    const admin2 = await t.app.ctx.auth.createUser('admin2', USER_PASSWORD, 'admin');
    const admin2Token = await login(t.app, 'admin2', USER_PASSWORD);

    // Non-admins cannot reset anyone.
    const asUser = await req('POST', `/api/users/${admin2.id}/2fa/reset`, undefined, twofaToken);
    expect(asUser.statusCode).toBe(403);
    expect(asUser.json().details.permission).toBe('panel.security');
    const byOwnerOnly = await req('POST', `/api/users/${owner.id}/2fa/reset`, undefined, admin2Token);
    expect(byOwnerOnly.statusCode).toBe(403);
    expect(byOwnerOnly.json().code).toBe('OWNER_ONLY');
    // An admin cannot reset themselves or an Owner, but a user who is not an Owner can be reset.
    const self = await req('POST', `/api/users/${admin2.id}/2fa/reset`, undefined, admin2Token);
    expect(self.statusCode).toBe(400);
    expect(self.json().code).toBe('SELF_RESET');
    expect((await req('POST', '/api/users/does-not-exist/2fa/reset')).statusCode).toBe(404);

    const reset = await req('POST', `/api/users/${twofaUserId}/2fa/reset`, undefined, admin2Token);
    expect(reset.statusCode, reset.body).toBe(200);
    expect(reset.json()).toEqual({ ok: true });
    expect(t.app.ctx.security.twoFactorStatus({ id: twofaUserId } as never)).toEqual({ enabled: false, pending: false, recoveryCodesLeft: 0 });
    // The locked-out user can sign in again without a code.
    expect((await rawLogin('twofa', USER_PASSWORD)).statusCode).toBe(200);
    const resetAudit = t.app.ctx.audit.list({ action: 'user.2fa_reset', limit: 5 }).entries[0]!;
    expect(resetAudit).toMatchObject({ username: 'admin2', action: 'user.2fa_reset' });
    expect(resetAudit.details).toContain('"twofa"');

    // An Owner can reset other users, including an Owner's 2FA, but still not through the self-reset path.
    const ownerSelf = await req('POST', `/api/users/${owner.id}/2fa/reset`, undefined, ownerToken);
    expect(ownerSelf.statusCode).toBe(400);
    expect(ownerSelf.json().code).toBe('SELF_RESET');
    // Give admin2 a pending enrolment (not yet enabled) and let the Owner clear it.
    await req('POST', '/api/auth/2fa/setup', undefined, admin2Token);
    expect((await req('GET', '/api/auth/2fa/status', undefined, admin2Token)).json().pending).toBe(true);
    // The first-run setup account is Owner, so it can reset another Owner's 2FA.
    expect((await req('POST', `/api/users/${owner.id}/2fa/reset`, undefined, adminToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/users/${admin2.id}/2fa/reset`, undefined, ownerToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/auth/2fa/status', undefined, admin2Token)).json()).toEqual({ enabled: false, pending: false, recoveryCodesLeft: 0 });
    const actions = t.app.ctx.audit.list({ action: 'auth.2fa_', limit: 100 }).entries.map((e) => e.action);
    for (const expected of ['auth.2fa_setup', 'auth.2fa_enabled', 'auth.2fa_disabled']) expect(actions, expected).toContain(expected);
    expect(adminId).toBeTruthy();
  });

  it('lists the signed-in user’s own sessions and can revoke them without touching other accounts', async () => {
    const user = await createUser(t.app, adminToken, 'sess1', USER_PASSWORD, 'user');
    const ip = '198.51.100.20';
    const t1 = (await rawLogin('sess1', USER_PASSWORD, undefined, { 'user-agent': 'Browser-A' }, ip)).json().token as string;
    const t2 = (await rawLogin('sess1', USER_PASSWORD, undefined, { 'user-agent': 'Browser-B' }, ip)).json().token as string;
    const t3 = (await rawLogin('sess1', USER_PASSWORD, undefined, { 'user-agent': 'Browser-C' }, ip)).json().token as string;
    expect(new Set([t1, t2, t3]).size).toBe(3);
    const short = (tk: string) => sha256Hex(tk).slice(0, 12);

    const list = await req('GET', '/api/auth/sessions', undefined, t1);
    expect(list.statusCode).toBe(200);
    const sessions = list.json().sessions as Array<Record<string, unknown>>;
    expect(sessions).toHaveLength(3);
    expect(sessions.map((s) => s.id).sort()).toEqual([short(t1), short(t2), short(t3)].sort());
    for (const s of sessions) {
      // Only safe fields are exposed - never the token or its full hash.
      expect(Object.keys(s).sort()).toEqual(['createdAt', 'current', 'expiresAt', 'id', 'ip', 'lastSeenAt', 'userAgent']);
      expect(s.id).toMatch(/^[a-f0-9]{12}$/);
      expect(s.ip).toBe(ip);
      expect(Date.parse(s.expiresAt as string)).toBeGreaterThan(Date.parse(s.createdAt as string));
    }
    expect(sessions.find((s) => s.id === short(t1))).toMatchObject({ current: true, userAgent: 'Browser-A' });
    expect(sessions.find((s) => s.id === short(t2))).toMatchObject({ current: false, userAgent: 'Browser-B' });
    expect(list.body).not.toContain(t1);
    expect(list.body).not.toContain(sha256Hex(t1));
    // Full token hashes (not the raw tokens) are what is stored in the database.
    expect(t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE id = ?').get(t1)).toEqual({ c: 0 });
    expect(t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE id = ?').get(sha256Hex(t1))).toEqual({ c: 1 });

    // The current session cannot revoke itself with this endpoint; malformed or unknown ids are 404.
    const current = await req('DELETE', `/api/auth/sessions/${short(t1)}`, undefined, t1);
    expect(current.statusCode).toBe(400);
    expect(current.json().code).toBe('CURRENT_SESSION');
    for (const bad of ['zzzzzzzzzzzz', `${short(t2)}x`, '000000000000', 'abc']) {
      expect((await req('DELETE', `/api/auth/sessions/${bad}`, undefined, t1)).statusCode, bad).toBe(404);
    }
    // Another account cannot revoke sess1's sessions, even with the right id.
    expect((await req('DELETE', `/api/auth/sessions/${short(t2)}`, undefined, twofaToken)).statusCode).toBe(404);
    expect((await req('GET', '/api/auth/me', undefined, t2)).statusCode).toBe(200);

    // Revoke one other session.
    const revoke = await req('DELETE', `/api/auth/sessions/${short(t2)}`, undefined, t1);
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect(revoke.json().ok).toBe(true);
    expect((revoke.json().sessions as Array<{ id: string; current: boolean }>).map((s) => s.id).sort()).toEqual([short(t1), short(t3)].sort());
    expect((await req('GET', '/api/auth/me', undefined, t2)).statusCode).toBe(401);
    expect((await req('GET', '/api/auth/me', undefined, t1)).statusCode).toBe(200);
    expect((await req('DELETE', `/api/auth/sessions/${short(t2)}`, undefined, t1)).statusCode).toBe(404);

    // Sign out everywhere else.
    const others = await req('POST', '/api/auth/sessions/revoke-others', undefined, t1);
    expect(others.statusCode, others.body).toBe(200);
    const left = others.json().sessions as Array<{ id: string; current: boolean }>;
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ id: short(t1), current: true });
    expect((await req('GET', '/api/auth/me', undefined, t3)).statusCode).toBe(401);
    expect((await req('GET', '/api/auth/me', undefined, t1)).statusCode).toBe(200);

    // The other user's sessions were not touched.
    const adminList = await req('GET', '/api/auth/sessions', undefined, adminToken);
    expect((adminList.json().sessions as Array<{ id: string }>).some((s) => s.id === short(t1))).toBe(false);
    // Audit trail records the revocations.
    const actions = t.app.ctx.audit.list({ action: 'auth.session_', limit: 50 }).entries.map((e) => e.action);
    expect(actions).toContain('auth.session_revoke');
    expect(actions).toContain('auth.session_revoke_others');
    expect(user.id).toBeTruthy();
  });
});

// =====================================================================================================================
// D. Encrypted backups and audit log CSV export
// =====================================================================================================================

/** Minimal RFC-4180 line parser used to check the exported CSV cell by cell. */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

describe('encrypted backups and audit log CSV export', () => {
  const MARKER = 'plaintext-marker-XYZ-12345';
  let t: TestApp;
  let token: string;
  let bobToken: string;
  let viewerToken: string;
  let viewerId: string;
  let serverId: string;
  let serverDir: string;
  let viewerServerId: string;

  const req = (method: Method, url: string, payload?: unknown, tk = token) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    await createUser(t.app, token, 'bob', USER_PASSWORD, 'user');
    bobToken = await login(t.app, 'bob', USER_PASSWORD);
    viewerId = (await createUser(t.app, token, 'viewer1', USER_PASSWORD, 'viewer')).id;
    viewerToken = await login(t.app, 'viewer1', USER_PASSWORD);
    serverId = (await createServer(t.app, token, { name: 'Crypto Backup', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    fs.writeFileSync(path.join(serverDir, 'config-note.txt'), MARKER, 'utf8');
    // A second server owned by the Viewer, used to check that server.backups is enforced for owners too.
    viewerServerId = (await createServer(t.app, token, { name: 'Viewer Server', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(viewerId, viewerServerId);
  }, 60_000);

  afterAll(async () => {
    await t.close();
  });

  it('encrypts new backups at rest with AES-256-GCM, decrypts on download and restores them', async () => {
    // ---- An unencrypted backup is a plain zip and downloads byte-for-byte.
    const plainRes = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full', note: 'plain' });
    expect(plainRes.statusCode, plainRes.body).toBe(201);
    const plain = plainRes.json().backup as { id: string; filename: string; size: number };
    expect(plain).toMatchObject({ kind: 'full', isEncrypted: false, encrypted: 0, hasLocal: true, note: 'plain' });
    const plainFile = t.app.ctx.backups.backupPath(plain as never);
    const plainRaw = fs.readFileSync(plainFile);
    expect(plainRaw.subarray(0, 4).toString('hex')).toBe('504b0304'); // PK..
    expect((await req('GET', `/api/servers/${serverId}/backups`)).json()).toMatchObject({ encryptBackups: false, driveConnected: false });
    const plainDl = await req('GET', `/api/servers/${serverId}/backups/${plain.id}/download`);
    expect(plainDl.statusCode).toBe(200);
    expect(plainDl.rawPayload.equals(plainRaw)).toBe(true);

    // ---- Turn encryption on.
    const enable = await req('PUT', `/api/servers/${serverId}/backups/encryption`, { enabled: true });
    expect(enable.statusCode, enable.body).toBe(200);
    expect(enable.json()).toEqual({ ok: true, encryptBackups: true });
    for (const bad of [{}, { enabled: 'yes' }, { enabled: 1 }, { enabled: null }]) {
      expect((await req('PUT', `/api/servers/${serverId}/backups/encryption`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await req('GET', `/api/servers/${serverId}`)).json().server.encryptBackups).toBe(true);
    expect((await req('GET', `/api/servers/${serverId}/backups`)).json().encryptBackups).toBe(true);

    // ---- Permission gates and isolation for backup endpoints.
    // Bob (legacy "user") gets 404 for the admin's server.
    for (const [method, url, payload] of [
      ['GET', `/api/servers/${serverId}/backups`, undefined],
      ['PUT', `/api/servers/${serverId}/backups/encryption`, { enabled: false }],
      ['POST', `/api/servers/${serverId}/backups`, { kind: 'full' }],
      ['POST', `/api/servers/${serverId}/backups/${plain.id}/restore`, undefined],
      ['GET', `/api/servers/${serverId}/backups/${plain.id}/download`, undefined],
    ] as Array<[Method, string, unknown]>) {
      expect((await req(method, url, payload, bobToken)).statusCode, `${method} ${url}`).toBe(404);
    }
    // The Viewer owns the second server but lacks server.backups: 403 with the exact permission.
    for (const [method, url, payload] of [
      ['GET', `/api/servers/${viewerServerId}/backups`, undefined],
      ['PUT', `/api/servers/${viewerServerId}/backups/encryption`, { enabled: true }],
      ['POST', `/api/servers/${viewerServerId}/backups`, { kind: 'full' }],
    ] as Array<[Method, string, unknown]>) {
      const res = await req(method, url, payload, viewerToken);
      expect(res.statusCode, `${method} ${url} -> ${res.body}`).toBe(403);
      expect(res.json().code).toBe('PERMISSION_DENIED');
      expect(res.json().details.permission).toBe('server.backups');
    }
    expect(t.app.ctx.db.prepare('SELECT encrypt_backups FROM servers WHERE id = ?').get(viewerServerId)).toEqual({ encrypt_backups: 0 });
    // The admin cannot reach the Viewer's server either.
    expect((await req('GET', `/api/servers/${viewerServerId}/backups`)).statusCode).toBe(404);
    // The admin's encryption setting was not affected by the rejected calls.
    expect(t.app.ctx.db.prepare('SELECT encrypt_backups FROM servers WHERE id = ?').get(serverId)).toEqual({ encrypt_backups: 1 });

    // ---- An encrypted backup: ciphertext on disk, flagged in the database.
    const encRes = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full', note: 'encrypted' });
    expect(encRes.statusCode, encRes.body).toBe(201);
    const enc = encRes.json().backup as { id: string; filename: string; size: number };
    expect(enc).toMatchObject({ kind: 'full', isEncrypted: true, encrypted: 1, hasLocal: true, note: 'encrypted' });
    const encFile = t.app.ctx.backups.backupPath(enc as never);
    const raw = fs.readFileSync(encFile);
    expect(raw.length).toBe(enc.size);
    expect(raw.subarray(0, 6).toString('ascii')).toBe('RPENC1');
    expect(raw.subarray(0, 2).toString()).not.toBe('PK');
    expect(raw.includes(Buffer.from(MARKER))).toBe(false);
    expect(raw.includes(Buffer.from('server.properties'))).toBe(false);
    expect(t.app.ctx.db.prepare('SELECT encrypted FROM backups WHERE id = ?').get(enc.id)).toEqual({ encrypted: 1 });
    // Neither the backup row nor any audit details leak file contents or keys.
    const auditText = JSON.stringify(t.app.ctx.audit.list({ limit: 200 }));
    expect(auditText).not.toContain(MARKER);
    expect(auditText).not.toContain(fs.readFileSync(path.join(t.dir, 'secret.key'), 'utf8').trim());

    // ---- Downloading decrypts on the fly: the browser always receives a normal, restorable .zip.
    const dl = await req('GET', `/api/servers/${serverId}/backups/${enc.id}/download`);
    expect(dl.statusCode, dl.body).toBe(200);
    expect(dl.headers['content-type']).toContain('application/zip');
    expect(String(dl.headers['content-disposition'])).toContain(enc.filename);
    expect(dl.rawPayload.length).not.toBe(raw.length);
    expect(dl.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(dl.rawPayload.subarray(0, 6).toString('ascii')).not.toBe('RPENC1');
    expect(dl.rawPayload.includes(Buffer.from(MARKER)) || dl.rawPayload.length > 0).toBe(true);
    const dlZip = path.join(t.dir, 'decrypted-download.zip');
    fs.writeFileSync(dlZip, dl.rawPayload);
    const outDir = path.join(t.dir, 'decrypted-out');
    fs.mkdirSync(outDir);
    await extractZipSafely(dlZip, outDir);
    expect(fs.readFileSync(path.join(outDir, 'config-note.txt'), 'utf8')).toBe(MARKER);
    expect(fs.existsSync(path.join(outDir, 'server.properties'))).toBe(true);

    // ---- Restoring the encrypted backup decrypts it temporarily and cleans up afterwards.
    fs.writeFileSync(path.join(serverDir, 'config-note.txt'), 'changed after backup', 'utf8');
    fs.writeFileSync(path.join(serverDir, 'added-later.txt'), 'should disappear after restore', 'utf8');
    const restore = await req('POST', `/api/servers/${serverId}/backups/${enc.id}/restore`);
    expect(restore.statusCode, restore.body).toBe(200);
    expect(restore.json()).toEqual({ ok: true });
    expect(fs.readFileSync(path.join(serverDir, 'config-note.txt'), 'utf8')).toBe(MARKER);
    expect(fs.existsSync(path.join(serverDir, 'added-later.txt'))).toBe(false);
    expect(fs.readdirSync(path.join(serverDir, '.realmpanel')).filter((n) => n.startsWith('decrypt-'))).toEqual([]);

    // ---- Turning encryption off only affects new backups; old encrypted ones still download and restore.
    const disable = await req('PUT', `/api/servers/${serverId}/backups/encryption`, { enabled: false });
    expect(disable.json()).toEqual({ ok: true, encryptBackups: false });
    fs.writeFileSync(path.join(serverDir, 'config-note.txt'), 'changed again', 'utf8');
    expect((await req('POST', `/api/servers/${serverId}/backups/${enc.id}/restore`)).statusCode).toBe(200);
    expect(fs.readFileSync(path.join(serverDir, 'config-note.txt'), 'utf8')).toBe(MARKER);
    expect((await req('GET', `/api/servers/${serverId}/backups/${enc.id}/download`)).rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');

    const newRes = await req('POST', `/api/servers/${serverId}/backups`, { kind: 'full' });
    expect(newRes.statusCode, newRes.body).toBe(201);
    const fresh = newRes.json().backup as { id: string; size: number };
    expect(fresh).toMatchObject({ isEncrypted: false, encrypted: 0 });
    expect(fs.readFileSync(t.app.ctx.backups.backupPath(fresh as never)).subarray(0, 2).toString()).toBe('PK');

    const finalList = (await req('GET', `/api/servers/${serverId}/backups`)).json();
    expect(finalList.encryptBackups).toBe(false);
    const byId = new Map((finalList.backups as Array<{ id: string }>).map((b) => [b.id, b]));
    expect(byId.get(enc.id)).toMatchObject({ isEncrypted: true, encrypted: 1 });
    expect(byId.get(plain.id)).toMatchObject({ isEncrypted: false, encrypted: 0 });
    expect(byId.get(fresh.id)).toMatchObject({ isEncrypted: false, encrypted: 0 });

    // Audit entries: encryption toggles and the encrypted backup are recorded, without secrets.
    const encAudit = t.app.ctx.audit.list({ action: 'backup.encryption', limit: 10 }).entries;
    expect(encAudit).toHaveLength(2);
    expect(encAudit.some((e) => String(e.details).includes('Enabled backup encryption'))).toBe(true);
    expect(encAudit.some((e) => String(e.details).includes('Disabled backup encryption'))).toBe(true);
    const createAudit = t.app.ctx.audit.list({ action: 'backup.create', limit: 20 }).entries;
    expect(createAudit.some((e) => String(e.details).includes(`${enc.filename}`) && String(e.details).includes('encrypted'))).toBe(true);
  }, 60_000);

  it('exports the audit log as CSV with spreadsheet-formula protection, filters and permission checks', async () => {
    const tester = { id: 'tester-id', username: 'tester' };
    t.app.ctx.audit.log({ user: tester, action: 'csv.inject', details: '=HYPERLINK("http://evil.example","click")', ip: '203.0.113.5' });
    t.app.ctx.audit.log({ user: tester, action: 'csv.minus', details: '-2+3', ip: '203.0.113.5' });
    t.app.ctx.audit.log({ user: tester, action: 'csv.at', details: '@SUM(A1:A2)', ip: '203.0.113.5' });
    t.app.ctx.audit.log({ user: tester, action: 'csv.normal', details: 'hello, "world"', server: { id: serverId, name: 'Crypto Backup' } as never, ip: '203.0.113.5' });
    // One real security.* action for the group filter (clears the panel webhook, which was never set).
    expect((await req('PUT', '/api/security/webhook', { url: null })).statusCode).toBe(200);

    const res = await req('GET', '/api/audit/export.csv?action=csv.');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-type']).toContain('utf-8');
    expect(String(res.headers['content-disposition'])).toContain('attachment');
    expect(String(res.headers['content-disposition'])).toContain('realmpanel-audit.csv');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const csv = res.body;
    expect(csv.charCodeAt(0)).toBe(0xfeff); // UTF-8 BOM so Excel opens it correctly.
    const lines = csv.slice(1).split('\r\n');
    expect(lines[lines.length - 1]).toBe('');
    const rows = lines.slice(0, -1);
    expect(rows[0]).toBe('id,created_at,username,action,server_name,details,ip');
    expect(rows).toHaveLength(5);

    const parsed = rows.slice(1).map(parseCsvLine);
    for (const r of parsed) {
      expect(r).toHaveLength(7);
      expect(r[0]).toMatch(/^\d+$/);
      expect(Number.isNaN(Date.parse(r[1]!))).toBe(false);
      expect(r[6]).toBe('203.0.113.5');
    }
    const byAction = new Map(parsed.map((r) => [r[3]!, r]));
    expect([...byAction.keys()].sort()).toEqual(['csv.at', 'csv.inject', 'csv.minus', 'csv.normal']);
    // Formula-looking details are prefixed with an apostrophe so spreadsheets treat them as text.
    expect(byAction.get('csv.inject')).toEqual([expect.stringMatching(/^\d+$/), expect.any(String), 'tester', 'csv.inject', '', '\'=HYPERLINK("http://evil.example","click")', '203.0.113.5']);
    expect(byAction.get('csv.minus')![5]).toBe("'-2+3");
    expect(byAction.get('csv.at')![5]).toBe("'@SUM(A1:A2)");
    // Commas and quotes are properly quoted/escaped.
    expect(byAction.get('csv.normal')![5]).toBe('hello, "world"');
    expect(byAction.get('csv.normal')![4]).toBe('Crypto Backup');
    expect(csv).toContain('"\'=HYPERLINK(""http://evil.example"",""click"")"');

    // Group filter only returns that group; unknown groups are ignored (no filter, never a SQL/LIKE pattern).
    const sec = await req('GET', '/api/audit/export.csv?group=security');
    expect(sec.statusCode).toBe(200);
    const secRows = sec.body.slice(1).split('\r\n').slice(1, -1).map(parseCsvLine);
    expect(secRows.length).toBeGreaterThan(0);
    expect(secRows.every((r) => r[3]!.startsWith('security.'))).toBe(true);
    expect(secRows.some((r) => r[3] === 'security.webhook')).toBe(true);
    expect(secRows.some((r) => r[3] === 'csv.inject')).toBe(false);
    expect(sec.body).not.toContain('http://evil.example');
    const weird = await req('GET', '/api/audit/export.csv?group=..%2F..%25');
    expect(weird.statusCode).toBe(200);
    expect(weird.body).toContain('"csv.inject"');
    // The CSV never includes encrypted settings or secrets.
    expect(csv).not.toContain('enc:v1:');

    // JSON audit endpoint: new action groups are offered and the same filters apply.
    const audit = (await req('GET', '/api/audit?group=security&limit=5')).json();
    expect(audit.groups).toEqual(expect.arrayContaining(['auth', 'user', 'server', 'file', 'addon', 'backup', 'player', 'role', 'security']));
    expect(audit.entries.length).toBeGreaterThan(0);
    expect(audit.entries.length).toBeLessThanOrEqual(5);
    expect(audit.entries.every((e: { action: string }) => e.action.startsWith('security.'))).toBe(true);
    expect(audit.total).toBeGreaterThanOrEqual(audit.entries.length);

    // Only roles with panel.audit can view or export the audit log.
    for (const [name, tk] of [['bob', bobToken], ['viewer', viewerToken]] as const) {
      for (const url of ['/api/audit', '/api/audit/export.csv']) {
        const r = await req('GET', url, undefined, tk);
        expect(r.statusCode, `${name} ${url}`).toBe(403);
        expect(r.json().code).toBe('PERMISSION_DENIED');
        expect(r.json().details.permission).toBe('panel.audit');
      }
    }
    expect((await t.app.inject({ method: 'GET', url: '/api/audit/export.csv' })).statusCode).toBe(401);
    const secAudit = t.app.ctx.audit.list({ action: 'security.', limit: 1 }).entries;
    expect(secAudit[0]).toMatchObject({ username: 'admin', action: 'security.webhook' });
  });
});
