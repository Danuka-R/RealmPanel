import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/crypto.js';
import { ADMIN_PASSWORD, ADMIN_USERNAME, authHeaders, createTestApp, login, setupAdmin, type TestApp } from './helpers.js';

describe('authentication, first-run setup and rate limiting', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('starts with no default account and only exposes setup status publicly', async () => {
    const health = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, needsSetup: true, runtime: 'fake' });

    const status = await t.app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(status.json()).toEqual({ needsSetup: true });

    for (const url of ['/api/servers', '/api/auth/me', '/api/users', '/api/settings', '/api/audit', '/api/system/stats', '/api/versions?type=paper', '/api/drive/status']) {
      const res = await t.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    }
    const count = t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
    expect(count.c).toBe(0);
  });

  it('enforces password and username rules during setup', async () => {
    const weak = await t.app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'admin', password: 'short' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().code).toBe('WEAK_PASSWORD');

    const noUpper = await t.app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'admin', password: 'alllowercase123' } });
    expect(noUpper.statusCode).toBe(400);
    expect(noUpper.json().code).toBe('WEAK_PASSWORD');

    const badName = await t.app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'a b', password: ADMIN_PASSWORD } });
    expect(badName.statusCode).toBe(400);
    expect(badName.json().code).toBe('INVALID_USERNAME');

    const stillEmpty = t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
    expect(stillEmpty.c).toBe(0);
  });

  it('creates the first account as Owner exactly once and stores passwords and sessions safely', async () => {
    const first = await setupAdmin(t.app);
    expect(first.user).toMatchObject({ username: ADMIN_USERNAME, role: 'owner' });
    const meFirst = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(first.token) });
    expect(meFirst.json().user.role).toBe('owner');
    expect(meFirst.json().user.permissions).toContain('panel.roles');
    expect(meFirst.json().user.permissions).toContain('panel.audit');
    expect(typeof first.token).toBe('string');
    expect(first.token.length).toBeGreaterThanOrEqual(40);

    const second = await t.app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'other', password: 'OtherPass123' } });
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('ALREADY_SET_UP');

    const userRow = t.app.ctx.db.prepare('SELECT * FROM users WHERE username = ?').get(ADMIN_USERNAME) as { password_hash: string };
    expect(userRow.password_hash).not.toContain(ADMIN_PASSWORD);
    expect(userRow.password_hash).toMatch(/^\$2[aby]\$/);

    // Session tokens are stored as SHA-256 hashes only.
    const sessionRows = t.app.ctx.db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>;
    expect(sessionRows.some((r) => r.id === first.token)).toBe(false);
    expect(sessionRows.some((r) => r.id === sha256Hex(first.token))).toBe(true);

    const status = await t.app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(status.json()).toEqual({ needsSetup: false });

    const me = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(first.token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.username).toBe(ADMIN_USERNAME);
    expect(me.json().user.password_hash).toBeUndefined();
  });

  it('logs in with bcrypt-verified credentials and rejects bad credentials', async () => {
    const bad = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: ADMIN_USERNAME, password: 'WrongPassword1' } });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().code).toBe('INVALID_CREDENTIALS');

    const unknown = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ghost-user', password: 'WrongPassword1' } });
    expect(unknown.statusCode).toBe(401);

    const missing = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: ADMIN_USERNAME, password: '' } });
    expect(missing.statusCode).toBe(400);

    const ok = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } });
    expect(ok.statusCode).toBe(200);
    const data = ok.json();
    expect(data.token).toBeTruthy();
    expect(data.user.role).toBe('owner');

    const check = await t.app.inject({ method: 'GET', url: '/api/auth/check', headers: authHeaders(data.token) });
    expect(check.statusCode).toBe(200);
    expect(check.json().ok).toBe(true);

    const forged = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: 'Bearer not-a-real-token-1234567890abcdef' } });
    expect(forged.statusCode).toBe(401);

    const malformed = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: 'Token abc' } });
    expect(malformed.statusCode).toBe(401);
  });

  it('rate limits repeated failed logins', async () => {
    t.app.ctx.db.prepare('DELETE FROM login_attempts').run();
    let lastStatus = 0;
    let lastBody: { code?: string } = {};
    for (let i = 0; i < 6; i++) {
      const res = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'target-user', password: `WrongPass${i}x` } });
      lastStatus = res.statusCode;
      lastBody = res.json();
      if (i < 5) expect(res.statusCode).toBe(401);
    }
    expect(lastStatus).toBe(429);
    expect(lastBody.code).toBe('RATE_LIMITED');

    // Even the right password is refused while the limiter is active.
    const blocked = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    t.app.ctx.db.prepare('DELETE FROM login_attempts').run();
    const after = await login(t.app, ADMIN_USERNAME, ADMIN_PASSWORD);
    expect(after).toBeTruthy();
  });

  it('logout revokes only the current session', async () => {
    const a = await login(t.app, ADMIN_USERNAME, ADMIN_PASSWORD);
    const b = await login(t.app, ADMIN_USERNAME, ADMIN_PASSWORD);
    const out = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: authHeaders(a) });
    expect(out.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(a) })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(b) })).statusCode).toBe(200);
  });

  it('changes the own password and signs out other sessions', async () => {
    const sessionA = await login(t.app, ADMIN_USERNAME, ADMIN_PASSWORD);
    const sessionB = await login(t.app, ADMIN_USERNAME, ADMIN_PASSWORD);

    const wrong = await t.app.inject({ method: 'POST', url: '/api/auth/password', headers: authHeaders(sessionA), payload: { currentPassword: 'NotThePassword1', newPassword: 'BrandNewPass456' } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe('WRONG_PASSWORD');

    const weak = await t.app.inject({ method: 'POST', url: '/api/auth/password', headers: authHeaders(sessionA), payload: { currentPassword: ADMIN_PASSWORD, newPassword: 'weak' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().code).toBe('WEAK_PASSWORD');

    const ok = await t.app.inject({ method: 'POST', url: '/api/auth/password', headers: authHeaders(sessionA), payload: { currentPassword: ADMIN_PASSWORD, newPassword: 'BrandNewPass456' } });
    expect(ok.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(sessionA) })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(sessionB) })).statusCode).toBe(401);

    const oldLogin = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await login(t.app, ADMIN_USERNAME, 'BrandNewPass456');
    expect(newLogin).toBeTruthy();
  });
});
