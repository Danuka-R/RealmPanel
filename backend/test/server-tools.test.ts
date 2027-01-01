import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundlePortsFor } from '../src/services/tools.js';
import {
  USER_PASSWORD,
  authHeaders,
  buildRawZip,
  createServer,
  createTestApp,
  createUser,
  login,
  multipartBody,
  nextPort,
  power,
  seedModrinth,
  setupAdmin,
  waitFor,
  waitForState,
  type TestApp,
} from './helpers.js';

const ZIP = (text: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text)]);

describe('server tools: world templates, regenerate, export/import, clone, datapacks, bundles, performance, addon safety', () => {
  let t: TestApp;
  let token: string;
  let bobToken: string;
  let viewerToken: string;
  let serverId: string;
  let serverDir: string;
  let bobServerId: string;
  let bobDir: string;

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, tk = token) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  const uploadZip = (url: string, filename: string, content: Buffer, field = 'file', tk = token) => {
    const body = multipartBody({}, [{ field, filename, content }]);
    return t.app.inject({ method: 'POST', url, headers: { ...authHeaders(tk), ...body.headers }, payload: body.payload });
  };

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    await createUser(t.app, token, 'bob', USER_PASSWORD, 'user');
    bobToken = await login(t.app, 'bob', USER_PASSWORD);
    await createUser(t.app, token, 'viewer1', USER_PASSWORD, 'viewer');
    viewerToken = await login(t.app, 'viewer1', USER_PASSWORD);
    serverId = (await createServer(t.app, token, { name: 'Tools Paper', type: 'paper', mcVersion: '1.21.11' })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    bobServerId = (await createServer(t.app, bobToken, { name: 'Bob Paper', type: 'paper', mcVersion: '1.21.11' })).id as string;
    bobDir = t.app.ctx.servers.serverDir(bobServerId);
  }, 120_000);

  afterAll(async () => {
    await t.close();
  });

  // ---------------------------------------------------------------- world templates

  it('lists built-in world templates and lets each user manage private templates', async () => {
    const initial = await req('GET', '/api/world-templates');
    expect(initial.statusCode).toBe(200);
    const builtin = initial.json().templates as Array<{ id: string; builtin: boolean }>;
    expect(builtin.filter((x) => x.builtin).map((x) => x.id)).toEqual(
      expect.arrayContaining(['normal', 'superflat_plains', 'superflat_desert', 'superflat_snow', 'superflat_stone', 'superflat_water']),
    );
    expect(builtin.every((x) => x.builtin)).toBe(true);

    // A Viewer has neither server.world nor server.create, so it cannot save templates.
    const denied = await req('POST', '/api/world-templates', { name: 'Viewer template', worldType: 'flat' }, viewerToken);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().details.permission).toBe('server.world');

    // Create a private template (seed + custom superflat layers).
    const created = await req('POST', '/api/world-templates', {
      name: 'My PvP Arena',
      description: 'Stone platform with a fixed seed',
      worldType: 'superflat',
      flatLayers: 'bedrock:1, stone:10',
      seed: 'arena-42',
    });
    expect(created.statusCode, created.body).toBe(201);
    const template = created.json().template as { id: string; name: string; builtin: boolean; world_type: string; flat_layers: string; seed: string; worldType: string; flatLayers: string; user_id: string };
    expect(template).toMatchObject({ name: 'My PvP Arena', builtin: false, world_type: 'superflat', flat_layers: 'bedrock:1, stone:10', seed: 'arena-42' });
    expect(created.json().template.builtin).toBe(false);

    // Duplicate names per user are rejected (case-insensitive); the same name for another user is fine.
    const dup = await req('POST', '/api/world-templates', { name: 'my pvp arena', flatLayers: 'stone:1' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('TEMPLATE_NAME_TAKEN');
    const bobSame = await req('POST', '/api/world-templates', { name: 'My PvP Arena', worldType: 'superflat', flatLayers: 'bedrock:1, sand:4' }, bobToken);
    expect(bobSame.statusCode).toBe(201);

    // Validation: empty layers / bad seed / invalid world type.
    expect((await req('POST', '/api/world-templates', { name: 'Bad seed', seed: 'has spaces!' })).statusCode).toBe(400);
    expect((await req('POST', '/api/world-templates', { name: 'Bad type', worldType: 'amplified' })).statusCode).toBe(400);
    expect((await req('POST', '/api/world-templates', { name: 'Bad layers', worldType: 'superflat', flatLayers: 'not-a-layer' })).statusCode).toBe(400);
    expect((await req('POST', '/api/world-templates', { name: 'x' })).statusCode).toBe(400);

    // Lists are private to each user.
    const adminList = (await req('GET', '/api/world-templates')).json().templates as Array<{ id: string; builtin: boolean }>;
    const bobList = (await req('GET', '/api/world-templates', undefined, bobToken)).json().templates as Array<{ id: string; builtin: boolean }>;
    expect(adminList.some((x) => x.id === template.id)).toBe(true);
    expect(bobList.some((x) => x.id === template.id)).toBe(false);
    expect(bobList.filter((x) => !x.builtin)).toHaveLength(1);

    // Cross-user update/delete is a 404 (not found, no information leak).
    expect((await req('PATCH', `/api/world-templates/${template.id}`, { name: 'Stolen' }, bobToken)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/world-templates/${template.id}`, undefined, bobToken)).statusCode).toBe(404);

    // Owner updates their template.
    const updated = await req('PATCH', `/api/world-templates/${template.id}`, { name: 'My PvP Arena v2', seed: 'arena-99' });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().template).toMatchObject({ name: 'My PvP Arena v2', seed: 'arena-99', flat_layers: 'bedrock:1, stone:10' });

    // A second template without layers gets the default superflat layers; then delete it.
    const second = await req('POST', '/api/world-templates', { name: 'Default flat', worldType: 'superflat' });
    expect(second.statusCode).toBe(201);
    expect(second.json().template.flat_layers).toBe('bedrock:1, dirt:2, grass_block:1');
    expect((await req('DELETE', `/api/world-templates/${second.json().template.id}`)).statusCode).toBe(200);
    expect((await req('DELETE', `/api/world-templates/${second.json().template.id}`)).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------- world config

  it('applies built-in and custom templates to a server and rewrites server.properties', async () => {
    const before = await req('GET', `/api/servers/${serverId}/world`);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({
      config: { worldType: 'normal', flatLayers: null, seed: null, template: null, levelName: 'world' },
      exports: [],
      running: false,
    });
    expect((before.json().templates as Array<{ id: string }>).some((x) => x.id === 'superflat_plains')).toBe(true);

    // Apply a built-in template.
    const applied = await req('PUT', `/api/servers/${serverId}/world`, { templateId: 'superflat_plains' });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().config).toMatchObject({ worldType: 'superflat', flatLayers: 'bedrock:1, dirt:2, grass_block:1', template: 'superflat_plains' });
    expect(applied.json().server).toMatchObject({ worldType: 'superflat', flatLayers: 'bedrock:1, dirt:2, grass_block:1', worldTemplate: 'superflat_plains' });
    const props1 = (await req('GET', `/api/servers/${serverId}/properties`)).json().map as Record<string, string>;
    expect(props1['level-type']).toBe('minecraft:flat');
    expect(JSON.parse(props1['generator-settings']!)).toMatchObject({
      layers: [
        { block: 'minecraft:bedrock', height: 1 },
        { block: 'minecraft:dirt', height: 2 },
        { block: 'minecraft:grass_block', height: 1 },
      ],
      biome: 'minecraft:plains',
    });

    // Apply custom settings with a seed.
    const custom = await req('PUT', `/api/servers/${serverId}/world`, { worldType: 'superflat', flatLayers: 'bedrock:1, stone:10', seed: '12345' });
    expect(custom.statusCode, custom.body).toBe(200);
    expect(custom.json().config).toMatchObject({ worldType: 'superflat', flatLayers: 'bedrock:1, stone:10', seed: '12345', template: null });
    const props2 = (await req('GET', `/api/servers/${serverId}/properties`)).json().map as Record<string, string>;
    expect(props2['level-seed']).toBe('12345');
    expect(props2['generator-settings']).toContain('minecraft:stone');

    // Back to normal: generator-settings is cleared.
    const normal = await req('PUT', `/api/servers/${serverId}/world`, { worldType: 'normal' });
    expect(normal.statusCode).toBe(200);
    const props3 = (await req('GET', `/api/servers/${serverId}/properties`)).json().map as Record<string, string>;
    expect(props3['level-type']).toBe('minecraft:normal');
    expect(props3['generator-settings']).toBeUndefined();
    // Template cleared, seed stays unless explicitly changed.
    expect(normal.json().config).toMatchObject({ worldType: 'normal', flatLayers: null, template: null, seed: '12345' });

    // Invalid seed/layers are rejected.
    expect((await req('PUT', `/api/servers/${serverId}/world`, { seed: 'bad seed!' })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/world`, { worldType: 'superflat', flatLayers: 'stone:200' })).statusCode).toBe(400);

    // Using another user's private template is a 404.
    const bobsTemplate = ((await req('GET', '/api/world-templates', undefined, bobToken)).json().templates as Array<{ id: string; builtin: boolean }>).find((x) => !x.builtin)!;
    const steal = await req('PUT', `/api/servers/${serverId}/world`, { templateId: bobsTemplate.id });
    expect(steal.statusCode).toBe(404);

    // Bob cannot read or change the admin's server world settings.
    expect((await req('GET', `/api/servers/${serverId}/world`, undefined, bobToken)).statusCode).toBe(404);
    expect((await req('PUT', `/api/servers/${serverId}/world`, { worldType: 'flat' }, bobToken)).statusCode).toBe(404);
    expect((await req('POST', `/api/servers/${serverId}/world/regenerate`, {}, bobToken)).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------- regenerate

  it('regenerates the world only while stopped, after taking a safety backup', async () => {
    fs.mkdirSync(path.join(serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'old-overworld');
    fs.mkdirSync(path.join(serverDir, 'world_nether'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world_nether', 'level.dat'), 'old-nether');
    fs.writeFileSync(path.join(serverDir, 'world', 'keep-outside.txt'), 'not part of the world');
    fs.writeFileSync(path.join(serverDir, 'server-notes.txt'), 'stays');

    const regen = await req('POST', `/api/servers/${serverId}/world/regenerate`, { config: { templateId: 'superflat_stone' } });
    expect(regen.statusCode, regen.body).toBe(200);
    expect(regen.json().ok).toBe(true);
    expect(regen.json().deleted.sort()).toEqual(['world', 'world_nether']);
    expect(regen.json().config).toMatchObject({ worldType: 'superflat', flatLayers: 'bedrock:1, stone:10' });
    expect(typeof regen.json().backupId).toBe('string');
    expect(fs.existsSync(path.join(serverDir, 'world'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, 'world_nether'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, 'server-notes.txt'))).toBe(true);
    // The backup was recorded as a pre-change backup containing the old world.
    const backup = t.app.ctx.backups.get(serverId, regen.json().backupId as string);
    expect(backup.kind).toBe('pre_change');
    expect(t.app.ctx.db.prepare("SELECT action FROM audit_log WHERE action = 'server.world_regenerate' AND server_id = ?").get(serverId)).toBeTruthy();

    // Regeneration is refused while the server is running.
    fs.mkdirSync(path.join(serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'running-world');
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const running = await req('POST', `/api/servers/${serverId}/world/regenerate`, {});
    expect(running.statusCode).toBe(409);
    expect(running.json().code).toBe('SERVER_RUNNING');
    expect(fs.existsSync(path.join(serverDir, 'world', 'level.dat'))).toBe(true);
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  });

  // ---------------------------------------------------------------- export / import

  it('exports the world as a downloadable zip and imports uploaded world zips safely', async () => {
    // No world folder yet -> nothing to export.
    fs.rmSync(path.join(serverDir, 'world'), { recursive: true, force: true });
    const nothing = await req('POST', `/api/servers/${serverId}/world/exports`, {});
    expect(nothing.statusCode).toBe(400);

    // Create a world folder and export it.
    fs.mkdirSync(path.join(serverDir, 'world', 'region'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'exported-level');
    fs.writeFileSync(path.join(serverDir, 'world', 'region', 'r.0.0.mca'), 'region-bytes');
    fs.mkdirSync(path.join(serverDir, 'world_nether'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world_nether', 'level.dat'), 'nether-level');

    const created = await req('POST', `/api/servers/${serverId}/world/exports`, {});
    expect(created.statusCode, created.body).toBe(201);
    const exp = created.json().export as { file: string; size: number; downloadUrl: string };
    expect(exp.file).toMatch(/^world-export-[0-9-]+\.zip$/);
    expect(exp.size).toBeGreaterThan(30);
    expect(created.json().exports).toHaveLength(1);
    expect((await req('GET', `/api/servers/${serverId}/world/exports`)).json().exports).toHaveLength(1);

    // Download returns the zip; other users get 404.
    const dl = await req('GET', exp.downloadUrl);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toContain('application/zip');
    expect(dl.headers['content-disposition']).toContain('attachment');
    expect(dl.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    expect((await req('GET', exp.downloadUrl, undefined, bobToken)).statusCode).toBe(404);
    // Path traversal in the file parameter is rejected.
    expect((await req('GET', `/api/servers/${serverId}/world/exports/${encodeURIComponent('..%2Fsecret.zip')}`)).statusCode).toBeGreaterThanOrEqual(400);

    // Import a zip with a world/ folder: replaces the current world folders.
    const worldZip = buildRawZip([
      { name: 'world/level.dat', data: 'imported-level' },
      { name: 'world/region/r.0.0.mca', data: 'imported-region' },
      { name: 'world_nether/level.dat', data: 'imported-nether' },
    ]);
    const imported = await uploadZip(`/api/servers/${serverId}/world/import`, 'my-world.zip', worldZip);
    expect(imported.statusCode, imported.body).toBe(200);
    expect(imported.json().ok).toBe(true);
    expect(imported.json().folders.sort()).toEqual(['world', 'world_nether']);
    expect(typeof imported.json().backupId).toBe('string');
    expect(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe('imported-level');
    expect(fs.readFileSync(path.join(serverDir, 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe('imported-region');
    expect(fs.readFileSync(path.join(serverDir, 'world_nether', 'level.dat'), 'utf8')).toBe('imported-nether');

    // Import a zip that is the content of one world folder (level.dat at the root).
    const flatZip = buildRawZip([
      { name: 'level.dat', data: 'root-level' },
      { name: 'data/raids.dat', data: 'raid-data' },
    ]);
    const importedRoot = await uploadZip(`/api/servers/${serverId}/world/import`, 'flat.zip', flatZip);
    expect(importedRoot.statusCode, importedRoot.body).toBe(200);
    expect(importedRoot.json().folders).toEqual(['world']);
    expect(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe('root-level');
    expect(fs.readFileSync(path.join(serverDir, 'world', 'data', 'raids.dat'), 'utf8')).toBe('raid-data');
    expect(fs.existsSync(path.join(serverDir, 'world_nether'))).toBe(false);

    // Reject non-zip content, non-world zips and hostile zip entry names.
    const notZip = await uploadZip(`/api/servers/${serverId}/world/import`, 'fake.zip', Buffer.from('this is not a zip file'));
    expect(notZip.statusCode).toBe(400);
    const notWorld = await uploadZip(`/api/servers/${serverId}/world/import`, 'readme.zip', buildRawZip([{ name: 'readme.txt', data: 'hello' }]));
    expect(notWorld.statusCode).toBe(400);
    expect(notWorld.json().code).toBe('INVALID_WORLD_ZIP');
    const hostile = await uploadZip(
      `/api/servers/${serverId}/world/import`,
      'evil.zip',
      buildRawZip([
        { name: 'world/level.dat', data: 'ok' },
        { name: '../escape.txt', data: 'should never be written' },
      ]),
    );
    expect(hostile.statusCode).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(path.join(serverDir, 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, '..', 'escape.txt'))).toBe(false);
    const wrongName = await uploadZip(`/api/servers/${serverId}/world/import`, 'world.tar', worldZip);
    expect(wrongName.statusCode).toBe(400);

    // Bob cannot download or import into the admin's server; nor admin into Bob's.
    expect((await uploadZip(`/api/servers/${serverId}/world/import`, 'x.zip', worldZip, 'file', bobToken)).statusCode).toBe(404);
    expect((await uploadZip(`/api/servers/${bobServerId}/world/import`, 'x.zip', worldZip, 'file', token)).statusCode).toBe(404);

    // Import is refused while the server is running.
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const runningImport = await uploadZip(`/api/servers/${serverId}/world/import`, 'x.zip', worldZip);
    expect(runningImport.statusCode).toBe(409);
    expect(runningImport.json().code).toBe('SERVER_RUNNING');
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');

    // Ivansolation for the export endpoints.
    expect((await req('GET', `/api/servers/${serverId}/world/exports`, undefined, bobToken)).statusCode).toBe(404);
    expect((await uploadZip(`/api/servers/${serverId}/world/exports`, 'x.zip', worldZip, 'file', bobToken)).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------- datapacks

  it('uploads, toggles and deletes datapacks in the world datapacks folder', async () => {
    const empty = await req('GET', `/api/servers/${serverId}/datapacks`);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ folder: 'world/datapacks', packs: [] });

    const upload = await uploadZip(`/api/servers/${serverId}/datapacks`, 'my_pack.zip', ZIP('datapack-bytes'));
    expect(upload.statusCode, upload.body).toBe(201);
    expect(upload.json()).toMatchObject({ name: 'my_pack.zip', enabled: true });
    expect(upload.json().packs).toEqual([expect.objectContaining({ name: 'my_pack.zip', enabled: true })]);
    const packPath = path.join(serverDir, 'world', 'datapacks', 'my_pack.zip');
    expect(fs.existsSync(packPath)).toBe(true);
    expect(fs.existsSync(path.join(serverDir, 'world', 'datapacks', 'my_pack.zip.disabled'))).toBe(false);

    // Disable: the file is renamed to .disabled, the list still shows it as disabled.
    const off = await req('POST', `/api/servers/${serverId}/datapacks/${encodeURIComponent('my_pack.zip')}/toggle`, { enabled: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ name: 'my_pack.zip', enabled: false });
    expect(off.json().packs).toEqual([expect.objectContaining({ name: 'my_pack.zip', enabled: false })]);
    expect(fs.existsSync(packPath)).toBe(false);
    expect(fs.existsSync(`${packPath}.disabled`)).toBe(true);

    // Toggle without "enabled" flips the state back on.
    const on = await req('POST', `/api/servers/${serverId}/datapacks/${encodeURIComponent('my_pack.zip')}/toggle`, {});
    expect(on.statusCode).toBe(200);
    expect(on.json().enabled).toBe(true);
    expect(fs.existsSync(packPath)).toBe(true);

    // Re-uploading the same name while disabled re-enables it.
    await req('POST', `/api/servers/${serverId}/datapacks/${encodeURIComponent('my_pack.zip')}/toggle`, { enabled: false });
    const reupload = await uploadZip(`/api/servers/${serverId}/datapacks`, 'my_pack.zip', ZIP('new-bytes'));
    expect(reupload.statusCode).toBe(201);
    expect(fs.existsSync(packPath)).toBe(true);
    expect(fs.existsSync(`${packPath}.disabled`)).toBe(false);

    // Bad names, non-zip content and non-zip file names are rejected.
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, 'notes.txt', ZIP('x'))).statusCode).toBe(400);
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, 'fake.zip', Buffer.from('not a zip'))).statusCode).toBe(400);
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, '..zip', ZIP('x'))).statusCode).toBe(400);
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, '.hidden.zip', ZIP('x'))).statusCode).toBe(400);
    // A path in the uploaded filename is stripped by the multipart parser: the file lands inside the datapacks folder only.
    const traversed = await uploadZip(`/api/servers/${serverId}/datapacks`, '../evil.zip', ZIP('x'));
    if (traversed.statusCode === 201) {
      expect(traversed.json().name).toBe('evil.zip');
      expect(fs.existsSync(path.join(serverDir, 'world', 'datapacks', 'evil.zip'))).toBe(true);
      expect(fs.existsSync(path.join(serverDir, 'world', 'evil.zip'))).toBe(false);
      expect(fs.existsSync(path.join(serverDir, 'evil.zip'))).toBe(false);
      expect((await req('DELETE', `/api/servers/${serverId}/datapacks/evil.zip`)).statusCode).toBe(200);
    } else {
      expect(traversed.statusCode).toBe(400);
    }
    // Ownership is checked before permissions: other users (even a Viewer) get 404, never 403.
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, 'ok.zip', ZIP('x'), 'file', viewerToken)).statusCode).toBe(404);
    expect((await uploadZip(`/api/servers/${serverId}/datapacks`, 'ok.zip', ZIP('x'), 'file', bobToken)).statusCode).toBe(404);

    // Toggling a missing pack is 404; deleting removes the file.
    expect((await req('POST', `/api/servers/${serverId}/datapacks/missing.zip/toggle`, {})).statusCode).toBe(404);
    const del = await req('DELETE', `/api/servers/${serverId}/datapacks/my_pack.zip`);
    expect(del.statusCode).toBe(200);
    expect(del.json().packs).toEqual([]);
    expect(fs.existsSync(packPath)).toBe(false);
    expect((await req('DELETE', `/api/servers/${serverId}/datapacks/my_pack.zip`)).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------- bundles

  it('installs one-click add-on bundles (including extra ports) and rejects unsupported bundles/servers', async () => {
    seedModrinth(t.upstream.state, {
      id: 'viaversion',
      title: 'ViaVersion',
      projectType: 'plugin',
      loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
      versions: [{ id: 'vv-v1', versionNumber: '5.2.0', mc: ['1.21.11'] }],
    });
    seedModrinth(t.upstream.state, {
      id: 'geyser',
      title: 'Geyser',
      projectType: 'plugin',
      loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
      versions: [{ id: 'geyser-v1', versionNumber: '2.4.0', mc: ['1.21.11'] }],
    });
    seedModrinth(t.upstream.state, {
      id: 'floodgate',
      title: 'Floodgate',
      projectType: 'plugin',
      loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
      versions: [{ id: 'floodgate-v1', versionNumber: '2.2.0', mc: ['1.21.11'] }],
    });

    const status1 = await req('GET', `/api/servers/${serverId}/addons/bundles`);
    expect(status1.statusCode).toBe(200);
    const bundles = status1.json().bundles as Array<{ id: string; supported: boolean; installedAll: boolean; projects: Array<{ projectId: string; installed: boolean }> }>;
    expect(bundles.map((b) => b.id)).toEqual(['geyser', 'viaversion', 'voicechat', 'bluemap']);
    const via = bundles.find((b) => b.id === 'viaversion')!;
    expect(via).toMatchObject({ supported: true, installedAll: false });
    expect(via.projects).toEqual([expect.objectContaining({ projectId: 'viaversion', installed: false })]);

    // Vanilla servers do not support plugin bundles.
    const vanillaId = (await createServer(t.app, token, { name: 'Bundle Vanilla', type: 'vanilla', mcVersion: '1.20.4', ramMb: 1024 })).id as string;
    const vanillaBundles = (await req('GET', `/api/servers/${vanillaId}/addons/bundles`)).json().bundles as Array<{ id: string; supported: boolean }>;
    expect(vanillaBundles.every((b) => b.supported === false)).toBe(true);
    const unsupported = await req('POST', `/api/servers/${vanillaId}/addons/bundles/viaversion/install`, {});
    expect(unsupported.statusCode).toBe(400);
    expect(unsupported.json().code).toBe('BUNDLE_UNSUPPORTED');
    const unknown = await req('POST', `/api/servers/${serverId}/addons/bundles/not-a-bundle/install`, {});
    expect(unknown.statusCode).toBe(404);

    // Install ViaVersion.
    const installVia = await req('POST', `/api/servers/${serverId}/addons/bundles/viaversion/install`, {});
    expect(installVia.statusCode, installVia.body).toBe(200);
    expect(installVia.json()).toMatchObject({
      ok: true,
      bundle: 'viaversion',
      ports: [],
      restartRequired: false,
      projects: [{ projectId: 'viaversion', title: 'ViaVersion', version: '5.2.0', status: 'installed' }],
    });
    const afterVia = (await req('GET', `/api/servers/${serverId}/addons/bundles`)).json().bundles as Array<{ id: string; installedAll: boolean; projects: Array<{ projectId: string; installed: boolean; versionNumber: string | null }> }>;
    expect(afterVia.find((b) => b.id === 'viaversion')).toMatchObject({ installedAll: true, projects: [expect.objectContaining({ installed: true, versionNumber: '5.2.0' })] });

    // Installing again reports already_installed and changes nothing.
    const again = await req('POST', `/api/servers/${serverId}/addons/bundles/viaversion/install`, {});
    expect(again.statusCode).toBe(200);
    expect(again.json().projects[0]).toMatchObject({ projectId: 'viaversion', status: 'already_installed' });

    // Install Geyser + Floodgate: opens UDP 19132 and refreshes the stopped server's container.
    const installGeyser = await req('POST', `/api/servers/${serverId}/addons/bundles/geyser/install`, {});
    expect(installGeyser.statusCode, installGeyser.body).toBe(200);
    expect(installGeyser.json().projects).toEqual([
      expect.objectContaining({ projectId: 'geyser', status: 'installed' }),
      expect.objectContaining({ projectId: 'floodgate', status: 'installed' }),
    ]);
    expect(installGeyser.json().ports).toEqual([{ port: 19132, protocol: 'udp', note: 'Geyser Bedrock port' }]);
    const rows = t.app.ctx.db.prepare('SELECT project_id FROM addons WHERE server_id = ? ORDER BY project_id').all(serverId) as Array<{ project_id: string }>;
    expect(rows.map((r) => r.project_id)).toEqual(['floodgate', 'geyser', 'viaversion']);
    // The next container spec publishes the extra UDP port alongside the normal game port.
    const spec = t.app.ctx.servers.buildContainerSpec(t.app.ctx.servers.getServerRow(serverId)!);
    expect(spec.ports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostPort: 19132, containerPort: 19132, protocol: 'udp' }),
        expect.objectContaining({ containerPort: 25565, protocol: 'tcp' }),
      ]),
    );
    // Starting while running would require a restart instead.
    await power(t.app, token, serverId, 'start');
    await waitForState(t.app, token, serverId, 'online');
    const whileRunning = await req('POST', `/api/servers/${serverId}/addons/bundles/geyser/install`, {});
    expect(whileRunning.statusCode).toBe(200);
    expect(whileRunning.json().restartRequired).toBe(true);
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  });

  // ---------------------------------------------------------------- performance

  it('parses Paper TPS/MSPT reports into performance history and returns averages', async () => {
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const cid = t.app.ctx.servers.getServerRow(serverId)!.container_id!;
    const rt = t.app.ctx.servers.getRuntime(serverId);
    // Keep the automatic performance probe out of this exact-samples test.
    rt.lastTpsProbeAt = Number.MAX_SAFE_INTEGER;
    t.runtime.joinPlayer(cid, 'Alexa');
    t.runtime.emitLog(cid, 'TPS from last 1m, 5m, 15m: 19.85, 20.0, 20.0');
    // Samples are throttled to at most one per second; skip the throttle for a deterministic test.
    rt.lastTpsSampleAt = 0;
    t.runtime.emitLog(cid, 'MSPT from last 1m, 5m, 15m: 42.5, 30.1, 25.0');

    const perf = await req('GET', `/api/servers/${serverId}/performance`);
    expect(perf.statusCode).toBe(200);
    const data = perf.json();
    expect(data.running).toBe(true);
    expect(data.latestTps).toBe(19.85);
    expect(data.latestMspt).toBe(42.5);
    expect(data.avgTps).toBe(19.85);
    expect(data.minTps).toBe(19.85);
    expect(data.avgMspt).toBe(42.5);
    expect(data.maxMspt).toBe(42.5);
    expect(data.samples.length).toBe(2);
    expect(data.samples[0]).toMatchObject({ tps: 19.85, mspt: null, players: 1 });
    expect(data.samples[1]).toMatchObject({ tps: 19.85, mspt: 42.5, players: 1 });
    expect(typeof data.samples[0].t).toBe('number');

    // A Viewer has server.view but does not own this server -> 404; another signed-in user too.
    expect((await req('GET', `/api/servers/${serverId}/performance`, undefined, viewerToken)).statusCode).toBe(404);
    expect((await req('GET', `/api/servers/${serverId}/performance`, undefined, bobToken)).statusCode).toBe(404);

    // The stored samples also feed the performance service directly (limit + ordering oldest -> newest).
    rt.lastTpsSampleAt = 0;
    t.app.ctx.tools.recordTpsSample(serverId, 18.5, 51.2, 2);
    rt.lastTpsSampleAt = 0;
    t.app.ctx.tools.recordTpsSample(serverId, 17.25, 60.0, 3);
    const perf2 = (await req('GET', `/api/servers/${serverId}/performance?limit=10`)).json();
    expect(perf2.samples.length).toBe(4);
    expect(perf2.samples.map((s: { tps: number }) => s.tps)).toEqual([19.85, 19.85, 18.5, 17.25]);
    expect(perf2.minTps).toBe(17.25);
    expect(perf2.maxMspt).toBe(60);
    expect(perf2.avgTps).toBe(18.86);
    expect(perf2.avgMspt).toBe(51.23);

    // Oldest samples are dropped first when the limit is hit (limit is clamped to at least 10).
    expect(t.app.ctx.tools.performance(t.app.ctx.servers.getServerRow(serverId)!, 2).samples).toHaveLength(4);

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
    const stopped = (await req('GET', `/api/servers/${serverId}/performance`)).json();
    expect(stopped.running).toBe(false);
  });

  it('periodically probes Paper for TPS/MSPT without audit or console spam and parses real output formats', async () => {
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const row = t.app.ctx.servers.getServerRow(serverId)!;
    const cid = row.container_id!;
    const rt = t.app.ctx.servers.getRuntime(serverId);
    // Stop the post-start timer from racing the explicit probe below.
    rt.lastTpsProbeAt = Number.MAX_SAFE_INTEGER;
    t.app.ctx.db.prepare('DELETE FROM tps_samples WHERE server_id = ?').run(serverId);
    rt.lastTpsSampleAt = 0;
    rt.tps = null;
    rt.mspt = null;

    const auditBefore = (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_log').get() as { c: number }).c;
    const consoleBefore = t.app.ctx.servers.getConsoleBuffer(serverId, 600).slice();
    const sentBefore = t.runtime.sentCommands(cid).length;

    // The automatic probe writes `tps` and `mspt` to the server console (no audit, no visible chatter).
    expect(await t.app.ctx.servers.probePerformance(row, rt, true)).toBe(true);
    expect(t.runtime.sentCommands(cid).slice(sentBefore)).toEqual(['tps', 'mspt']);
    const auditAfter = (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_log').get() as { c: number }).c;
    expect(auditAfter).toBe(auditBefore);
    const consoleAfter = t.app.ctx.servers.getConsoleBuffer(serverId, 600);
    expect(consoleAfter.slice(consoleBefore.length)).toEqual([]);
    expect(consoleAfter.slice(consoleBefore.length).filter((l) => /TPS from last|MSPT from last/.test(l))).toEqual([]);

    // Both replies are merged into a single sample, even though they arrive back-to-back.
    const afterProbe = (await req('GET', `/api/servers/${serverId}/performance`)).json();
    expect(afterProbe.samples).toHaveLength(1);
    expect(afterProbe.samples[0]).toMatchObject({ tps: 20, mspt: 12.5 });
    expect(afterProbe.latestTps).toBe(20);
    expect(afterProbe.latestMspt).toBe(12.5);

    // Real Paper/Docker output lines (ANSI + § colors, timestamp + thread prefixes, logger without slash).
    rt.lastTpsProbeAt = Number.MAX_SAFE_INTEGER;
    rt.lastTpsSampleAt = 0;
    t.runtime.emitRawLog(cid, '\u001b[32m[13:01:02] [Server thread/INFO]: \u00a7aTPS from last 1m, 5m, 15m: 19.95, 20.0, 20.0\u001b[0m');
    rt.lastTpsSampleAt = 0;
    t.runtime.emitRawLog(cid, '[13:01:02] [Server thread/INFO]: \u00a7aMSPT from last 1m, 5m, 15m: 38.75, 31.0, 27.5');
    rt.lastTpsSampleAt = 0;
    t.runtime.emitRawLog(cid, '[13:01:03] [Server thread/INFO]: Server tick times (avg/min/max) from last 5s, 1m, 5m:');
    rt.lastTpsSampleAt = 0;
    t.runtime.emitRawLog(cid, '[13:01:03] [Server thread/INFO]: 1m: 41.25/30.0/55.5');
    const parsed = (await req('GET', `/api/servers/${serverId}/performance`)).json();
    expect(parsed.latestTps).toBe(19.95);
    expect(parsed.latestMspt).toBe(41.25);
    expect(parsed.samples.map((s: { tps: number | null; mspt: number | null }) => [s.tps, s.mspt])).toEqual([
      [20, 12.5],
      [19.95, 12.5],
      [19.95, 38.75],
      [19.95, 41.25],
    ]);
    // The manual reply above was not swallowed by the automatic-probe suppression.
    expect(t.app.ctx.servers.getConsoleBuffer(serverId, 600).some((l) => /TPS from last 1m/.test(l))).toBe(true);

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  });

  it('suppresses and parses the exact live >.... prefixed Paper tick-times probe replies', async () => {
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const row = t.app.ctx.servers.getServerRow(serverId)!;
    const cid = row.container_id!;
    const rt = t.app.ctx.servers.getRuntime(serverId);
    rt.lastTpsProbeAt = Number.MAX_SAFE_INTEGER;
    t.app.ctx.db.prepare('DELETE FROM tps_samples WHERE server_id = ?').run(serverId);
    rt.lastTpsSampleAt = 0;
    rt.tps = null;
    rt.mspt = null;

    // Simulate the probe window while the Paper console stream delivers the exact live lines.
    rt.autoTpsProbeUntil = Date.now() + 5000;
    rt.autoMsptProbeUntil = Date.now() + 5000;
    const consoleBefore = t.app.ctx.servers.getConsoleBuffer(serverId, 600).slice();
    t.runtime.emitRawLog(cid, '>....[04:14:47 INFO]: TPS from last 1m, 5m, 15m: 19.95, 20.0, 20.0');
    t.runtime.emitRawLog(cid, '>....[04:14:47 INFO]: Server tick times (avg/min/max) from last 5s, 10s, 1m:');
    t.runtime.emitRawLog(cid, '>....[04:14:47 INFO]: 2.5/2.1/5.7, 2.5/2.1/5.9, 3.0/2.1/37.2');

    await waitFor(() => t.app.ctx.servers.getRuntime(serverId).mspt === 3);
    const perf = (await req('GET', `/api/servers/${serverId}/performance`)).json();
    expect(perf.latestTps).toBe(19.95);
    expect(perf.latestMspt).toBe(3);
    expect(perf.samples).toHaveLength(1);
    expect(perf.samples[0]).toMatchObject({ tps: 19.95, mspt: 3 });
    const consoleAfter = t.app.ctx.servers.getConsoleBuffer(serverId, 600);
    expect(consoleAfter.slice(consoleBefore.length)).toEqual([]);
    expect(consoleAfter.slice(consoleBefore.length).filter((l) => /TPS from last|tick times|2\.5\/2\.1/.test(l))).toEqual([]);

    // Once the probe window has passed, manual output remains visible again.
    rt.autoTpsProbeUntil = 0;
    rt.autoMsptProbeUntil = 0;
    t.runtime.emitRawLog(cid, '>....[04:14:48 INFO]: TPS from last 1m, 5m, 15m: 18.5, 19.0, 19.5');
    await waitFor(() => t.app.ctx.servers.getConsoleBuffer(serverId, 600).some((l) => l.includes('TPS from last 1m, 5m, 15m: 18.5')));
    expect((await req('GET', `/api/servers/${serverId}/performance`)).json().latestTps).toBe(18.5);

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  });

  it('publishes add-on ports on install, unpublishes them on remove/disable, and migrates an existing install on next start', async () => {
    // Use hashed Modrinth project ids, like the real API (the slug is stored in project_slug).
    seedModrinth(t.upstream.state, {
      id: 'N8uN1b2F',
      slug: 'bluemap',
      title: 'BlueMap',
      projectType: 'plugin',
      loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
      versions: [{ id: 'bluemap-v1', versionNumber: '5.0.0', mc: ['1.21.11'] }],
    });
    seedModrinth(t.upstream.state, {
      id: '9e2R5Yob',
      slug: 'simple-voice-chat',
      title: 'Simple Voice Chat',
      projectType: 'plugin',
      loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
      versions: [{ id: 'svc-v1', versionNumber: '2.5.0', mc: ['1.21.11'] }],
    });

    const id = (await createServer(t.app, token, { name: 'Ports Paper', type: 'paper', mcVersion: '1.21.11' })).id as string;
    const dir = t.app.ctx.servers.serverDir(id);
    const row0 = t.app.ctx.servers.getServerRow(id)!;
    const infoOf = async (sid = id) => {
      const row = t.app.ctx.servers.getServerRow(sid)!;
      return row.container_id ? t.runtime.inspectContainer(row.container_id) : null;
    };
    const hasPort = async (hostPort: number, protocol: 'tcp' | 'udp', sid = id) => {
      const info = await infoOf(sid);
      return Boolean(info?.ports.some((p) => p.hostPort === hostPort && p.protocol === protocol));
    };

    const initial = await infoOf();
    expect(initial!.ports).toEqual(
      expect.arrayContaining([
        { hostPort: row0.port, containerPort: 25565, protocol: 'tcp' },
        { hostPort: row0.port, containerPort: 25565, protocol: 'udp' },
      ]),
    );
    expect(await hasPort(8100, 'tcp')).toBe(false);

    // Installing BlueMap while stopped refreshes the container; the port is published on the next start.
    const stopped = await req('POST', `/api/servers/${id}/addons/bundles/bluemap/install`, {});
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect(stopped.json()).toMatchObject({
      ports: [{ port: 8100, protocol: 'tcp', note: 'BlueMap web map' }],
      restarted: false,
      containerRefreshed: true,
      restartRequired: false,
    });
    expect(stopped.json().notice).toMatch(/next time the server starts/i);
    expect(t.app.ctx.servers.getServerRow(id)!.container_id).toBeNull();
    fs.writeFileSync(path.join(dir, 'port-test-marker.txt'), 'keep');

    expect((await power(t.app, token, id, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, id, 'online');
    expect(await hasPort(8100, 'tcp')).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'port-test-marker.txt'), 'utf8')).toBe('keep');
    const servedWithPorts = (await infoOf())!.id;

    // Installing Voice Chat on the running server restarts it immediately with UDP 24454 published.
    const live = await req('POST', `/api/servers/${id}/addons/bundles/voicechat/install`, {});
    expect(live.statusCode, live.body).toBe(200);
    expect(live.json()).toMatchObject({
      ports: [{ port: 24454, protocol: 'udp', note: 'Simple Voice Chat' }],
      restarted: true,
      containerRefreshed: true,
      restartRequired: false,
    });
    expect(live.json().notice).toMatch(/restarted/i);
    expect(live.json().notice).toMatch(/UDP 24454/);
    await waitForState(t.app, token, id, 'online');
    expect((await infoOf())!.id).not.toBe(servedWithPorts);
    expect(await hasPort(8100, 'tcp')).toBe(true);
    expect(await hasPort(24454, 'udp')).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'port-test-marker.txt'), 'utf8')).toBe('keep');

    // Removing BlueMap while running restarts the container and unpublishes TCP 8100.
    const addons = (await req('GET', `/api/servers/${id}/addons?checkUpdates=0`)).json().addons as Array<{ id: string; project_slug: string | null }>;
    const bluemap = addons.find((a) => a.project_slug === 'bluemap')!;
    expect(bluemap).toBeTruthy();
    const beforeDelete = (await infoOf())!.id;
    const deleted = await req('DELETE', `/api/servers/${id}/addons/${bluemap.id}`);
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(deleted.json()).toMatchObject({ ok: true, restarted: true, containerRefreshed: true });
    expect(deleted.json().notice).toMatch(/restarted/i);
    await waitForState(t.app, token, id, 'online');
    expect((await infoOf())!.id).not.toBe(beforeDelete);
    expect(await hasPort(8100, 'tcp')).toBe(false);
    expect(await hasPort(24454, 'udp')).toBe(true);

    // Disabling Voice Chat while running unpublishes UDP 24454 too.
    const voice = addons.find((a) => a.project_slug === 'simple-voice-chat')!;
    expect(voice).toBeTruthy();
    const beforeToggle = (await infoOf())!.id;
    const toggled = await req('POST', `/api/servers/${id}/addons/${voice.id}/toggle`, { enabled: false });
    expect(toggled.statusCode, toggled.body).toBe(200);
    expect(toggled.json()).toMatchObject({ restarted: true, containerRefreshed: true, restartRequired: false });
    await waitForState(t.app, token, id, 'online');
    expect((await infoOf())!.id).not.toBe(beforeToggle);
    expect(await hasPort(24454, 'udp')).toBe(false);
    await power(t.app, token, id, 'stop');
    await waitForState(t.app, token, id, 'offline');

    // Existing server with legacy add-on rows from before this fix: real Modrinth hashed project
    // ids with slugs, and even a manual row with no project metadata at all. Its old container
    // lacks all extra ports; the next start recreates it with them without deleting server files.
    const legacyId = (await createServer(t.app, token, { name: 'Legacy Ports Paper', type: 'paper', mcVersion: '1.21.11' })).id as string;
    const legacyDir = t.app.ctx.servers.serverDir(legacyId);
    const legacyRow = t.app.ctx.servers.getServerRow(legacyId)!;
    const oldContainerId = legacyRow.container_id!;
    expect(await hasPort(8100, 'tcp', legacyId)).toBe(false);
    expect(await hasPort(19132, 'udp', legacyId)).toBe(false);
    expect(await hasPort(24454, 'udp', legacyId)).toBe(false);
    fs.writeFileSync(path.join(legacyDir, 'legacy-marker.txt'), 'keep');
    const installedAt = new Date().toISOString();
    const insertAddon = t.app.ctx.db.prepare(
      'INSERT INTO addons (id, server_id, project_id, project_title, project_slug, version_id, version_number, filename, source, enabled, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertAddon.run('legacy-bluemap', legacyId, 'N8uN1b2F', 'BlueMap', 'bluemap', 'bluemap-v1', '5.0.0', 'BlueMap-5.0.0.jar', 'modrinth', 1, installedAt);
    insertAddon.run('legacy-geyser', legacyId, 'wKkoqHrH', 'Geyser', 'geyser', 'geyser-v1', '2.4.0', 'Geyser-Spigot.jar', 'modrinth', 1, installedAt);
    insertAddon.run('legacy-voicechat', legacyId, '9e2R5Yob', 'Simple Voice Chat', 'simple-voice-chat', 'svc-v1', '2.5.0', 'voicechat-bukkit-2.5.0.jar', 'modrinth', 1, installedAt);
    // Filename/title fallback for rows with no project id or slug, and disabled rows stay unpublished.
    const fallbackPorts = bundlePortsFor(legacyRow, [
      { enabled: 1, project_id: null, project_slug: null, project_title: null, filename: 'Geyser-Spigot-2.4.0.jar' },
      { enabled: 1, filename: 'voicechat-bukkit-2.5.0.jar' },
      { enabled: 0, project_slug: 'bluemap', filename: 'BlueMap-5.0.0.jar' },
    ]);
    expect(fallbackPorts).toEqual(
      expect.arrayContaining([
        { hostPort: 19132, containerPort: 19132, protocol: 'udp' },
        { hostPort: 24454, containerPort: 24454, protocol: 'udp' },
      ]),
    );
    expect(fallbackPorts.some((p) => p.hostPort === 8100)).toBe(false);
    expect((await power(t.app, token, legacyId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, legacyId, 'online');
    const migratedRow = t.app.ctx.servers.getServerRow(legacyId)!;
    expect(migratedRow).toBeTruthy();
    expect(migratedRow.container_id).not.toBe(oldContainerId);
    expect(await hasPort(8100, 'tcp', legacyId)).toBe(true);
    expect(await hasPort(19132, 'udp', legacyId)).toBe(true);
    expect(await hasPort(24454, 'udp', legacyId)).toBe(true);
    expect(fs.readFileSync(path.join(legacyDir, 'legacy-marker.txt'), 'utf8')).toBe('keep');
    await power(t.app, token, legacyId, 'stop');
    await waitForState(t.app, token, legacyId, 'offline');
  });

  // ---------------------------------------------------------------- add-on safety & history

  it('reports plugin safety (checksums, manual uploads, declared permissions) and plugin history', async () => {
    // A plugin jar containing plugin.yml with one default-true and one default-op permission.
    const pluginYml = [
      'name: SafetyPlugin',
      'version: 1.2.3',
      'main: com.example.SafetyPlugin',
      'permissions:',
      '  safety.everyone:',
      '    default: true',
      '  safety.admins:',
      '    default: op',
      '',
    ].join('\n');
    const jar = buildRawZip([
      { name: 'plugin.yml', data: pluginYml },
      { name: 'com/example/SafetyPlugin.class', data: 'fake-class-bytes' },
    ]);
    const body = multipartBody({}, [{ field: 'file', filename: 'SafetyPlugin.jar', content: jar }]);
    const upload = await t.app.inject({ method: 'POST', url: `/api/servers/${serverId}/addons/upload`, headers: { ...authHeaders(token), ...body.headers }, payload: body.payload });
    expect(upload.statusCode, upload.body).toBe(201);
    expect(upload.json().uploaded).toBe('SafetyPlugin.jar');

    const safety = await req('GET', `/api/servers/${serverId}/addons/safety`);
    expect(safety.statusCode).toBe(200);
    expect(safety.json().kind).toBe('plugin');
    const entry = (safety.json().addons as Array<Record<string, unknown>>).find((a) => a.filename === 'SafetyPlugin.jar')!;
    expect(entry).toMatchObject({
      filename: 'SafetyPlugin.jar',
      enabled: true,
      source: 'manual',
      exists: true,
      // Manual uploads have no recorded Modrinth checksum, so "verified" is unknown (null).
      verified: null,
      storedSha512: null,
      metaLoaded: true,
      declaredName: 'SafetyPlugin',
      declaredVersion: '1.2.3',
      permissionCount: 2,
      defaultTruePermissions: ['safety.everyone'],
    });
    const warnings = entry.warnings as Array<{ level: string; message: string }>;
    expect(warnings.some((w) => w.level === 'medium' && /Manually uploaded/i.test(w.message))).toBe(true);
    expect(warnings.some((w) => w.level === 'medium' && w.message.includes('safety.everyone'))).toBe(true);
    expect(warnings.some((w) => w.level === 'info' && w.message.includes('safety.admins'))).toBe(true);

    // Install a plugin through the normal Modrinth flow (records a sha512 checksum) and check it verifies cleanly.
    const modRow = t.app.ctx.servers.getServerRow(serverId)!;
    const resolved = await t.app.ctx.modrinth.resolveInstall(modRow, 'vault', null);
    const installed = await t.app.ctx.modrinth.installResolved(modRow, resolved, undefined);
    const vaultFile = installed[0]!.filename;
    const vaultDir = t.app.ctx.modrinth.addonsDir(modRow);
    const clean = (await req('GET', `/api/servers/${serverId}/addons/safety`)).json().addons as Array<{ filename: string; verified: boolean | null; storedSha512: string | null; warnings: Array<{ level: string; message: string }> }>;
    const cleanVault = clean.find((a) => a.filename === vaultFile)!;
    expect(cleanVault.verified).toBe(true);
    expect(cleanVault.storedSha512).toMatch(/^[a-f0-9]{128}$/);
    expect(cleanVault.warnings.some((w) => w.level === 'high')).toBe(false);

    // Tamper with the file on disk -> checksum mismatch is reported as a high warning.
    const pluginsDir = vaultDir;
    fs.appendFileSync(path.join(pluginsDir, vaultFile), 'tampered');
    const tampered = (await req('GET', `/api/servers/${serverId}/addons/safety`)).json().addons as Array<{ filename: string; verified: boolean | null; warnings: Array<{ level: string; message: string }> }>;
    const tamperedEntry = tampered.find((a) => a.filename === vaultFile)!;
    expect(tamperedEntry.verified).toBe(false);
    expect(tamperedEntry.warnings.some((w) => w.level === 'high' && /checksum does not match/i.test(w.message))).toBe(true);

    // Deleting a tracked file behind the panel's back prunes its record on the next scan.
    fs.rmSync(path.join(pluginsDir, vaultFile), { force: true });
    const missing = (await req('GET', `/api/servers/${serverId}/addons/safety`)).json().addons as Array<{ filename: string; exists: boolean; verified: boolean | null; warnings: Array<{ level: string; message: string }> }>;
    expect(missing.find((a) => a.filename === vaultFile)).toBeUndefined(); // syncFiles prunes records whose file vanished

    // History includes uploads, bundle installs, enable/disable and deletes with actor names.
    const history = await req('GET', `/api/servers/${serverId}/addons/history`);
    expect(history.statusCode).toBe(200);
    const actions = (history.json().history as Array<{ action: string; filename: string; actor: string }>).map((h) => h.action);
    expect(actions).toContain('upload');
    expect(actions).toContain('install');
    const uploadEntry = (history.json().history as Array<{ action: string; filename: string; actor: string; sha512: string | null }>).find((h) => h.action === 'upload')!;
    expect(uploadEntry).toMatchObject({ filename: 'SafetyPlugin.jar', actor: 'admin' });
    expect(uploadEntry.sha512).toMatch(/^[a-f0-9]{128}$/);
    expect((await req('GET', `/api/servers/${serverId}/addons/history`, undefined, bobToken)).statusCode).toBe(404);
    expect((await req('GET', `/api/servers/${serverId}/addons/safety`, undefined, bobToken)).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------- clone

  it('clones a stopped server with its files, settings and add-ons into a new server owned by the caller', async () => {
    // Configure some copied settings on the source server first.
    const jvm = await req('PUT', `/api/servers/${serverId}/jvm`, { aikarFlags: true, customJvmArgs: '-XX:+UseG1GC -XX:MaxGCPauseMillis=120' });
    expect(jvm.statusCode).toBe(200);
    fs.mkdirSync(path.join(serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'clone-world');
    fs.writeFileSync(path.join(serverDir, 'plugins', 'manual.txt'), 'keep me');
    fs.mkdirSync(path.join(serverDir, '.realmpanel', 'backups'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, '.realmpanel', 'backups', 'big.bin'), 'do not copy');
    fs.mkdirSync(path.join(serverDir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'logs', 'latest.log'), 'do not copy');

    const port = await nextPort(t.app, token);
    const cloned = await req('POST', `/api/servers/${serverId}/clone`, { name: 'Cloned Server', port });
    expect(cloned.statusCode, cloned.body).toBe(201);
    const clone = cloned.json().server as Record<string, unknown>;
    expect(clone.id).not.toBe(serverId);
    expect(clone).toMatchObject({ name: 'Cloned Server', port, installState: 'ready', type: 'paper', mcVersion: '1.21.11', aikarFlags: true, customJvmArgs: '-XX:+UseG1GC -XX:MaxGCPauseMillis=120' });
    const cloneId = clone.id as string;
    const cloneDir = t.app.ctx.servers.serverDir(cloneId);
    expect(fs.readFileSync(path.join(cloneDir, 'world', 'level.dat'), 'utf8')).toBe('clone-world');
    expect(fs.readFileSync(path.join(cloneDir, 'plugins', 'manual.txt'), 'utf8')).toBe('keep me');
    // Internal backups/logs and container-independent runtime state are not copied.
    expect(fs.existsSync(path.join(cloneDir, '.realmpanel'))).toBe(false);
    expect(fs.existsSync(path.join(cloneDir, 'logs'))).toBe(false);
    // Add-on records are copied so they remain managed.
    const srcRows = t.app.ctx.db.prepare('SELECT project_id FROM addons WHERE server_id = ? ORDER BY project_id').all(serverId) as Array<{ project_id: string }>;
    const cloneRows = t.app.ctx.db.prepare('SELECT project_id FROM addons WHERE server_id = ? ORDER BY project_id').all(cloneId) as Array<{ project_id: string }>;
    expect(srcRows.length).toBeGreaterThan(0);
    expect(cloneRows).toEqual(srcRows);
    expect(t.app.ctx.servers.getServerRow(cloneId)?.user_id).toBe(t.app.ctx.servers.getServerRow(serverId)?.user_id);
    // Cloning is audited.
    expect(t.app.ctx.db.prepare("SELECT id FROM audit_log WHERE action = 'server.clone' AND server_id = ?").get(cloneId)).toBeTruthy();

    // Port checks: an already-assigned port and a duplicate name are rejected.
    const takenPort = await req('POST', `/api/servers/${serverId}/clone`, { name: 'Port clash', port });
    expect(takenPort.statusCode).toBe(409);
    expect(takenPort.json().code).toBe('PORT_IN_USE');
    expect((await req('POST', `/api/servers/${serverId}/clone`, { name: '   ', port: await nextPort(t.app, token) })).statusCode).toBe(400);

    // Cannot clone a running server.
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const running = await req('POST', `/api/servers/${serverId}/clone`, { name: 'Running clone', port: await nextPort(t.app, token) });
    expect(running.statusCode).toBe(409);
    expect(running.json().code).toBe('SERVER_RUNNING');
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');

    // Only the owner can clone: Bob gets 404, and a Viewer gets 403 on their own server.
    const cloneBob = await req('POST', `/api/servers/${serverId}/clone`, { name: 'Bob clone', port: await nextPort(t.app, token) }, bobToken);
    expect(cloneBob.statusCode).toBe(404);
    const viewerRole = await req('POST', '/api/roles', { name: 'Clone Only', permissions: ['server.view', 'server.clone'] });
    expect(viewerRole.statusCode).toBe(201);
    await req('PATCH', `/api/users/${(t.app.ctx.db.prepare("SELECT id FROM users WHERE username = 'viewer1'").get() as { id: string }).id}`, { role: viewerRole.json().role.key });
    const viewerClone = await req('POST', `/api/servers/${bobServerId}/clone`, { name: 'Nope', port: await nextPort(t.app, token) }, viewerToken);
    expect(viewerClone.statusCode).toBe(404); // not their server
    // Bob can clone his own server.
    const bobPort = await nextPort(t.app, bobToken);
    const bobClone = await req('POST', `/api/servers/${bobServerId}/clone`, { name: 'Bob Clone', port: bobPort }, bobToken);
    expect(bobClone.statusCode, bobClone.body).toBe(201);
    expect(fs.existsSync(path.join(bobDir, '..', bobClone.json().server.id as string))).toBe(true);
  });
});
