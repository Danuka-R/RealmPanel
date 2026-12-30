import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authHeaders,
  createServer,
  createTestApp,
  multipartBody,
  setupAdmin,
  type TestApp,
} from './helpers.js';

const JAR = (text: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text)]);

describe('add-ons: manual upload, enable/disable, delete, Modrinth search, dependency resolution, install and update', () => {
  let t: TestApp;
  let token: string;
  let paperId: string;
  let fabricId: string;
  let forgeId: string;
  let vanillaId: string;
  let paperDir: string;
  let fabricDir: string;
  let forgeDir: string;

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    paperId = (await createServer(t.app, token, { name: 'Paper Plugins', type: 'paper', mcVersion: '1.21.11' })).id as string;
    fabricId = (await createServer(t.app, token, { name: 'Fabric Mods', type: 'fabric', mcVersion: '1.21.11' })).id as string;
    forgeId = (await createServer(t.app, token, { name: 'Forge Mods', type: 'forge', mcVersion: '1.21.11' })).id as string;
    vanillaId = (await createServer(t.app, token, { name: 'Plain Vanilla', type: 'vanilla', mcVersion: '1.21.11' })).id as string;
    paperDir = t.app.ctx.servers.serverDir(paperId);
    fabricDir = t.app.ctx.servers.serverDir(fabricId);
    forgeDir = t.app.ctx.servers.serverDir(forgeId);
  });

  afterAll(async () => {
    await t.close();
  });

  const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  const uploadAddon = (serverId: string, filename: string, content: Buffer, field = 'file') => {
    const body = multipartBody({}, [{ field, filename, content }]);
    return t.app.inject({ method: 'POST', url: `/api/servers/${serverId}/addons/upload`, headers: { ...authHeaders(token), ...body.headers }, payload: body.payload });
  };

  it('reports no add-on support for Vanilla servers', async () => {
    const list = await req('GET', `/api/servers/${vanillaId}/addons`);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ kind: null, folder: null, addons: [], supportsModrinth: false });

    const search = await req('GET', `/api/servers/${vanillaId}/modrinth/search?query=luck`);
    expect(search.statusCode).toBe(400);
    expect(search.json().code).toBe('NO_ADDON_SUPPORT');
    const resolve = await req('POST', `/api/servers/${vanillaId}/modrinth/resolve`, { projectId: 'luckperms' });
    expect(resolve.statusCode).toBe(400);
    expect(resolve.json().code).toBe('NO_ADDON_SUPPORT');
    expect((await uploadAddon(vanillaId, 'thing.jar', JAR('x'))).statusCode).toBe(400);
  });

  it('searches Modrinth with the right facets, icons and compatibility flags', async () => {
    const res = await req('GET', `/api/servers/${paperId}/modrinth/search?query=luck`);
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data).toMatchObject({ folder: 'plugins', projectType: 'plugin', mcVersion: '1.21.11' });
    expect(data.loaders).toEqual(['paper', 'spigot', 'bukkit']);
    const lp = data.hits.find((h: { project_id: string }) => h.project_id === 'luckperms');
    // Modrinth reports project_type "mod" for every project; all_project_types is what marks it as a plugin.
    expect(lp).toMatchObject({
      title: 'LuckPerms',
      icon_url: 'https://cdn.modrinth.com/data/luckperms/icon.png',
      installed: false,
      compatible: true,
      project_type: 'mod',
      all_project_types: ['plugin'],
    });

    // Compatible-only search sends version + loader facets to Modrinth.
    const lastUrl = new URL(t.upstream.calls.filter((c) => c.includes('api.modrinth.com/v2/search')).pop()!);
    const facets = JSON.parse(lastUrl.searchParams.get('facets')!) as string[][];
    expect(facets).toContainEqual(['project_type:plugin']);
    expect(facets).toContainEqual(['versions:1.21.11']);
    expect(facets).toContainEqual(['categories:paper', 'categories:spigot', 'categories:bukkit']);
    expect(lastUrl.searchParams.get('query')).toBe('luck');

    // With the incompatible toggle, Modrinth is queried without version/loader facets and each hit gets a compatible flag.
    const all = await req('GET', `/api/servers/${paperId}/modrinth/search?query=&showIncompatible=1&limit=50`);
    expect(all.statusCode).toBe(200);
    const allFacets = JSON.parse(new URL(t.upstream.calls.filter((c) => c.includes('api.modrinth.com/v2/search')).pop()!).searchParams.get('facets')!) as string[][];
    expect(allFacets).toEqual([['project_type:plugin']]);
    const hits = all.json().hits as Array<{ project_id: string; compatible: boolean; project_type: string; all_project_types: string[] }>;
    expect(hits.find((h) => h.project_id === 'luckperms')).toMatchObject({ compatible: true, all_project_types: ['plugin'] });
    expect(hits.find((h) => h.project_id === 'essentialsx')?.compatible).toBe(true);
    // Projects that ship both a plugin and a mod build are compatible with either kind of server.
    expect(hits.find((h) => h.project_id === 'worldedit')).toMatchObject({ compatible: true, all_project_types: ['mod', 'plugin'] });
    // Projects that only exist for an older game version are still listed, but marked incompatible.
    expect(hits.find((h) => h.project_id === 'old-plugin')?.compatible).toBe(false);
    // Mod-only projects are not returned at all when browsing for a plugin server.
    expect(hits.find((h) => h.project_id === 'sodium')).toBeUndefined();

    // Mods on a Fabric server: project type and loader differ.
    const mods = await req('GET', `/api/servers/${fabricId}/modrinth/search?query=sodium`);
    expect(mods.json()).toMatchObject({ folder: 'mods', projectType: 'mod', loaders: ['fabric'] });
    expect(mods.json().hits[0]).toMatchObject({ project_id: 'sodium', icon_url: 'https://cdn.modrinth.com/data/sodium/icon.png' });
    const modFacets = JSON.parse(new URL(t.upstream.calls.filter((c) => c.includes('api.modrinth.com/v2/search')).pop()!).searchParams.get('facets')!) as string[][];
    expect(modFacets).toContainEqual(['project_type:mod']);
    expect(modFacets).toContainEqual(['categories:fabric']);
  });

  it('resolves the main file and required dependencies before installing', async () => {
    const res = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'essentialsx' });
    expect(res.statusCode, res.body).toBe(200);
    const resolved = res.json().resolved;
    expect(resolved.main).toMatchObject({ projectId: 'essentialsx', versionId: 'ess-v2', versionNumber: '2.21.0', filename: 'essentialsx-2.21.0.jar', role: 'main' });
    expect(resolved.dependencies).toHaveLength(1);
    expect(resolved.dependencies[0]).toMatchObject({ projectId: 'vault', title: 'Vault', versionId: 'vault-v1', role: 'required' });
    expect(resolved.missing).toEqual([]);
    expect(resolved.folder).toBe('plugins');
    // Nothing is installed by resolve alone.
    expect((await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons).toEqual([]);

    // Explicit version selection.
    const pinned = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'essentialsx', versionId: 'ess-v1' });
    expect(pinned.statusCode).toBe(200);
    expect(pinned.json().resolved.main.versionNumber).toBe('2.20.1');

    // A required dependency that does not exist on Modrinth is reported as missing, not silently ignored.
    const ghost = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'ghost-addon' });
    expect(ghost.statusCode).toBe(200);
    expect(ghost.json().resolved.missing).toEqual([{ projectId: 'missing-dep', title: 'missing-dep' }]);
  });

  it('rejects wrong project types, incompatible versions, mismatched version ids and unknown projects', async () => {
    const wrongType = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'sodium' });
    expect(wrongType.statusCode).toBe(400);
    expect(wrongType.json().code).toBe('WRONG_PROJECT_TYPE');
    const noCompat = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'old-plugin' });
    expect(noCompat.statusCode).toBe(400);
    expect(noCompat.json().code).toBe('NO_COMPATIBLE_VERSION');
    const mismatch = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'luckperms', versionId: 'vault-v1' });
    expect(mismatch.statusCode).toBe(400);
    const unknown = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'no-such-project' });
    expect(unknown.statusCode).toBe(404);
    const badId = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: '../etc' });
    expect(badId.statusCode).toBe(400);
  });

  it('picks the plugin or mod build of a project that is published as both', async () => {
    // WorldEdit exists as a plugin (paper/bukkit/spigot) and as a Fabric mod. Modrinth's project endpoint
    // says "mod" for both, so the platform loaders decide, and the file is chosen for the server's loader.
    const onPaper = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'worldedit' });
    expect(onPaper.statusCode, onPaper.body).toBe(200);
    expect(onPaper.json().resolved).toMatchObject({ folder: 'plugins' });
    expect(onPaper.json().resolved.main).toMatchObject({ versionId: 'we-paper-v1', filename: 'worldedit-7.4.0.jar', role: 'main' });

    const onFabric = await req('POST', `/api/servers/${fabricId}/modrinth/resolve`, { projectId: 'worldedit' });
    expect(onFabric.statusCode, onFabric.body).toBe(200);
    expect(onFabric.json().resolved).toMatchObject({ folder: 'mods' });
    expect(onFabric.json().resolved.main).toMatchObject({ versionId: 'we-fabric-v1', filename: 'worldedit-7.4.0-fabric.jar', role: 'main' });
  });

  it('installs the main add-on together with its dependencies after verification', async () => {
    const res = await req('POST', `/api/servers/${paperId}/modrinth/install`, { projectId: 'essentialsx' });
    expect(res.statusCode, res.body).toBe(201);
    const installed = res.json().installed as Array<{ project_id: string; filename: string; source: string; enabled: number; version_number: string }>;
    expect(installed.map((a) => a.filename)).toEqual(['essentialsx-2.21.0.jar', 'vault-1.7.3.jar']);
    for (const a of installed) {
      expect(a.source).toBe('modrinth');
      expect(a.enabled).toBe(1);
    }
    const pluginsDir = path.join(paperDir, 'plugins');
    expect(fs.readdirSync(pluginsDir).sort()).toEqual(['essentialsx-2.21.0.jar', 'vault-1.7.3.jar']);
    // Downloaded bytes are the Modrinth files.
    expect(fs.readFileSync(path.join(pluginsDir, 'vault-1.7.3.jar'))).toEqual(JAR('modrinth-jar:vault:vault-v1'));
    // No temp part files left behind.
    expect(fs.readdirSync(pluginsDir).filter((f) => f.endsWith('.part'))).toEqual([]);

    const listed = res.json().addons as Array<{ project_id: string; updateAvailable: boolean; filePresent: boolean; kind: string; iconUrl?: string; project_icon: string }>;
    expect(listed.map((a) => a.project_id).sort()).toEqual(['essentialsx', 'vault']);
    expect(listed.every((a) => a.updateAvailable === false && a.filePresent === true)).toBe(true);

    // Resolving again now reports Vault as already installed instead of a dependency.
    const again = await req('POST', `/api/servers/${paperId}/modrinth/resolve`, { projectId: 'essentialsx' });
    expect(again.json().resolved.dependencies).toEqual([]);
    expect(again.json().resolved.alreadyInstalled).toEqual([{ projectId: 'vault', title: 'Vault' }]);

    // Search results now flag the installed project.
    const search = await req('GET', `/api/servers/${paperId}/modrinth/search?query=luck`);
    expect(search.json().hits.find((h: { project_id: string }) => h.project_id === 'luckperms').installed).toBe(false);

    const audit = t.app.ctx.audit.list({ action: 'addon.install', limit: 10 });
    expect(audit.entries.filter((e) => e.server_id === paperId).length).toBe(2);
  });

  it('refuses to install a file whose checksum does not match and leaves nothing behind', async () => {
    const res = await req('POST', `/api/servers/${paperId}/modrinth/install`, { projectId: 'tampered' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('CHECKSUM_MISMATCH');
    const pluginsDir = path.join(paperDir, 'plugins');
    expect(fs.readdirSync(pluginsDir).some((f) => f.includes('tampered'))).toBe(false);
    const rows = t.app.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ? AND project_id = ?').all(paperId, 'tampered');
    expect(rows).toEqual([]);
  });

  it('shows an update badge for outdated Modrinth add-ons and updates them in one click', async () => {
    const installOld = await req('POST', `/api/servers/${paperId}/modrinth/install`, { projectId: 'luckperms', versionId: 'lp-v1' });
    expect(installOld.statusCode, installOld.body).toBe(201);
    expect(fs.existsSync(path.join(paperDir, 'plugins', 'luckperms-5.4.100.jar'))).toBe(true);

    // Search now marks luckperms as installed.
    const search = await req('GET', `/api/servers/${paperId}/modrinth/search?query=luck`);
    expect(search.json().hits.find((h: { project_id: string }) => h.project_id === 'luckperms').installed).toBe(true);

    const list = await req('GET', `/api/servers/${paperId}/addons`);
    expect(list.statusCode).toBe(200);
    const lp = (list.json().addons as Array<Record<string, unknown>>).find((a) => a.project_id === 'luckperms')!;
    expect(lp).toMatchObject({ version_number: '5.4.100', updateAvailable: true, latestVersionId: 'lp-v2', latestVersionNumber: '5.4.140', latestVersionDate: '2026-01-01T00:00:00.000Z' });
    const vault = (list.json().addons as Array<Record<string, unknown>>).find((a) => a.project_id === 'vault')!;
    expect(vault.updateAvailable).toBe(false);
    expect(list.json().supportsModrinth).toBe(true);

    // Add-ons already on the newest version cannot be "updated" to anything newer, but the endpoint is idempotent.
    const noop = await req('POST', `/api/servers/${paperId}/addons/${vault.id as string}/update`);
    expect(noop.statusCode).toBe(200);

    const upd = await req('POST', `/api/servers/${paperId}/addons/${lp.id as string}/update`);
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json().addon).toMatchObject({ version_id: 'lp-v2', version_number: '5.4.140', filename: 'luckperms-5.4.140.jar' });
    const pluginsDir = path.join(paperDir, 'plugins');
    expect(fs.existsSync(path.join(pluginsDir, 'luckperms-5.4.140.jar'))).toBe(true);
    expect(fs.existsSync(path.join(pluginsDir, 'luckperms-5.4.100.jar'))).toBe(false);
    expect(fs.readFileSync(path.join(pluginsDir, 'luckperms-5.4.140.jar'))).toEqual(JAR('modrinth-jar:luckperms:lp-v2'));

    const after = await req('GET', `/api/servers/${paperId}/addons`);
    const lpAfter = (after.json().addons as Array<Record<string, unknown>>).find((a) => a.project_id === 'luckperms')!;
    expect(lpAfter).toMatchObject({ updateAvailable: false, version_number: '5.4.140' });

    const audit = t.app.ctx.audit.list({ action: 'addon.update', limit: 10 });
    expect(audit.entries.some((e) => e.server_id === paperId)).toBe(true);
  });

  it('disables and enables add-ons by renaming the file, keeping manual files in sync', async () => {
    const list = await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`);
    const vault = (list.json().addons as Array<{ id: string; filename: string; enabled: number; source: string }>).find((a) => a.filename === 'vault-1.7.3.jar')!;
    const pluginsDir = path.join(paperDir, 'plugins');

    const off = await req('POST', `/api/servers/${paperId}/addons/${vault.id}/toggle`, {});
    expect(off.statusCode).toBe(200);
    expect(off.json().addon.enabled).toBe(0);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar.disabled'))).toBe(true);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar'))).toBe(false);

    // Explicit toggle is idempotent.
    const stillOff = await req('POST', `/api/servers/${paperId}/addons/${vault.id}/toggle`, { enabled: false });
    expect(stillOff.statusCode).toBe(200);
    expect(stillOff.json().addon.enabled).toBe(0);

    // A restart-time file scan keeps the disabled state.
    t.app.ctx.modrinth.syncFiles(t.app.ctx.servers.getServerRow(paperId)!);
    const listed = (await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons as Array<{ id: string; enabled: number; filePresent: boolean }>;
    expect(listed.find((a) => a.id === vault.id)).toMatchObject({ enabled: 0, filePresent: true });

    const on = await req('POST', `/api/servers/${paperId}/addons/${vault.id}/toggle`, {});
    expect(on.json().addon.enabled).toBe(1);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar'))).toBe(true);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar.disabled'))).toBe(false);

    // Manually dropped files appear in the list; manual add-ons cannot be "updated" from Modrinth.
    fs.writeFileSync(path.join(pluginsDir, 'hand-installed.jar'), JAR('manual'));
    fs.writeFileSync(path.join(pluginsDir, 'turned-off.jar.disabled'), JAR('manual-off'));
    const synced = (await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons as Array<{ id: string; filename: string; source: string; enabled: number }>;
    expect(synced.find((a) => a.filename === 'hand-installed.jar')).toMatchObject({ source: 'manual', enabled: 1 });
    expect(synced.find((a) => a.filename === 'turned-off.jar')).toMatchObject({ source: 'manual', enabled: 0 });
    const manual = synced.find((a) => a.filename === 'hand-installed.jar')!;
    const updManual = await req('POST', `/api/servers/${paperId}/addons/${manual.id}/update`);
    expect(updManual.statusCode).toBe(400);

    // Removing a jar by hand is reflected after sync.
    fs.rmSync(path.join(pluginsDir, 'hand-installed.jar'));
    const afterSync = (await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons as Array<{ filename: string }>;
    expect(afterSync.some((a) => a.filename === 'hand-installed.jar')).toBe(false);
    fs.rmSync(path.join(pluginsDir, 'turned-off.jar.disabled'), { force: true });

    const audit = t.app.ctx.audit.list({ action: 'addon.toggle', limit: 10 });
    // Disable + enable were recorded (the no-op toggle did not change anything).
    expect(audit.entries.filter((e) => e.server_id === paperId).length).toBe(2);
  });

  it('uploads plugins and mods by hand and validates the files', async () => {
    const ok = await uploadAddon(paperId, 'My Plugin 1.0.jar', JAR('my plugin'));
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().uploaded).toBe('My Plugin 1.0.jar');
    expect(fs.readFileSync(path.join(paperDir, 'plugins', 'My Plugin 1.0.jar'))).toEqual(JAR('my plugin'));
    const uploaded = (ok.json().addons as Array<{ filename: string; source: string; enabled: number }>).find((a) => a.filename === 'My Plugin 1.0.jar');
    expect(uploaded).toMatchObject({ source: 'manual', enabled: 1 });

    // Field alias "addon" also works, and a mod goes to the mods folder.
    const mod = await uploadAddon(fabricId, 'cool-mod.jar', JAR('mod'), 'addon');
    expect(mod.statusCode).toBe(201);
    expect(fs.existsSync(path.join(fabricDir, 'mods', 'cool-mod.jar'))).toBe(true);
    expect((await req('GET', `/api/servers/${fabricId}/addons?checkUpdates=0`)).json()).toMatchObject({ kind: 'mod', folder: 'mods' });

    // Not a zip/jar.
    const notJar = await uploadAddon(paperId, 'notes.txt', Buffer.from('hello'));
    expect(notJar.statusCode).toBe(400);
    const notZip = await uploadAddon(paperId, 'fake.jar', Buffer.from('this is not a zip archive'));
    expect(notZip.statusCode).toBe(400);
    const empty = await uploadAddon(paperId, 'empty.jar', Buffer.alloc(0));
    expect(empty.statusCode).toBe(400);
    // Filenames with directories are stripped to the base name and must still be safe jar names.
    const traversal = await uploadAddon(paperId, '../../evil.jar', JAR('evil'));
    if (traversal.statusCode === 201) {
      expect(fs.existsSync(path.join(paperDir, 'plugins', 'evil.jar'))).toBe(true);
      expect(fs.existsSync(path.join(paperDir, 'evil.jar'))).toBe(false);
      expect(fs.existsSync(path.join(paperDir, '..', 'evil.jar'))).toBe(false);
      fs.rmSync(path.join(paperDir, 'plugins', 'evil.jar'), { force: true });
    } else {
      expect(traversal.statusCode).toBe(400);
    }
    const badChars = await uploadAddon(paperId, 'weird;name$.jar', JAR('x'));
    expect(badChars.statusCode).toBe(400);
    expect((await uploadAddon(paperId, 'thing.exe', JAR('x'))).statusCode).toBe(400);

    // Re-uploading the same name replaces the file and does not duplicate the row.
    await uploadAddon(paperId, 'replace-me.jar', JAR('first'));
    const second = await uploadAddon(paperId, 'replace-me.jar', JAR('second'));
    expect(second.statusCode).toBe(201);
    expect(fs.readFileSync(path.join(paperDir, 'plugins', 'replace-me.jar'))).toEqual(JAR('second'));
    const rows = t.app.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND filename = ?').all(paperId, 'replace-me.jar');
    expect(rows).toHaveLength(1);
  });

  it('installs Fabric mods with required dependencies and Forge mods from the matching loader', async () => {
    const lithium = await req('POST', `/api/servers/${fabricId}/modrinth/install`, { projectId: 'lithium' });
    expect(lithium.statusCode, lithium.body).toBe(201);
    const names = (lithium.json().installed as Array<{ filename: string }>).map((i) => i.filename);
    expect(names).toEqual(['lithium-0.15.0.jar', 'sodium-0.7.2.jar']);
    expect(fs.readdirSync(path.join(fabricDir, 'mods')).filter((f) => f.startsWith('lithium') || f.startsWith('sodium')).sort()).toEqual(['lithium-0.15.0.jar', 'sodium-0.7.2.jar']);

    // Sodium is installed now: resolving lithium again lists it as already installed.
    const again = await req('POST', `/api/servers/${fabricId}/modrinth/resolve`, { projectId: 'lithium' });
    expect(again.json().resolved.dependencies).toEqual([]);
    expect(again.json().resolved.alreadyInstalled.map((a: { projectId: string }) => a.projectId)).toEqual(['sodium']);

    // JEI exists for Fabric, Forge and NeoForge; each server gets the file built for its own loader.
    const jeiForge = await req('POST', `/api/servers/${forgeId}/modrinth/install`, { projectId: 'jei' });
    expect(jeiForge.statusCode, jeiForge.body).toBe(201);
    expect(jeiForge.json().installed[0]).toMatchObject({ filename: 'jei-19.20.0.jar', version_id: 'jei-forge-v1' });
    expect(fs.existsSync(path.join(forgeDir, 'mods', 'jei-19.20.0.jar'))).toBe(true);
    const jeiFabric = await req('POST', `/api/servers/${fabricId}/modrinth/install`, { projectId: 'jei' });
    expect(jeiFabric.json().installed[0]).toMatchObject({ filename: 'jei-19.20.0-fabric.jar', version_id: 'jei-fabric-v1' });
  });

  it('deletes add-ons from disk and database and scopes add-on ids to their server', async () => {
    const pluginsDir = path.join(paperDir, 'plugins');
    const before = (await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons as Array<{ id: string; filename: string; project_id: string | null }>;
    const vault = before.find((a) => a.filename === 'vault-1.7.3.jar')!;

    // Using another server's add-on id through this server must fail.
    const cross = await req('POST', `/api/servers/${fabricId}/addons/${vault.id}/toggle`, {});
    expect(cross.statusCode).toBe(404);
    expect((await req('DELETE', `/api/servers/${fabricId}/addons/${vault.id}`)).statusCode).toBe(404);
    expect((await req('POST', `/api/servers/${fabricId}/addons/${vault.id}/update`)).statusCode).toBe(404);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar'))).toBe(true);

    // Deleting a disabled add-on removes the .disabled file too.
    await req('POST', `/api/servers/${paperId}/addons/${vault.id}/toggle`, { enabled: false });
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar.disabled'))).toBe(true);
    const del = await req('DELETE', `/api/servers/${paperId}/addons/${vault.id}`);
    expect(del.statusCode).toBe(200);
    expect(fs.existsSync(path.join(pluginsDir, 'vault-1.7.3.jar.disabled'))).toBe(false);
    expect((await req('DELETE', `/api/servers/${paperId}/addons/${vault.id}`)).statusCode).toBe(404);

    const after = (await req('GET', `/api/servers/${paperId}/addons?checkUpdates=0`)).json().addons as Array<{ id: string }>;
    expect(after.some((a) => a.id === vault.id)).toBe(false);
    const audit = t.app.ctx.audit.list({ action: 'addon.delete', limit: 10 });
    expect(audit.entries.some((e) => e.server_id === paperId)).toBe(true);
  });
});
