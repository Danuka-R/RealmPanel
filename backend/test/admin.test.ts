import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_VERSION } from '../src/config.js';
import { authHeaders, createServer, createTestApp, createUser, freePort, login, setupAdmin, USER_PASSWORD, type TestApp } from './helpers.js';

describe('panel administration: settings, port change, public URL, system stats, audit log and info endpoints', () => {
  let t: TestApp;
  let adminToken: string;
  let userId: string;
  let userToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    adminToken = (await setupAdmin(t.app)).token;
    userId = (await createUser(t.app, adminToken, 'bob')).id;
    userToken = await login(t.app, 'bob', USER_PASSWORD);
  });

  afterAll(async () => {
    await t.close();
  });

  const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: unknown, token = adminToken) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  it('returns the current settings to admins only', async () => {
    const res = await req('GET', '/api/settings');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      panelPort: t.app.ctx.config.port,
      defaultPort: t.app.ctx.config.port,
      panelPortOverridden: false,
      publicUrl: null,
      allowSelfRestart: false,
      sessionTtlDays: t.app.ctx.config.sessionTtlDays,
      loginMaxAttempts: t.app.ctx.config.loginMaxAttempts,
      appVersion: APP_VERSION,
      runtime: 'fake',
    });
    expect(res.json().maxUploadMb).toBeGreaterThan(0);
    expect(res.json().dataDir).toBe(t.app.ctx.config.dataDir);
    expect(JSON.stringify(res.json())).not.toMatch(/password|secret|token/i);

    expect((await req('GET', '/api/settings', undefined, userToken)).statusCode).toBe(403);
    expect((await req('PUT', '/api/settings', { panelPort: 3999 }, userToken)).statusCode).toBe(403);
    expect((await req('GET', '/api/settings', undefined, 'not-a-token')).statusCode).toBe(401);
  });

  it('validates the panel port and saves a new one', async () => {
    for (const bad of [80, 1023, 65536, 0, 'abc', 1.5, -1, null]) {
      const res = await req('PUT', '/api/settings', { panelPort: bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    // Saving the port that is already active is a no-op and does not require a restart.
    const same = await req('PUT', '/api/settings', { panelPort: t.app.ctx.config.port });
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json()).toMatchObject({ ok: true, panelPort: t.app.ctx.config.port, restartRequired: false, restarting: false, message: 'Settings saved.' });

    const fresh = await freePort();
    const changed = await req('PUT', '/api/settings', { panelPort: fresh });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({ ok: true, panelPort: fresh, restartRequired: true, restarting: false });
    expect(changed.json().message).toMatch(new RegExp(`restart.*${fresh}`, 'i'));
    expect(t.app.ctx.settings.get('panel_port')).toBe(String(fresh));

    const after = await req('GET', '/api/settings');
    expect(after.json()).toMatchObject({ panelPort: fresh, defaultPort: t.app.ctx.config.port, panelPortOverridden: true });
    expect(t.app.ctx.audit.list({ action: 'settings.update', limit: 10 }).entries[0]?.details).toContain(`panel port ${t.app.ctx.config.port} -> ${fresh}`);

    // Another server already bound to the desired port is detected and rejected.
    const occupied = await freePort();
    const net = await import('node:net');
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(occupied, '0.0.0.0', () => resolve()));
    try {
      const conflict = await req('PUT', '/api/settings', { panelPort: occupied });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().code).toBe('PORT_IN_USE');
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    // Going back to the default port removes the override.
    const back = await req('PUT', '/api/settings', { panelPort: t.app.ctx.config.port });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ panelPort: t.app.ctx.config.port, restartRequired: true });
    expect(t.app.ctx.settings.get('panel_port')).toBeNull();
  });

  it('normalizes the public URL and rejects malformed addresses', async () => {
    const good = await req('PUT', '/api/settings', { publicUrl: '  https://panel.example.com/  ' });
    expect(good.statusCode, good.body).toBe(200);
    expect((await req('GET', '/api/settings')).json().publicUrl).toBe('https://panel.example.com');
    expect(t.app.ctx.drive.getPublicUrl()).toBe('https://panel.example.com');

    const bare = await req('PUT', '/api/settings', { publicUrl: 'http://192.168.1.50:3001' });
    expect(bare.statusCode).toBe(200);
    expect((await req('GET', '/api/settings')).json().publicUrl).toBe('http://192.168.1.50:3001');

    for (const bad of ['panel.example.com', 'ftp://panel.example.com', 'https://user:pass@panel.example.com', 'https://panel.example.com/path', 'https://panel.example.com/?a=1', 'https://panel.example.com/#x', 'javascript:alert(1)', 'x'.repeat(400)]) {
      const res = await req('PUT', '/api/settings', { publicUrl: bad });
      expect(res.statusCode, bad.slice(0, 60)).toBe(400);
    }
    // Existing value untouched by rejected updates.
    expect((await req('GET', '/api/settings')).json().publicUrl).toBe('http://192.168.1.50:3001');

    const cleared = await req('PUT', '/api/settings', { publicUrl: '' });
    expect(cleared.statusCode).toBe(200);
    expect((await req('GET', '/api/settings')).json().publicUrl).toBeNull();
    const clearedNull = await req('PUT', '/api/settings', { publicUrl: null });
    expect(clearedNull.statusCode).toBe(200);
    expect((await req('GET', '/api/settings')).json().publicUrl).toBeNull();
  });

  it('reports VPS and panel system statistics to admins only', async () => {
    const res = await req('GET', '/api/system/stats');
    expect(res.statusCode).toBe(200);
    const s = res.json();
    expect(s.cpuCount).toBeGreaterThan(0);
    expect(s.cpuModel).toBeTruthy();
    expect(typeof s.cpuPercent).toBe('number');
    expect(s.totalMemMb).toBeGreaterThan(0);
    expect(s.usedMemMb).toBeGreaterThanOrEqual(0);
    expect(s.diskTotalGb).toBeGreaterThan(0);
    expect(s.diskUsedGb).toBeGreaterThanOrEqual(0);
    expect(s.diskFreeGb).toBeGreaterThanOrEqual(0);
    expect(s.diskUsePercent).toBeGreaterThanOrEqual(0);
    expect(s.diskUsePercent).toBeLessThanOrEqual(100);
    expect(s.uptimeSeconds).toBeGreaterThan(0);
    expect(s.hostname).toBeTruthy();
    expect(s.nodeVersion).toBe(process.version);
    expect(s.panelVersion).toBe(APP_VERSION);
    expect(s.dataDir).toBe(t.app.ctx.config.dataDir);
    expect(s.docker).toEqual({ ok: true, version: 'fake-0.0.0', runtime: 'fake' });

    expect((await req('GET', '/api/system/stats', undefined, userToken)).statusCode).toBe(403);
  });

  it('lists and filters the audit log for admins', async () => {
    const server = await createServer(t.app, adminToken, { name: 'Audited Server', type: 'paper', mcVersion: '1.21.11' });
    await req('PATCH', `/api/servers/${server.id as string}`, { name: 'Audited Server Renamed' });

    const all = await req('GET', '/api/audit?limit=200');
    expect(all.statusCode).toBe(200);
    const data = all.json();
    expect(Array.isArray(data.entries)).toBe(true);
    expect(data.entries.length).toBeGreaterThan(3);
    expect(Array.isArray(data.groups)).toBe(true);
    expect(data.groups).toEqual(expect.arrayContaining(['server', 'auth', 'user', 'settings', 'backup', 'addon', 'task', 'drive']));
    // Entries have the fields the UI needs and never leak secrets.
    const entry = data.entries.find((e: { action: string }) => e.action === 'server.update');
    expect(entry).toMatchObject({ action: 'server.update', server_id: server.id as string, username: 'admin' });
    expect(typeof entry.created_at).toBe('string');
    expect(JSON.stringify(data.entries)).not.toMatch(/\$2[aby]\$/);

    // Filter by exact action, by group prefix and by a group that does not exist (ignored).
    const exact = await req('GET', '/api/audit?action=server.update');
    expect(exact.json().entries.length).toBeGreaterThanOrEqual(1);
    expect(exact.json().entries.every((e: { action: string }) => e.action === 'server.update')).toBe(true);
    const grouped = await req('GET', '/api/audit?group=user');
    expect(grouped.json().entries.length).toBeGreaterThanOrEqual(1);
    expect(grouped.json().entries.every((e: { action: string }) => e.action.startsWith('user.'))).toBe(true);
    const ignored = await req('GET', '/api/audit?group=../../etc&action=<script>');
    expect(ignored.statusCode).toBe(200);
    expect(ignored.json().entries.length).toBeGreaterThan(0);
    // Pagination
    const page = await req('GET', '/api/audit?limit=1&offset=1');
    expect(page.json().entries).toHaveLength(1);
    expect(page.json().entries[0].id).toBe(data.entries[1].id);
    const capped = await req('GET', '/api/audit?limit=99999');
    expect(capped.json().entries.length).toBeLessThanOrEqual(500);

    expect((await req('GET', '/api/audit', undefined, userToken)).statusCode).toBe(403);

    // Failed logins are recorded too.
    const before = (await req('GET', '/api/audit?action=auth.login_failed')).json().entries.length;
    await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'bob', password: 'WrongPassword1' } });
    const after = await req('GET', '/api/audit?action=auth.login_failed');
    expect(after.json().entries.length).toBe(before + 1);
  });

  it('exposes the signed-in user profile and the expected Drive redirect URI', async () => {
    const me = await req('GET', '/api/me/panel-info', undefined, userToken);
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ user: { id: userId, username: 'bob', role: 'user' }, appVersion: APP_VERSION });
    expect((await t.app.inject({ method: 'GET', url: '/api/me/panel-info' })).statusCode).toBe(401);

    await req('PUT', '/api/settings', { publicUrl: 'https://panel.example.com' });
    const redirect = await t.app.inject({
      method: 'GET',
      url: '/api/drive/expected-redirect',
      headers: { ...authHeaders(adminToken), host: '10.0.0.5:3001', 'x-forwarded-proto': 'https' },
    });
    expect(redirect.statusCode).toBe(200);
    expect(redirect.json()).toMatchObject({
      redirectUri: 'https://panel.example.com/api/drive/callback',
      publicUrl: 'https://panel.example.com',
      origin: 'https://10.0.0.5:3001',
    });
    // Without a public URL the redirect URI is derived from the browser's request origin (proxy headers honoured).
    await req('PUT', '/api/settings', { publicUrl: null });
    const derived = await t.app.inject({
      method: 'GET',
      url: '/api/drive/expected-redirect',
      headers: { ...authHeaders(adminToken), host: '10.0.0.5:3001', 'x-forwarded-proto': 'https' },
    });
    expect(derived.json()).toEqual({
      redirectUri: 'https://10.0.0.5:3001/api/drive/callback',
      publicUrl: null,
      origin: 'https://10.0.0.5:3001',
    });
    expect((await req('GET', '/api/drive/expected-redirect', undefined, userToken)).statusCode).toBe(403);
    await req('PUT', '/api/settings', { publicUrl: null });
  });

  it('requires authentication for every non-public API route', async () => {
    const routes: Array<[string, string]> = [
      ['GET', '/api/servers'],
      ['POST', '/api/servers'],
      ['GET', '/api/servers/anything'],
      ['DELETE', '/api/servers/anything'],
      ['GET', '/api/servers/anything/files'],
      ['GET', '/api/servers/anything/backups'],
      ['GET', '/api/servers/anything/addons'],
      ['GET', '/api/servers/anything/tasks'],
      ['GET', '/api/versions/paper'],
      ['GET', '/api/users'],
      ['POST', '/api/users'],
      ['GET', '/api/settings'],
      ['PUT', '/api/settings'],
      ['GET', '/api/system/stats'],
      ['GET', '/api/audit'],
      ['GET', '/api/drive/status'],
      ['PUT', '/api/drive/config'],
      ['GET', '/api/drive/auth-url'],
      ['DELETE', '/api/drive/connection'],
      ['POST', '/api/auth/logout'],
      ['POST', '/api/auth/password'],
      ['GET', '/api/me/panel-info'],
    ];
    for (const [method, url] of routes) {
      const res = await t.app.inject({ method: method as 'GET', url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json().error).toBeTruthy();
    }
    // Public routes stay reachable.
    expect((await t.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/setup/status' })).statusCode).toBe(200);
    // Unknown API routes are JSON 404s for signed-in users and 401 for anonymous callers (no route probing).
    expect((await t.app.inject({ method: 'GET', url: '/api/nope' })).statusCode).toBe(401);
    const unknown = await req('GET', '/api/nope');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('NOT_FOUND');
    // Invalid JSON gets a clean error, not a crash.
    const badJson = await t.app.inject({ method: 'POST', url: '/api/servers', headers: { ...authHeaders(adminToken), 'content-type': 'application/json' }, payload: '{not json' });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().code).toBe('INVALID_JSON');
    // Security headers are present.
    const health = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['cache-control']).toBe('no-store');
  });
});
