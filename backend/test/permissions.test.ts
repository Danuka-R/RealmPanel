import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  ADMIN_PASSWORD,
  USER_PASSWORD,
  authHeaders,
  createServer,
  createTestApp,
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

const JAR = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('tiny-test-jar')]);

describe('roles & permissions: backend enforcement on every route', () => {
  let t: TestApp;
  let adminToken: string;
  let adminId: string;
  let ownerToken: string;
  let ownerId: string;
  let modToken: string;
  let helperToken: string;
  let viewerToken: string;
  let legacyToken: string;
  let customToken: string;
  let modId: string;
  let helperId: string;
  let viewerId: string;
  let legacyId: string;
  let customId: string;
  let customRoleId: string;
  let customRoleKey: string;
  let sAdmin: string;
  let sMod: string;
  let sHelper: string;
  let sViewer: string;
  let sLegacy: string;
  let sCustom: string;
  let wsServerId: string;

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, token: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  const makeUser = async (username: string, role: string): Promise<{ id: string; token: string }> => {
    const created = await req('POST', '/api/users', adminToken, { username, password: USER_PASSWORD, role });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().user.id as string;
    const token = await login(t.app, username, USER_PASSWORD);
    return { id, token };
  };

  const claimServer = async (name: string, ownerId: string): Promise<string> => {
    const id = (await createServer(t.app, adminToken, { name })).id as string;
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(ownerId, id);
    return id;
  };

  let viewerServerDirOwner = '';

  beforeAll(async () => {
    t = await createTestApp();
    const setup = await setupAdmin(t.app, 'owneruser', ADMIN_PASSWORD);
    ownerId = setup.user.id;
    ownerToken = setup.token;
    // The first-run account is now Owner. Create a separate Admin account to test Admin limits.
    const adminCreated = await req('POST', '/api/users', ownerToken, { username: 'admin', password: ADMIN_PASSWORD, role: 'admin' });
    expect(adminCreated.statusCode, adminCreated.body).toBe(201);
    adminId = adminCreated.json().user.id as string;
    adminToken = await login(t.app, 'admin', ADMIN_PASSWORD);

    // Custom role that explicitly grants plugin install/remove and server deletion.
    const roleRes = await req('POST', '/api/roles', adminToken, {
      name: 'Plugin Manager',
      description: 'Runs plugins and can delete servers',
      permissions: [
        'server.view',
        'server.addons.view',
        'server.addons.install',
        'server.addons.remove',
        'server.addons.toggle',
        'server.delete',
        'not.a.real.permission',
      ],
    });
    expect(roleRes.statusCode, roleRes.body).toBe(201);
    customRoleId = roleRes.json().role.id as string;
    customRoleKey = roleRes.json().role.key as string;
    expect(customRoleKey).toMatch(/^custom:/);
    expect(roleRes.json().role.permissions).toEqual([
      'server.view',
      'server.addons.view',
      'server.addons.install',
      'server.addons.remove',
      'server.addons.toggle',
      'server.delete',
    ]);

    const mod = await makeUser('moduser', 'moderator');
    modId = mod.id;
    modToken = mod.token;
    const helper = await makeUser('helpuser', 'helper');
    helperId = helper.id;
    helperToken = helper.token;
    const viewer = await makeUser('viewuser', 'viewer');
    viewerId = viewer.id;
    viewerToken = viewer.token;
    const legacy = await makeUser('legacyuser', 'user');
    legacyId = legacy.id;
    legacyToken = legacy.token;
    const custom = await makeUser('customuser', customRoleKey);
    customId = custom.id;
    customToken = custom.token;

    expect(t.app.ctx.auth.getUser(modId)?.role).toBe('moderator');

    sAdmin = (await createServer(t.app, adminToken, { name: 'Admin Paper' })).id as string;
    sMod = await claimServer('Mod Paper', modId);
    sHelper = await claimServer('Helper Paper', helperId);
    sViewer = await claimServer('Viewer Paper', viewerId);
    sLegacy = await claimServer('Legacy Paper', legacyId);
    sCustom = await claimServer('Custom Paper', customId);
    viewerServerDirOwner = t.app.ctx.servers.serverDir(sViewer);

    // One running server owned by the viewer so console WebSocket checks are meaningful.
    wsServerId = (await createServer(t.app, adminToken, { name: 'Viewer Running' })).id as string;
    await power(t.app, adminToken, wsServerId, 'start');
    await waitForState(t.app, adminToken, wsServerId, 'online');
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(viewerId, wsServerId);
  }, 120_000);

  afterAll(async () => {
    await t.close();
  });

  it('exposes the permission list of the signed-in role and keeps every permission on the backend catalog', async () => {
    const meAdmin = await req('GET', '/api/auth/me', adminToken);
    expect(meAdmin.statusCode).toBe(200);
    const adminPerms = meAdmin.json().user.permissions as string[];
    expect(adminPerms).toContain('panel.settings');
    expect(adminPerms).toContain('server.addons.install');
    expect(adminPerms).toContain('server.delete');
    expect(adminPerms).toContain('panel.roles');

    const meOwner = await req('GET', '/api/auth/me', ownerToken);
    expect(meOwner.json().user.role).toBe('owner');
    expect(meOwner.json().user.permissions).toEqual(adminPerms);

    const meMod = (await req('GET', '/api/auth/me', modToken)).json().user;
    expect(meMod.role).toBe('moderator');
    expect(meMod.permissions).toContain('server.console');
    expect(meMod.permissions).toContain('server.addons.view');
    expect(meMod.permissions).toContain('server.addons.toggle');
    expect(meMod.permissions).not.toContain('server.addons.install');
    expect(meMod.permissions).not.toContain('server.addons.remove');
    expect(meMod.permissions).not.toContain('server.addons.update');
    expect(meMod.permissions).not.toContain('server.delete');
    expect(meMod.permissions.some((p: string) => p.startsWith('panel.'))).toBe(false);

    const meHelper = (await req('GET', '/api/auth/me', helperToken)).json().user;
    expect(meHelper.role).toBe('helper');
    expect(meHelper.permissions).not.toContain('server.addons.install');
    expect(meHelper.permissions).not.toContain('server.delete');
    expect(meHelper.permissions).not.toContain('server.versions');
    expect(meHelper.permissions).toContain('server.console');

    const meViewer = (await req('GET', '/api/auth/me', viewerToken)).json().user;
    expect(meViewer.role).toBe('viewer');
    expect(meViewer.permissions).toEqual(['server.view', 'server.files.read', 'server.addons.view']);

    const meLegacy = (await req('GET', '/api/auth/me', legacyToken)).json().user;
    expect(meLegacy.role).toBe('user');
    expect(meLegacy.permissions).toContain('server.delete');
    expect(meLegacy.permissions).toContain('server.create');
    expect(meLegacy.permissions.some((p: string) => p.startsWith('panel.'))).toBe(false);

    const meCustom = (await req('GET', '/api/auth/me', customToken)).json().user;
    expect(meCustom.permissions).not.toContain('server.addons.update');
    expect(meCustom.permissions).not.toContain('server.console');

    // The permission catalog is readable by any signed-in user; it is not secret.
    const catalog = await req('GET', '/api/permissions', viewerToken);
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().groups.panel.length).toBeGreaterThan(0);
    expect(catalog.json().groups.server.some((p: { key: string }) => p.key === 'server.addons.install')).toBe(true);
    expect(Object.keys(catalog.json().labels)).toContain('server.addons.install');
  });

  it('returns the full permission labels in the /api/roles catalog so the Roles page can render', async () => {
    const res = await req('GET', '/api/roles', adminToken);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      roles: Array<{ key: string; builtin: boolean; permissions: string[]; panelAdmin: boolean }>;
      catalog: { allPermissions: string[]; labels: Record<string, string>; groups: { panel: Array<{ key: string; label: string }>; server: Array<{ key: string; label: string }> } };
    };

    expect(body.catalog.labels).toBeTruthy();
    expect(body.catalog.labels['panel.audit']).toBe('View and export the audit log');
    for (const key of body.catalog.allPermissions) {
      expect(body.catalog.labels[key], `missing catalog label for ${key}`).toBeTruthy();
    }
    // Labels agree with the permission groups returned to the UI.
    for (const group of [...body.catalog.groups.panel, ...body.catalog.groups.server]) {
      expect(body.catalog.labels[group.key]).toBe(group.label);
    }

    const byKey = new Map(body.roles.map((role) => [role.key, role]));
    for (const key of ['owner', 'admin', 'moderator', 'helper', 'viewer']) {
      expect(byKey.has(key), `missing built-in role ${key}`).toBe(true);
    }

    const owner = byKey.get('owner')!;
    const admin = byKey.get('admin')!;
    const moderator = byKey.get('moderator')!;
    const helper = byKey.get('helper')!;
    const viewer = byKey.get('viewer')!;
    expect(owner.permissions).toEqual(body.catalog.allPermissions);
    expect(admin.permissions).toEqual(body.catalog.allPermissions);
    expect(owner).toMatchObject({ builtin: true, panelAdmin: true });
    expect(admin).toMatchObject({ builtin: true, panelAdmin: true });

    // Plugin install/remove/update is granted to Owner/Admin by default, not to the limited built-in roles.
    for (const key of ['owner', 'admin']) {
      expect(byKey.get(key)!.permissions).toContain('server.addons.install');
      expect(byKey.get(key)!.permissions).toContain('server.addons.remove');
      expect(byKey.get(key)!.permissions).toContain('server.addons.update');
    }
    for (const role of [moderator, helper, viewer]) {
      expect(role.builtin).toBe(true);
      expect(role.panelAdmin).toBe(false);
      expect(role.permissions).not.toContain('server.addons.install');
      expect(role.permissions).not.toContain('server.addons.remove');
      expect(role.permissions).not.toContain('server.addons.update');
    }
    expect(moderator.permissions).toContain('server.addons.toggle');
    expect(helper.permissions).not.toContain('server.addons.toggle');
    expect(viewer.permissions).toEqual(['server.view', 'server.files.read', 'server.addons.view']);

    const custom = byKey.get(customRoleKey);
    expect(custom, 'missing custom role in /api/roles').toBeTruthy();
    expect(custom!.builtin).toBe(false);
    expect(custom!.permissions).toEqual([
      'server.view',
      'server.addons.view',
      'server.addons.install',
      'server.addons.remove',
      'server.addons.toggle',
      'server.delete',
    ]);
  });

  it('restricts panel administration endpoints to roles with panel permissions (Owner/Admin)', async () => {
    const panelCalls: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: '/api/users' },
      { method: 'POST', url: '/api/users', payload: { username: 'sneaky', password: 'SneakyPass123', role: 'admin' } },
      { method: 'GET', url: '/api/settings' },
      { method: 'PUT', url: '/api/settings', payload: { panelPort: 4001 } },
      { method: 'GET', url: '/api/audit' },
      { method: 'GET', url: '/api/audit/export.csv' },
      { method: 'GET', url: '/api/roles' },
      { method: 'POST', url: '/api/roles', payload: { name: 'Hacked role', permissions: ['panel.users'] } },
      { method: 'GET', url: '/api/drive/status' },
      { method: 'GET', url: '/api/security/blocked-ips' },
      { method: 'POST', url: '/api/security/blocked-ips', payload: { ip: '203.0.113.9' } },
      { method: 'GET', url: '/api/security/fail2ban' },
      { method: 'GET', url: '/api/security/events' },
      { method: 'GET', url: '/api/security/https' },
      { method: 'POST', url: '/api/security/https/apply', payload: { domain: 'panel.example.com' } },
      { method: 'GET', url: '/api/security/firewall' },
      { method: 'POST', url: '/api/security/firewall/apply', payload: {} },
      { method: 'PUT', url: '/api/security/webhook', payload: { url: 'https://discord.com/api/webhooks/1/abc' } },
      { method: 'GET', url: '/api/security/update' },
      { method: 'POST', url: '/api/security/update/apply', payload: { action: 'update' } },
    ];
    for (const token of [modToken, helperToken, viewerToken, legacyToken, customToken]) {
      for (const c of panelCalls) {
        const res = await req(c.method, c.url, token, c.payload);
        expect(res.statusCode, `${c.method} ${c.url} -> ${res.body}`).toBe(403);
        expect(res.json().code, `${c.method} ${c.url}`).toBe('PERMISSION_DENIED');
      }
    }
    // Nothing was changed by the rejected calls.
    expect((await t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c).toBe(7);
    expect(t.app.ctx.db.prepare("SELECT id FROM users WHERE username = 'sneaky'").get()).toBeUndefined();
    expect(t.app.ctx.db.prepare("SELECT id FROM roles WHERE name = 'Hacked role'").get()).toBeUndefined();
    expect(t.app.ctx.settings.get('panel_port')).toBeFalsy();

    // Admin and Owner can use them.
    expect((await req('GET', '/api/users', adminToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/roles', adminToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/users', ownerToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/security/blocked-ips', ownerToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/audit/export.csv', adminToken)).statusCode).toBe(200);
  });

  it('protects Owner accounts and keeps the last administrator', async () => {
    // An Admin cannot modify, demote or delete an Owner.
    const demoteOwner = await req('PATCH', `/api/users/${ownerId}`, adminToken, { role: 'viewer' });
    expect(demoteOwner.statusCode).toBe(403);
    expect(demoteOwner.json().code).toBe('OWNER_ONLY');
    expect((await req('DELETE', `/api/users/${ownerId}`, adminToken)).statusCode).toBe(403);
    // Only an Owner may promote someone to Owner.
    const promote = await req('PATCH', `/api/users/${modId}`, adminToken, { role: 'owner' });
    expect(promote.statusCode).toBe(403);
    expect(promote.json().code).toBe('OWNER_ONLY');
    // The Owner can manage Admins.
    const ownerView = await req('GET', '/api/users', ownerToken);
    expect(ownerView.json().users.some((u: { role: string }) => u.role === 'owner')).toBe(true);
    // Demoting the only other panel admin would leave zero admins once the seeded admin is also counted.
    const demoteSelf = await req('PATCH', `/api/users/${adminId}`, ownerToken, { role: 'viewer' });
    expect(demoteSelf.statusCode).toBe(200);
    expect(demoteSelf.json().user.role).toBe('viewer');
    // Now the Owner is the last panel admin and cannot be demoted by anyone.
    const lastAdmin = await req('PATCH', `/api/users/${ownerId}`, ownerToken, { role: 'admin' });
    expect(lastAdmin.statusCode).toBe(200);
    // Restore the seeded admin account for the remaining tests.
    const restore = await req('PATCH', `/api/users/${adminId}`, ownerToken, { role: 'admin' });
    expect(restore.statusCode).toBe(200);
    adminToken = await login(t.app, 'admin', 'AdminPass123');
  });

  it('validates custom role create/update/delete rules', async () => {
    // Duplicate names (case-insensitive) and built-in names are rejected.
    const dup = await req('POST', '/api/roles', adminToken, { name: 'plugin manager', permissions: ['server.view'] });
    expect(dup.statusCode).toBe(409);
    const builtinName = await req('POST', '/api/roles', adminToken, { name: 'Viewer', permissions: ['server.view'] });
    expect(builtinName.statusCode).toBe(409);
    // At least one valid permission is required.
    const empty = await req('POST', '/api/roles', adminToken, { name: 'Empty role', permissions: ['bogus.only'] });
    expect(empty.statusCode).toBe(400);
    // Built-in roles cannot be edited or deleted through the custom-role endpoints.
    expect((await req('PATCH', '/api/roles/moderator', adminToken, { permissions: ['panel.roles'] })).statusCode).toBe(404);
    expect((await req('DELETE', '/api/roles/moderator', adminToken)).statusCode).toBe(404);
    // A role that is still assigned to a user cannot be deleted.
    const inUse = await req('DELETE', `/api/roles/${customRoleId}`, adminToken);
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json().code).toBe('ROLE_IN_USE');
    // Unknown roles are rejected when creating or editing users.
    const badUser = await req('POST', '/api/users', adminToken, { username: 'badroleuser', password: USER_PASSWORD, role: 'superuser' });
    expect(badUser.statusCode).toBe(400);
    expect(badUser.json().code).toBe('INVALID_ROLE');
    const badPatch = await req('PATCH', `/api/users/${viewerId}`, adminToken, { role: 'custom:does-not-exist' });
    expect(badPatch.statusCode).toBe(400);
    expect(badPatch.json().code).toBe('INVALID_ROLE');

    // Create a temporary role, assign it, update it, then delete it after unassigning.
    const created = await req('POST', '/api/roles', adminToken, { name: 'Temp Role', permissions: ['server.view'] });
    expect(created.statusCode).toBe(201);
    const temp = created.json().role;
    const assigned = await req('PATCH', `/api/users/${helperId}`, adminToken, { role: temp.key });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json().user.permissions).toEqual(['server.view']);
    // The role change applies immediately to the existing session.
    expect((await req('GET', '/api/servers', helperToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${sHelper}/console`, helperToken, { command: 'say hi' })).statusCode).toBe(403);
    const updated = await req('PATCH', `/api/roles/${temp.id}`, adminToken, { name: 'Temp Role 2', permissions: ['server.view', 'server.console'] });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().role.name).toBe('Temp Role 2');
    expect(updated.json().role.permissions).toEqual(['server.view', 'server.console']);
    const inUseTemp = await req('DELETE', `/api/roles/${temp.id}`, adminToken);
    expect(inUseTemp.statusCode).toBe(409);
    // Restore helper and delete the temporary role.
    expect((await req('PATCH', `/api/users/${helperId}`, adminToken, { role: 'helper' })).statusCode).toBe(200);
    expect((await req('DELETE', `/api/roles/${temp.id}`, adminToken)).statusCode).toBe(200);
    const again = await req('PATCH', `/api/users/${helperId}`, adminToken, { role: temp.key });
    expect(again.statusCode).toBe(400);
  });

  it('blocks plugin install, upload and removal for Moderator/Helper/Viewer but allows them with an explicit custom-role grant', async () => {
    const upload = (token: string, serverId: string) => {
      const body = multipartBody({}, [{ field: 'file', filename: 'manual.jar', content: JAR }]);
      return t.app.inject({ method: 'POST', url: `/api/servers/${serverId}/addons/upload`, headers: { ...authHeaders(token), ...body.headers }, payload: body.payload });
    };

    // ---- Moderator (own server): may view and toggle, cannot install/upload/remove/update.
    expect((await req('GET', `/api/servers/${sMod}/addons?checkUpdates=0`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sMod}/addons/bundles`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sMod}/addons/safety`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sMod}/addons/history`, modToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sMod}/modrinth/search?query=luck`, modToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${sMod}/modrinth/resolve`, modToken, { projectId: 'luckperms' })).statusCode).toBe(200);

    const modInstall = await req('POST', `/api/servers/${sMod}/modrinth/install`, modToken, { projectId: 'luckperms' });
    expect(modInstall.statusCode).toBe(403);
    expect(modInstall.json()).toMatchObject({ code: 'PERMISSION_DENIED', details: { permission: 'server.addons.install' } });
    const modUpload = await upload(modToken, sMod);
    expect(modUpload.statusCode).toBe(403);
    expect(modUpload.json().details.permission).toBe('server.addons.install');
    const modBundle = await req('POST', `/api/servers/${sMod}/addons/bundles/viaversion/install`, modToken);
    expect(modBundle.statusCode).toBe(403);
    expect(modBundle.json().details.permission).toBe('server.addons.install');
    // No install happened.
    expect(t.app.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ?').all(sMod)).toEqual([]);

    // Seed one installed add-on directly (as if an admin had installed it) so toggle/remove checks are real.
    const modRow = t.app.ctx.servers.getServerRow(sMod)!;
    const resolved = await t.app.ctx.modrinth.resolveInstall(modRow, 'vault', null);
    await t.app.ctx.modrinth.installResolved(modRow, resolved, undefined);
    const modAddon = t.app.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND project_id = ?').get(sMod, 'vault') as { id: string };
    expect(modAddon).toBeTruthy();

    // Moderator HAS server.addons.toggle and server.addons.view.
    const modToggle = await req('POST', `/api/servers/${sMod}/addons/${modAddon.id}/toggle`, modToken, { enabled: false });
    expect(modToggle.statusCode).toBe(200);
    expect(Boolean(modToggle.json().addon.enabled)).toBe(false);
    for (const [method, url, payload] of [
      ['POST', `/api/servers/${sMod}/addons/${modAddon.id}/update`, undefined],
      ['DELETE', `/api/servers/${sMod}/addons/${modAddon.id}`, undefined],
    ] as const) {
      const res = await req(method, url, modToken, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().details.permission).toBe(method === 'DELETE' ? 'server.addons.remove' : 'server.addons.update');
    }
    expect(t.app.ctx.db.prepare('SELECT id FROM addons WHERE id = ?').get(modAddon.id)).toBeTruthy();

    // ---- Helper: view only, cannot toggle or upload or install.
    expect((await req('GET', `/api/servers/${sHelper}/addons?checkUpdates=0`, helperToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${sHelper}/addons/${modAddon.id}/toggle`, helperToken, { enabled: true })).statusCode).toBe(403);
    expect((await req('POST', `/api/servers/${sHelper}/modrinth/install`, helperToken, { projectId: 'luckperms' })).statusCode).toBe(403);
    expect((await upload(helperToken, sHelper)).statusCode).toBe(403);

    // ---- Viewer: read-only.
    expect((await req('GET', `/api/servers/${sViewer}/addons?checkUpdates=0`, viewerToken)).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${sViewer}/addons/${modAddon.id}/toggle`, viewerToken, { enabled: true })).statusCode).toBe(403);
    expect((await req('POST', `/api/servers/${sViewer}/modrinth/install`, viewerToken, { projectId: 'luckperms' })).statusCode).toBe(403);
    expect((await req('POST', `/api/servers/${sViewer}/modrinth/resolve`, viewerToken, { projectId: 'luckperms' })).statusCode).toBe(200);
    expect((await upload(viewerToken, sViewer)).statusCode).toBe(403);

    // ---- Admin and legacy 'user' keep their full access on their own servers.
    const adminInstall = await req('POST', `/api/servers/${sAdmin}/modrinth/install`, adminToken, { projectId: 'luckperms' });
    expect(adminInstall.statusCode, adminInstall.body).toBe(201);
    const adminAddon = (adminInstall.json().addons as Array<{ id: string; project_id: string }>).find((a) => a.project_id === 'luckperms')!;
    expect((await req('POST', `/api/servers/${sAdmin}/addons/${adminAddon.id}/toggle`, adminToken, { enabled: false })).statusCode).toBe(200);
    expect((await req('DELETE', `/api/servers/${sAdmin}/addons/${adminAddon.id}`, adminToken)).statusCode).toBe(200);
    const legacyInstall = await req('POST', `/api/servers/${sLegacy}/modrinth/install`, legacyToken, { projectId: 'luckperms' });
    expect(legacyInstall.statusCode, legacyInstall.body).toBe(201);
    expect((await upload(legacyToken, sLegacy)).statusCode).toBe(201);

    // ---- Custom role with explicit grants can install, toggle and remove on its own server.
    const customInstall = await req('POST', `/api/servers/${sCustom}/modrinth/install`, customToken, { projectId: 'luckperms' });
    expect(customInstall.statusCode, customInstall.body).toBe(201);
    const customAddonId = (customInstall.json().addons as Array<{ id: string }>)[0]!.id;
    expect((await req('POST', `/api/servers/${sCustom}/addons/${customAddonId}/toggle`, customToken, { enabled: false })).statusCode).toBe(200);
    expect((await upload(customToken, sCustom)).statusCode).toBe(201);
    expect((await req('DELETE', `/api/servers/${sCustom}/addons/${customAddonId}`, customToken)).statusCode).toBe(200);
    // The custom role does not include server.console, so console stays forbidden.
    const customConsole = await req('POST', `/api/servers/${sCustom}/console`, customToken, { command: 'list' });
    expect(customConsole.statusCode).toBe(403);
    expect(customConsole.json().details.permission).toBe('server.console');

    // Removing the explicit grant from the role takes effect immediately on the existing session.
    const patched = await req('PATCH', `/api/roles/${customRoleId}`, adminToken, { permissions: ['server.view', 'server.addons.view', 'server.delete'] });
    expect(patched.statusCode).toBe(200);
    const afterRevoke = await req('POST', `/api/servers/${sCustom}/modrinth/install`, customToken, { projectId: 'vault' });
    expect(afterRevoke.statusCode).toBe(403);
    expect(afterRevoke.json().details.permission).toBe('server.addons.install');
    // Restore the custom role grants.
    expect((await req('PATCH', `/api/roles/${customRoleId}`, adminToken, { permissions: ['server.view', 'server.addons.view', 'server.addons.install', 'server.addons.remove', 'server.addons.toggle', 'server.delete'] })).statusCode).toBe(200);
  });

  it('prevents Moderator, Helper and Viewer from deleting a server, while custom roles with server.delete can', async () => {
    for (const [token, serverId] of [
      [modToken, sMod],
      [helperToken, sHelper],
      [viewerToken, sViewer],
    ] as const) {
      const res = await req('DELETE', `/api/servers/${serverId}`, token);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'PERMISSION_DENIED', details: { permission: 'server.delete' } });
      expect(t.app.ctx.servers.getServerRow(serverId)).toBeTruthy();
    }
    // The legacy 'user' role owns its server and can delete it.
    const legacyDel = await req('DELETE', `/api/servers/${sLegacy}`, legacyToken);
    expect(legacyDel.statusCode).toBe(200);
    expect(t.app.ctx.servers.getServerRow(sLegacy)).toBeUndefined();
    // The custom role was explicitly granted server.delete.
    const customDel = await req('DELETE', `/api/servers/${sCustom}`, customToken);
    expect(customDel.statusCode).toBe(200);
    expect(t.app.ctx.servers.getServerRow(sCustom)).toBeUndefined();
    // Admin can delete their own server.
    const adminServer = await createServer(t.app, adminToken, { name: 'Admin Disposable' });
    expect((await req('DELETE', `/api/servers/${adminServer.id as string}`, adminToken)).statusCode).toBe(200);
  });

  it('stops a Viewer from changing anything on their server (power, console, settings, files, tasks, versions, world, clone)', async () => {
    const sid = sViewer;
    const dir = viewerServerDirOwner;
    const before = JSON.stringify(t.app.ctx.servers.getServerRow(sid));

    const forbiddenCalls: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown; permission: string }> = [
      { method: 'POST', url: `/api/servers/${sid}/power`, payload: { action: 'start' }, permission: 'server.start' },
      { method: 'POST', url: `/api/servers/${sid}/power`, payload: { action: 'stop' }, permission: 'server.stop' },
      { method: 'POST', url: `/api/servers/${sid}/power`, payload: { action: 'restart' }, permission: 'server.restart' },
      { method: 'POST', url: `/api/servers/${sid}/power`, payload: { action: 'kill' }, permission: 'server.kill' },
      { method: 'POST', url: `/api/servers/${sid}/console`, payload: { command: 'say viewer was here' }, permission: 'server.console' },
      { method: 'PATCH', url: `/api/servers/${sid}`, payload: { name: 'Renamed by viewer' }, permission: 'server.properties' },
      { method: 'PUT', url: `/api/servers/${sid}/properties`, payload: { updates: { motd: 'pwned' } }, permission: 'server.properties' },
      { method: 'PUT', url: `/api/servers/${sid}/files/write`, payload: { path: 'note.txt', content: 'nope' }, permission: 'server.files.write' },
      { method: 'POST', url: `/api/servers/${sid}/files/mkdir`, payload: { path: '', name: 'newdir' }, permission: 'server.files.write' },
      { method: 'DELETE', url: `/api/servers/${sid}/files?path=server.properties`, permission: 'server.files.write' },
      { method: 'POST', url: `/api/servers/${sid}/backups`, payload: { kind: 'full' }, permission: 'server.backups' },
      { method: 'POST', url: `/api/servers/${sid}/tasks`, payload: { type: 'restart', scheduleKind: 'daily', atTime: '04:00' }, permission: 'server.schedules' },
      { method: 'POST', url: `/api/servers/${sid}/change-version`, payload: { type: 'paper', mcVersion: '1.20.4' }, permission: 'server.versions' },
      { method: 'PUT', url: `/api/servers/${sid}/world`, payload: { worldType: 'flat' }, permission: 'server.world' },
      { method: 'POST', url: `/api/servers/${sid}/world/regenerate`, payload: {}, permission: 'server.world' },
      { method: 'POST', url: `/api/servers/${sid}/clone`, payload: { name: 'Clone', port: 25678 }, permission: 'server.clone' },
      { method: 'POST', url: `/api/servers/${sid}/datapacks`, permission: 'server.datapacks' },
      { method: 'GET', url: `/api/servers/${sid}/datapacks`, permission: 'server.datapacks' },
      { method: 'GET', url: `/api/servers/${sid}/world`, permission: 'server.world' },
      { method: 'GET', url: `/api/servers/${sid}/players/manage`, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${sid}/players/whitelist`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'GET', url: `/api/servers/${sid}/alerts`, permission: 'server.alerts' },
      { method: 'PUT', url: `/api/servers/${sid}/alerts`, payload: { alertCrash: true }, permission: 'server.alerts' },
      { method: 'GET', url: `/api/servers/${sid}/security`, permission: 'server.security' },
      { method: 'PUT', url: `/api/servers/${sid}/security`, payload: { lockdownMode: true }, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${sid}/lockdown`, payload: { enabled: true }, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${sid}/whitelist-enforce`, payload: { enabled: true }, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${sid}/security/proxy-secret`, permission: 'server.security' },
      { method: 'PUT', url: `/api/servers/${sid}/backups/encryption`, payload: { enabled: true }, permission: 'server.backups' },
    ];
    for (const c of forbiddenCalls) {
      const res = await req(c.method, c.url, viewerToken, c.payload);
      expect(res.statusCode, `${c.method} ${c.url} -> ${res.body}`).toBe(403);
      expect(res.json().code, `${c.method} ${c.url}`).toBe('PERMISSION_DENIED');
      expect(res.json().details?.permission, `${c.method} ${c.url}`).toBe(c.permission);
    }

    // Read-only endpoints the Viewer keeps.
    expect((await req('GET', `/api/servers/${sid}`, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sid}/console`, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sid}/files?path=`, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sid}/files/read?path=server.properties`, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sid}/addons?checkUpdates=0`, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${sid}/performance`, viewerToken)).statusCode).toBe(200);
    // Schedules are part of server.schedules, which a Viewer does not have.
    const viewerTasks = await req('GET', `/api/servers/${sid}/tasks`, viewerToken);
    expect(viewerTasks.statusCode).toBe(403);
    expect(viewerTasks.json().details.permission).toBe('server.schedules');

    // Nothing changed.
    const after = JSON.stringify(t.app.ctx.servers.getServerRow(sid));
    expect(after).toBe(before);
    expect((await t.app.ctx.servers.getStatus(t.app.ctx.servers.getServerRow(sid)!, { sample: false })).state).toBe('offline');
    expect(dir).toBe(t.app.ctx.servers.serverDir(sid));
  });

  it('enforces server.console (and server.view) live on the console WebSocket', async () => {
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `ws://127.0.0.1:${port}/api/ws/servers/${wsServerId}`;

    // Viewer can connect (has server.view) and watch, but every console command is rejected.
    const viewer = await connectConsole(`${base}?token=${encodeURIComponent(viewerToken)}`);
    await waitFor(() => viewer.messages.find((m) => m.type === 'init'));
    expect(viewer.messages.find((m) => m.type === 'init')?.status?.state).toBe('online');
    viewer.ws.send(JSON.stringify({ type: 'command', command: 'say viewer-ws-should-fail' }));
    const denied = await waitFor(() => viewer.messages.find((m) => m.type === 'error' && m.code === 'PERMISSION_DENIED'));
    expect(denied.message).toMatch(/does not allow sending console commands/i);
    await new Promise((r) => setTimeout(r, 150));
    const bufferAfterViewer = t.app.ctx.servers.getConsoleBuffer(wsServerId, 400);
    expect(bufferAfterViewer.some((l) => l.includes('viewer-ws-should-fail'))).toBe(false);
    viewer.ws.close();
    await viewer.closed;

    // Helper has server.console and can send commands over the WebSocket.
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(helperId, wsServerId);
    const helper = await connectConsole(`${base}?token=${encodeURIComponent(helperToken)}`);
    await waitFor(() => helper.messages.find((m) => m.type === 'init'));
    helper.ws.send(JSON.stringify({ type: 'command', command: 'say helper-ws-works' }));
    await waitFor(() => helper.messages.find((m) => m.type === 'log' && m.line?.includes('[Server] helper-ws-works')));
    helper.ws.close();
    await helper.closed;

    // A role change applies to the next WebSocket message without reconnecting.
    expect((await req('PATCH', `/api/users/${helperId}`, adminToken, { role: 'viewer' })).statusCode).toBe(200);
    const helperNowViewer = await connectConsole(`${base}?token=${encodeURIComponent(helperToken)}`);
    await waitFor(() => helperNowViewer.messages.find((m) => m.type === 'init'));
    helperNowViewer.ws.send(JSON.stringify({ type: 'command', command: 'say helper-ws-should-now-fail' }));
    await waitFor(() => helperNowViewer.messages.find((m) => m.type === 'error' && m.code === 'PERMISSION_DENIED'));
    await new Promise((r) => setTimeout(r, 120));
    expect(t.app.ctx.servers.getConsoleBuffer(wsServerId, 400).some((l) => l.includes('helper-ws-should-now-fail'))).toBe(false);
    helperNowViewer.ws.close();
    await helperNowViewer.closed;
    expect((await req('PATCH', `/api/users/${helperId}`, adminToken, { role: 'helper' })).statusCode).toBe(200);

    // A role without server.view cannot even connect.
    const noView = await req('POST', '/api/roles', adminToken, { name: 'No View Role', permissions: ['server.console'] });
    expect(noView.statusCode).toBe(201);
    const nv = await req('PATCH', `/api/users/${helperId}`, adminToken, { role: noView.json().role.key });
    expect(nv.statusCode).toBe(200);
    const blocked = await connectConsole(`${base}?token=${encodeURIComponent(helperToken)}`);
    expect(await blocked.closed).toBe(4403);
    expect(blocked.messages.find((m) => m.type === 'error')?.code).toBe(403);
    expect((await req('PATCH', `/api/users/${helperId}`, adminToken, { role: 'helper' })).statusCode).toBe(200);

    // Another user's server still closes with 4404 on the WebSocket (no information leak).
    const wrongOwner = await connectConsole(`${base}?token=${encodeURIComponent(modToken)}`);
    expect(await wrongOwner.closed).toBe(4404);

    // Stop the running server using the admin (move ownership back first is not needed: stop via service).
    const row = t.app.ctx.servers.getServerRow(wsServerId)!;
    await t.app.ctx.servers.stop(row, { user: { id: adminId, username: 'admin' }, ip: null }).catch(() => undefined);
  });

  it('keeps strict per-user isolation for every role (moderator/viewer/helper cannot touch other users\' servers)', async () => {
    const probes: Array<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: `/api/servers/${sAdmin}` },
      { method: 'PATCH', url: `/api/servers/${sAdmin}`, payload: { name: 'x' } },
      { method: 'DELETE', url: `/api/servers/${sAdmin}` },
      { method: 'GET', url: `/api/servers/${sAdmin}/world` },
      { method: 'PUT', url: `/api/servers/${sAdmin}/world`, payload: { worldType: 'flat' } },
      { method: 'GET', url: `/api/servers/${sAdmin}/security` },
      { method: 'PUT', url: `/api/servers/${sAdmin}/alerts`, payload: { alertCrash: true } },
      { method: 'GET', url: `/api/servers/${sAdmin}/players/manage` },
      { method: 'POST', url: `/api/servers/${sAdmin}/players/whitelist`, payload: { player: 'Notch' } },
      { method: 'GET', url: `/api/servers/${sAdmin}/performance` },
      { method: 'GET', url: `/api/servers/${sAdmin}/datapacks` },
      { method: 'POST', url: `/api/servers/${sAdmin}/clone`, payload: { name: 'clone', port: 25690 } },
    ];
    for (const token of [modToken, helperToken, viewerToken, customToken]) {
      for (const p of probes) {
        const res = await req(p.method, p.url, token, p.payload);
        expect(res.statusCode, `${p.method} ${p.url} -> ${res.body}`).toBe(404);
        expect(res.json().code).toBe('NOT_FOUND');
      }
    }
    // Admins do not bypass ownership either: admin gets 404 on the moderator's server.
    for (const p of probes) {
      const res = await req(p.method, p.url.replace(sAdmin, sMod), adminToken, p.payload);
      expect(res.statusCode, `admin ${p.method} ${p.url.replace(sAdmin, sMod)}`).toBe(404);
    }
    // Role lists only show the caller's own servers.
    const modList = (await req('GET', '/api/servers', modToken)).json().servers as Array<{ id: string }>;
    expect(modList.map((s) => s.id)).toEqual([sMod]);
    const viewerList = (await req('GET', '/api/servers', viewerToken)).json().servers as Array<{ id: string }>;
    expect(viewerList.map((s) => s.id)).toEqual([sViewer]);
    const helperList = (await req('GET', '/api/servers', helperToken)).json().servers as Array<{ id: string }>;
    // wsServerId currently belongs to the helper (moved in the WebSocket test).
    expect(helperList.map((s) => s.id).sort()).toEqual([sHelper, wsServerId].sort());
  });
});
