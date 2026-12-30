import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  USER_PASSWORD,
  authHeaders,
  createServer,
  createTestApp,
  createUser,
  login,
  setupAdmin,
  type TestApp,
} from './helpers.js';

describe('multi-user isolation', () => {
  let t: TestApp;
  let adminToken: string;
  let bobToken: string;
  let bobId: string;
  let adminServerId: string;
  let bobServerId: string;

  beforeAll(async () => {
    t = await createTestApp();
    adminToken = (await setupAdmin(t.app)).token;
    bobId = (await createUser(t.app, adminToken, 'bob', USER_PASSWORD, 'user')).id;
    bobToken = await login(t.app, 'bob', USER_PASSWORD);
    adminServerId = (await createServer(t.app, adminToken, { name: 'Admin Paper', type: 'paper', mcVersion: '1.21.11' })).id as string;
    bobServerId = (await createServer(t.app, bobToken, { name: 'Bob Vanilla', type: 'vanilla', mcVersion: '1.20.4', ramMb: 1024 })).id as string;
  });

  afterAll(async () => {
    await t.close();
  });

  it('lists only the servers owned by the signed-in user', async () => {
    const adminList = (await t.app.inject({ method: 'GET', url: '/api/servers', headers: authHeaders(adminToken) })).json().servers as Array<{ id: string }>;
    const bobList = (await t.app.inject({ method: 'GET', url: '/api/servers', headers: authHeaders(bobToken) })).json().servers as Array<{ id: string }>;
    expect(adminList.map((s) => s.id)).toEqual([adminServerId]);
    expect(bobList.map((s) => s.id)).toEqual([bobServerId]);
  });

  it('never lets one user touch another user\'s server through any server API', async () => {
    const s = adminServerId;
    const requests: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: `/api/servers/${s}` },
      { method: 'PATCH', url: `/api/servers/${s}`, payload: { name: 'Hijacked' } },
      { method: 'DELETE', url: `/api/servers/${s}` },
      { method: 'POST', url: `/api/servers/${s}/power`, payload: { action: 'start' } },
      { method: 'POST', url: `/api/servers/${s}/power`, payload: { action: 'kill' } },
      { method: 'POST', url: `/api/servers/${s}/retry-install` },
      { method: 'GET', url: `/api/servers/${s}/status` },
      { method: 'GET', url: `/api/servers/${s}/console` },
      { method: 'POST', url: `/api/servers/${s}/console`, payload: { command: 'stop' } },
      { method: 'GET', url: `/api/servers/${s}/properties` },
      { method: 'PUT', url: `/api/servers/${s}/properties`, payload: { updates: { motd: 'pwned' } } },
      { method: 'GET', url: `/api/servers/${s}/players` },
      { method: 'POST', url: `/api/servers/${s}/players/action`, payload: { action: 'ban', player: 'Steve' } },
      { method: 'POST', url: `/api/servers/${s}/change-version`, payload: { type: 'paper', mcVersion: '1.20.4' } },
      { method: 'GET', url: `/api/servers/${s}/tasks` },
      { method: 'POST', url: `/api/servers/${s}/tasks`, payload: { type: 'restart', scheduleKind: 'daily', atTime: '04:00' } },
      { method: 'GET', url: `/api/servers/${s}/files?path=` },
      { method: 'GET', url: `/api/servers/${s}/files/read?path=server.properties` },
      { method: 'PUT', url: `/api/servers/${s}/files/write`, payload: { path: 'server.properties', content: 'hacked' } },
      { method: 'GET', url: `/api/servers/${s}/files/download?path=server.properties` },
      { method: 'POST', url: `/api/servers/${s}/files/mkdir`, payload: { path: '', name: 'hacked' } },
      { method: 'GET', url: `/api/servers/${s}/backups` },
      { method: 'POST', url: `/api/servers/${s}/backups`, payload: { kind: 'full' } },
      { method: 'POST', url: `/api/servers/${s}/backups/does-not-exist/restore` },
      { method: 'GET', url: `/api/servers/${s}/backups/does-not-exist/download` },
      { method: 'GET', url: `/api/servers/${s}/addons` },
      { method: 'POST', url: `/api/servers/${s}/addons/upload` },
      { method: 'GET', url: `/api/servers/${s}/modrinth/search?query=sodium` },
      { method: 'POST', url: `/api/servers/${s}/modrinth/resolve`, payload: { projectId: 'luckperms' } },
      { method: 'POST', url: `/api/servers/${s}/modrinth/install`, payload: { projectId: 'luckperms' } },
    ];
    for (const r of requests) {
      const res = await t.app.inject({ method: r.method, url: r.url, headers: authHeaders(bobToken), payload: r.payload as never });
      expect(res.statusCode, `${r.method} ${r.url} -> ${res.body}`).toBe(404);
      expect(res.json().code, `${r.method} ${r.url}`).toBe('NOT_FOUND');
    }
    // Nothing was changed by the attempts above.
    const row = t.app.ctx.servers.getServerRow(adminServerId)!;
    expect(row.name).toBe('Admin Paper');
    expect(row.install_state).toBe('ready');
    expect(row.container_id).toBeTruthy();
  });

  it('applies strict isolation to administrators as well (admins do not get other users\' servers)', async () => {
    // Bob creates a backup and a file marker in his own server.
    const fileWrite = await t.app.inject({ method: 'PUT', url: `/api/servers/${bobServerId}/files/write`, headers: authHeaders(bobToken), payload: { path: 'bob-secret.txt', content: 'only bob' } });
    expect(fileWrite.statusCode).toBe(200);
    const backupRes = await t.app.inject({ method: 'POST', url: `/api/servers/${bobServerId}/backups`, headers: authHeaders(bobToken), payload: { kind: 'full' } });
    expect(backupRes.statusCode).toBe(201);
    const backupId = backupRes.json().backup.id as string;

    const adminAttempts: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: `/api/servers/${bobServerId}` },
      { method: 'GET', url: `/api/servers/${bobServerId}/files/read?path=bob-secret.txt` },
      { method: 'GET', url: `/api/servers/${bobServerId}/files/download?path=bob-secret.txt` },
      { method: 'GET', url: `/api/servers/${bobServerId}/backups/${backupId}/download` },
      { method: 'POST', url: `/api/servers/${bobServerId}/backups/${backupId}/restore` },
      { method: 'DELETE', url: `/api/servers/${bobServerId}` },
      { method: 'POST', url: `/api/servers/${bobServerId}/power`, payload: { action: 'start' } },
    ];
    for (const r of adminAttempts) {
      const res = await t.app.inject({ method: r.method, url: r.url, headers: authHeaders(adminToken), payload: r.payload as never });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(404);
    }

    // Bob's own data is untouched.
    const own = await t.app.inject({ method: 'GET', url: `/api/servers/${bobServerId}/files/read?path=bob-secret.txt`, headers: authHeaders(bobToken) });
    expect(own.statusCode).toBe(200);
    expect(own.json().content).toBe('only bob');
    expect(t.app.ctx.servers.getServerRow(bobServerId)?.user_id).toBe(bobId);
  });

  it('separates server folders on disk', async () => {
    const adminDir = t.app.ctx.servers.serverDir(adminServerId);
    const bobDir = t.app.ctx.servers.serverDir(bobServerId);
    expect(adminDir).not.toBe(bobDir);
    expect(path.dirname(adminDir)).toBe(path.dirname(bobDir));

    fs.writeFileSync(path.join(adminDir, 'admin-only.txt'), 'top secret', 'utf8');
    // Even with knowledge of the other folder name, the file manager stays inside the caller's folder.
    for (const probe of [`../${adminServerId}/admin-only.txt`, `..\\${adminServerId}\\admin-only.txt`, path.join(adminDir, 'admin-only.txt'), `/servers/${adminServerId}/admin-only.txt`]) {
      const res = await t.app.inject({ method: 'GET', url: `/api/servers/${bobServerId}/files/read?path=${encodeURIComponent(probe)}`, headers: authHeaders(bobToken) });
      expect(res.statusCode, probe).toBe(400);
    }
    const list = await t.app.inject({ method: 'GET', url: `/api/servers/${bobServerId}/files?path=..`, headers: authHeaders(bobToken) });
    expect(list.statusCode).toBe(400);
  });

  it('restricts user management, panel settings, audit log, stats and Google Drive to administrators', async () => {
    const calls: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: '/api/users' },
      { method: 'POST', url: '/api/users', payload: { username: 'eve', password: 'EvePassword123', role: 'admin' } },
      { method: 'PATCH', url: `/api/users/${bobId}`, payload: { role: 'admin' } },
      { method: 'GET', url: '/api/settings' },
      { method: 'PUT', url: '/api/settings', payload: { panelPort: 4000 } },
      { method: 'GET', url: '/api/system/stats' },
      { method: 'GET', url: '/api/audit' },
      { method: 'GET', url: '/api/drive/status' },
      { method: 'PUT', url: '/api/drive/config', payload: { clientId: '1234-abcd.apps.googleusercontent.com', clientSecret: 'GOCSPX-secretsecret' } },
      { method: 'GET', url: '/api/drive/auth-url' },
      { method: 'DELETE', url: '/api/drive/connection' },
    ];
    for (const c of calls) {
      const res = await t.app.inject({ method: c.method, url: c.url, headers: authHeaders(bobToken), payload: c.payload as never });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(403);
    }
    // The user could not promote themselves.
    const bob = t.app.ctx.auth.getUser(bobId)!;
    expect(bob.role).toBe('user');
    // Admin can use the admin endpoints.
    expect((await t.app.inject({ method: 'GET', url: '/api/users', headers: authHeaders(adminToken) })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/audit', headers: authHeaders(adminToken) })).statusCode).toBe(200);
  });

  it('validates administrator rules for user accounts', async () => {
    const adminId = t.app.ctx.db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string };
    const selfDelete = await t.app.inject({ method: 'DELETE', url: `/api/users/${adminId.id}`, headers: authHeaders(adminToken) });
    expect(selfDelete.statusCode).toBe(400);
    expect(selfDelete.json().code).toBe('SELF_DELETE');

    const lastAdminDemote = await t.app.inject({ method: 'PATCH', url: `/api/users/${adminId.id}`, headers: authHeaders(adminToken), payload: { role: 'user' } });
    expect(lastAdminDemote.statusCode).toBe(409);
    expect(lastAdminDemote.json().code).toBe('LAST_ADMIN');

    const dup = await t.app.inject({ method: 'POST', url: '/api/users', headers: authHeaders(adminToken), payload: { username: 'BOB', password: 'AnotherPass123', role: 'user' } });
    expect(dup.statusCode).toBe(409);

    // Password reset revokes the target's sessions.
    const reset = await t.app.inject({ method: 'PATCH', url: `/api/users/${bobId}`, headers: authHeaders(adminToken), payload: { password: 'ResetPass9876' } });
    expect(reset.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(bobToken) })).statusCode).toBe(401);
    bobToken = await login(t.app, 'bob', 'ResetPass9876');

    // Deleting a user removes their servers and files, but not the admin's.
    const del = await t.app.inject({ method: 'DELETE', url: `/api/users/${bobId}`, headers: authHeaders(adminToken) });
    expect(del.statusCode).toBe(200);
    expect(del.json().deletedServers).toBe(1);
    expect(t.app.ctx.servers.getServerRow(bobServerId)).toBeUndefined();
    expect(fs.existsSync(t.app.ctx.servers.serverDir(bobServerId))).toBe(false);
    expect(t.app.ctx.servers.getServerRow(adminServerId)).toBeTruthy();
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders(bobToken) })).statusCode).toBe(401);
  });
});
