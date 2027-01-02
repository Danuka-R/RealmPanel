import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  USER_PASSWORD,
  authHeaders,
  createServer,
  createTestApp,
  createUser,
  login,
  multipartBody,
  power,
  setupAdmin,
  waitFor,
  waitForState,
  type TestApp,
} from './helpers.js';

interface ConsoleMessage {
  type: string;
  line?: string;
  message?: string;
  code?: string | number;
  status?: { state: string; players: string[] };
  lines?: string[];
}

function connectConsole(url: string): Promise<{ ws: WebSocket; messages: ConsoleMessage[]; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: ConsoleMessage[] = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString()) as ConsoleMessage));
    ws.on('error', (err) => reject(err));
    const closed = new Promise<number>((res) => ws.on('close', (code) => res(code)));
    ws.on('open', () => resolve({ ws, messages, closed }));
  });
}

const JAR = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('shared-access-test-jar')]);

describe('server access sharing', () => {
  let t: TestApp;
  let ownerToken: string;
  let ownerId: string;
  let adminToken: string;
  let adminId: string;
  let modToken: string;
  let modId: string;
  let outsiderToken: string;
  let outsiderId: string;
  let customUserToken: string;
  let customUserId: string;
  let serverId: string;

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, token: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  const grant = (token: string, userId: string, role: string) => req('POST', `/api/servers/${serverId}/access`, token, { userId, role });
  const updateGrant = (token: string, userId: string, role: string) => req('PATCH', `/api/servers/${serverId}/access/${userId}`, token, { role });
  const revokeGrant = (token: string, userId: string) => req('DELETE', `/api/servers/${serverId}/access/${userId}`, token);

  beforeAll(async () => {
    t = await createTestApp();
    const setup = await setupAdmin(t.app, 'owneruser');
    ownerId = setup.user.id;
    ownerToken = setup.token;

    const admin = await createUser(t.app, ownerToken, 'adminuser', USER_PASSWORD, 'admin');
    adminId = admin.id;
    adminToken = await login(t.app, 'adminuser', USER_PASSWORD);

    const mod = await createUser(t.app, ownerToken, 'arrow', USER_PASSWORD, 'moderator');
    modId = mod.id;
    modToken = await login(t.app, 'arrow', USER_PASSWORD);

    const outsider = await createUser(t.app, ownerToken, 'outsider', USER_PASSWORD, 'user');
    outsiderId = outsider.id;
    outsiderToken = await login(t.app, 'outsider', USER_PASSWORD);

    const customUser = await createUser(t.app, ownerToken, 'customuser', USER_PASSWORD, 'user');
    customUserId = customUser.id;
    customUserToken = await login(t.app, 'customuser', USER_PASSWORD);

    const created = await createServer(t.app, ownerToken, { name: 'Shared Paper', type: 'paper', mcVersion: '1.21.11' });
    serverId = created.id as string;
  });

  afterAll(async () => {
    await t.close();
  });

  it('shows the owner and shareable roles, and only the owner can manage access', async () => {
    const list = await req('GET', `/api/servers/${serverId}/access`, ownerToken);
    expect(list.statusCode, list.body).toBe(200);
    const data = list.json();
    expect(data.owner).toMatchObject({ id: ownerId, username: 'owneruser', role: 'owner' });
    expect(data.access[0]).toMatchObject({ userId: ownerId, isOwner: true, removable: false });
    expect(data.roles.map((r: { key: string }) => r.key)).toEqual(expect.arrayContaining(['moderator', 'helper', 'viewer']));
    expect(data.roles.map((r: { key: string }) => r.key)).not.toContain('owner');
    expect(data.roles.map((r: { key: string }) => r.key)).not.toContain('admin');
    expect(data.users.find((u: { id: string }) => u.id === modId)).toMatchObject({ username: 'arrow', hasAccess: false });

    // Users without an explicit grant do not even learn that the server or its access list exists.
    const modBefore = await req('GET', `/api/servers/${serverId}/access`, modToken);
    expect(modBefore.statusCode).toBe(404);
    expect(modBefore.json().code).toBe('NOT_FOUND');
    const adminBefore = await req('GET', `/api/servers/${serverId}/access`, adminToken);
    expect(adminBefore.statusCode).toBe(404);

    // Only built-in server roles or custom roles can be granted; Owner/Admin are panel roles.
    for (const role of ['owner', 'admin']) {
      const bad = await grant(ownerToken, modId, role);
      expect(bad.statusCode, `${role}: ${bad.body}`).toBe(400);
      expect(bad.json().code).toBe('INVALID_SHARE_ROLE');
    }
    const unknownRole = await grant(ownerToken, modId, 'wizard');
    expect(unknownRole.statusCode).toBe(400);
    expect(unknownRole.json().code).toBe('INVALID_ROLE');
    const unknownUser = await grant(ownerToken, 'no-such-user', 'moderator');
    expect(unknownUser.statusCode).toBe(404);
    const ownGrant = await grant(ownerToken, ownerId, 'moderator');
    expect(ownGrant.statusCode).toBe(400);
    expect(ownGrant.json().code).toBe('OWNER_PROTECTED');

    const granted = await grant(ownerToken, modId, 'moderator');
    expect(granted.statusCode, granted.body).toBe(201);
    expect(granted.json().access).toMatchObject({
      userId: modId,
      username: 'arrow',
      role: 'moderator',
      roleLabel: 'Moderator',
      isOwner: false,
      removable: true,
    });
    expect(granted.json().access.permissions).toContain('server.console');

    const duplicate = await grant(ownerToken, modId, 'helper');
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('ACCESS_EXISTS');

    // A shared user can use the server according to their grant but cannot manage its access list.
    const modList = await req('GET', `/api/servers/${serverId}/access`, modToken);
    expect(modList.statusCode).toBe(403);
    expect(modList.json().code).toBe('OWNER_ONLY');
    expect((await grant(modToken, outsiderId, 'viewer')).statusCode).toBe(403);
    expect((await updateGrant(modToken, modId, 'viewer')).statusCode).toBe(403);
    expect((await revokeGrant(modToken, modId)).statusCode).toBe(403);
    // Admins do not bypass ownership either.
    expect((await req('GET', `/api/servers/${serverId}/access`, adminToken)).statusCode).toBe(404);
    // Owner is protected from role changes, removal and privileged grant roles.
    const ownerUpdate = await updateGrant(ownerToken, ownerId, 'viewer');
    expect(ownerUpdate.statusCode).toBe(400);
    expect(ownerUpdate.json().code).toBe('OWNER_PROTECTED');
    const ownerRevoke = await revokeGrant(ownerToken, ownerId);
    expect(ownerRevoke.statusCode).toBe(400);
    expect(ownerRevoke.json().code).toBe('OWNER_PROTECTED');
    const promote = await updateGrant(ownerToken, modId, 'owner');
    expect(promote.statusCode).toBe(400);
    expect(promote.json().code).toBe('INVALID_SHARE_ROLE');
  });

  it('lists the shared server with its role and enforces the granted role on every route', async () => {
    const modServers = (await req('GET', '/api/servers', modToken)).json().servers as Array<Record<string, unknown>>;
    const shared = modServers.find((s) => s.id === serverId);
    expect(shared).toMatchObject({ id: serverId, shared: true, isOwner: false, role: 'moderator', roleLabel: 'Moderator' });
    expect(shared?.permissions as string[]).toContain('server.console');
    expect(shared?.permissions as string[]).not.toContain('server.delete');
    expect(shared?.permissions as string[]).not.toContain('server.addons.install');

    const detail = await req('GET', `/api/servers/${serverId}`, modToken);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().server).toMatchObject({ id: serverId, shared: true, role: 'moderator' });

    // Moderator permissions that work on the shared server.
    expect((await req('GET', `/api/servers/${serverId}/console`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${serverId}/files/read?path=server.properties`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${serverId}/players/manage`, modToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${serverId}/players/whitelist`, modToken, { player: 'Notch' })).statusCode).toBe(201);
    expect((await req('POST', `/api/servers/${serverId}/players/ban`, modToken, { player: 'Griefer', reason: 'test' })).statusCode).toBe(201);

    // Moderator permissions that are denied on the shared server.
    const uploadBody = multipartBody({}, [{ field: 'file', filename: 'test.jar', content: JAR }]);
    const upload = await t.app.inject({
      method: 'POST',
      url: `/api/servers/${serverId}/addons/upload`,
      headers: { ...authHeaders(modToken), ...uploadBody.headers },
      payload: uploadBody.payload,
    });
    expect(upload.statusCode, upload.body).toBe(403);
    expect(upload.json()).toMatchObject({ code: 'PERMISSION_DENIED', details: { permission: 'server.addons.install' } });

    const modrinthInstall = await req('POST', `/api/servers/${serverId}/modrinth/install`, modToken, { projectId: 'luckperms' });
    expect(modrinthInstall.statusCode).toBe(403);
    expect(modrinthInstall.json().details.permission).toBe('server.addons.install');

    const del = await req('DELETE', `/api/servers/${serverId}`, modToken);
    expect(del.statusCode).toBe(403);
    expect(del.json().details.permission).toBe('server.delete');
    expect(t.app.ctx.servers.getServerRow(serverId)).toBeTruthy();

    // Moderator has no panel-wide permissions.
    expect((await req('GET', '/api/users', modToken)).statusCode).toBe(403);
    expect((await req('PUT', '/api/settings', modToken, { panelPort: 4100 })).statusCode).toBe(403);

    // Shared moderator can start the server.
    const start = await power(t.app, modToken, serverId, 'start');
    expect(start.statusCode, start.body).toBe(200);
    await waitForState(t.app, modToken, serverId, 'online');
    expect((await req('POST', `/api/servers/${serverId}/players/kick`, modToken, { player: 'Notch', reason: 'test' })).statusCode).toBe(200);

    // Users without a grant, including panel admins, still get 404.
    for (const token of [outsiderToken, adminToken]) {
      expect((await req('GET', `/api/servers/${serverId}`, token)).statusCode).toBe(404);
      expect((await req('GET', `/api/servers/${serverId}/files/read?path=server.properties`, token)).statusCode).toBe(404);
    }
    const outsiderServers = (await req('GET', '/api/servers', outsiderToken)).json().servers as Array<{ id: string }>;
    expect(outsiderServers.some((s) => s.id === serverId)).toBe(false);
    const adminServers = (await req('GET', '/api/servers', adminToken)).json().servers as Array<{ id: string }>;
    expect(adminServers.some((s) => s.id === serverId)).toBe(false);

    // Admin Panel users show accessible total (owned + shared).
    const users = (await req('GET', '/api/users', ownerToken)).json().users as Array<Record<string, unknown>>;
    expect(users.find((u) => u.id === modId)).toMatchObject({
      username: 'arrow',
      serverCount: 1,
      accessibleServerCount: 1,
      ownedServerCount: 0,
      sharedServerCount: 1,
    });
    expect(users.find((u) => u.id === ownerId)).toMatchObject({
      serverCount: 1,
      accessibleServerCount: 1,
      ownedServerCount: 1,
      sharedServerCount: 0,
    });
    expect(users.find((u) => u.id === outsiderId)).toMatchObject({ serverCount: 0, sharedServerCount: 0 });
    expect(users.find((u) => u.id === adminId)).toMatchObject({ serverCount: 0, sharedServerCount: 0 });
  });

  it('applies role changes and revocations immediately, including on an open console WebSocket', async () => {
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const url = `ws://127.0.0.1:${port}/api/ws/servers/${serverId}?token=${encodeURIComponent(modToken)}`;

    const live = await connectConsole(url);
    await waitFor(() => live.messages.find((m) => m.type === 'init'));
    expect(live.messages.find((m) => m.type === 'init')?.status?.state).toBe('online');
    live.ws.send(JSON.stringify({ type: 'command', command: 'say shared-ws-works' }));
    await waitFor(() => live.messages.find((m) => m.type === 'log' && m.line?.includes('[Server] shared-ws-works')));

    // Downgrade the grant to Viewer: the next message is denied without reconnecting.
    const downgrade = await updateGrant(ownerToken, modId, 'viewer');
    expect(downgrade.statusCode, downgrade.body).toBe(200);
    expect(downgrade.json().access).toMatchObject({ role: 'viewer', roleLabel: 'Viewer' });
    live.ws.send(JSON.stringify({ type: 'command', command: 'say shared-ws-denied' }));
    const denied = await waitFor(() => live.messages.find((m) => m.type === 'error' && m.code === 'PERMISSION_DENIED' && m.message?.includes('console')));
    expect(denied.message).toMatch(/does not allow sending console commands/i);
    await new Promise((r) => setTimeout(r, 120));
    expect(t.app.ctx.servers.getConsoleBuffer(serverId, 400).some((l) => l.includes('shared-ws-denied'))).toBe(false);
    expect((await req('POST', `/api/servers/${serverId}/console`, modToken, { command: 'say http-denied' })).statusCode).toBe(403);
    expect((await req('PUT', `/api/servers/${serverId}/files/write`, modToken, { path: 'x.txt', content: 'nope' })).statusCode).toBe(403);
    expect((await req('GET', `/api/servers/${serverId}/files/read?path=server.properties`, modToken)).statusCode).toBe(200);

    // Restore Moderator: the same connection can send commands again.
    const restore = await updateGrant(ownerToken, modId, 'moderator');
    expect(restore.statusCode, restore.body).toBe(200);
    live.ws.send(JSON.stringify({ type: 'command', command: 'say shared-ws-restored' }));
    await waitFor(() => live.messages.find((m) => m.type === 'log' && m.line?.includes('[Server] shared-ws-restored')));

    // Revoke access: HTTP immediately returns 404, the open WebSocket is closed with 4404.
    const revoke = await revokeGrant(ownerToken, modId);
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect(revoke.json()).toEqual({ ok: true });
    expect(t.app.ctx.db.prepare('SELECT id FROM server_access WHERE server_id = ? AND user_id = ?').get(serverId, modId)).toBeUndefined();
    expect((await req('GET', `/api/servers/${serverId}`, modToken)).statusCode).toBe(404);
    expect((await req('GET', `/api/servers/${serverId}/files/read?path=server.properties`, modToken)).statusCode).toBe(404);
    const modServers = (await req('GET', '/api/servers', modToken)).json().servers as Array<{ id: string }>;
    expect(modServers.some((s) => s.id === serverId)).toBe(false);

    live.ws.send(JSON.stringify({ type: 'command', command: 'say shared-ws-after-revoke' }));
    await waitFor(() => live.messages.find((m) => m.type === 'error' && m.code === 'NOT_FOUND'));
    expect(await live.closed).toBe(4404);
    await new Promise((r) => setTimeout(r, 120));
    expect(t.app.ctx.servers.getConsoleBuffer(serverId, 400).some((l) => l.includes('shared-ws-after-revoke'))).toBe(false);

    const reconnect = await connectConsole(url);
    expect(await reconnect.closed).toBe(4404);

    // Grant/update/revoke are recorded in the audit log under the access group.
    const auditRes = await req('GET', '/api/audit?group=access&limit=100', ownerToken);
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().groups).toContain('access');
    const entries = auditRes.json().entries as Array<{ action: string; server_id: string; details: string }>;
    const actions = entries.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['access.grant', 'access.update', 'access.revoke']));
    expect(entries.every((e) => e.action.startsWith('access.'))).toBe(true);
    expect(entries.some((e) => e.action === 'access.grant' && e.server_id === serverId && e.details.includes('arrow') && e.details.includes('Moderator'))).toBe(true);
    expect(entries.some((e) => e.action === 'access.update' && e.details.includes('Viewer'))).toBe(true);
    expect(entries.some((e) => e.action === 'access.revoke' && e.server_id === serverId && e.details.includes('arrow'))).toBe(true);

    await power(t.app, ownerToken, serverId, 'stop');
  });

  it('supports custom role grants and blocks deleting a custom role while it is shared', async () => {
    const roleRes = await req('POST', '/api/roles', ownerToken, {
      name: 'Shared Console Only',
      description: 'Read files and use the console',
      permissions: ['server.view', 'server.console', 'server.files.read'],
    });
    expect(roleRes.statusCode, roleRes.body).toBe(201);
    const role = roleRes.json().role as { id: string; key: string; name: string };
    expect(role.key).toBeTruthy();

    const granted = await grant(ownerToken, customUserId, role.key);
    expect(granted.statusCode, granted.body).toBe(201);
    expect(granted.json().access).toMatchObject({ username: 'customuser', role: role.key, roleLabel: 'Shared Console Only' });
    expect(granted.json().access.permissions).toEqual(['server.view', 'server.console', 'server.files.read']);

    expect((await req('GET', `/api/servers/${serverId}`, customUserToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${serverId}/console`, customUserToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${serverId}/files/read?path=server.properties`, customUserToken)).statusCode).toBe(200);
    expect((await req('PUT', `/api/servers/${serverId}/files/write`, customUserToken, { path: 'x.txt', content: 'nope' })).statusCode).toBe(403);
    expect((await req('POST', `/api/servers/${serverId}/power`, customUserToken, { action: 'start' })).statusCode).toBe(403);
    expect((await req('DELETE', `/api/servers/${serverId}`, customUserToken)).statusCode).toBe(403);

    const customServers = (await req('GET', '/api/servers', customUserToken)).json().servers as Array<Record<string, unknown>>;
    expect(customServers.find((s) => s.id === serverId)).toMatchObject({
      shared: true,
      role: role.key,
      roleLabel: 'Shared Console Only',
    });

    const auditRes = await req('GET', `/api/servers/${serverId}/access`, ownerToken);
    expect(auditRes.json().roles.map((r: { key: string }) => r.key)).toContain(role.key);

    const deleteInUse = await req('DELETE', `/api/roles/${role.id}`, ownerToken);
    expect(deleteInUse.statusCode).toBe(409);
    expect(deleteInUse.json().code).toBe('ROLE_IN_USE');

    const revoke = await revokeGrant(ownerToken, customUserId);
    expect(revoke.statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${serverId}`, customUserToken)).statusCode).toBe(404);
    const deleteUnused = await req('DELETE', `/api/roles/${role.id}`, ownerToken);
    expect(deleteUnused.statusCode).toBe(200);
  });
});
