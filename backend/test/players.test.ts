import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { offlineUuid } from '../src/services/players.js';
import { parseLeaveLine } from '../src/services/servers.js';
import {
  USER_PASSWORD,
  authHeaders,
  createServer,
  createTestApp,
  createUser,
  login,
  power,
  setupAdmin,
  waitFor,
  waitForState,
  type TestApp,
} from './helpers.js';

const NOTCH_UUID = '069a79f4-44e9-4726-a5be-fca90e38aaf5';
const JEB_UUID = '853c80ef-3c37-49fd-aa49-938b674adae6';

describe('player lists: whitelist, ops, bans, mutes, history, import/export, shared blacklist, anti-bot & lockdown', () => {
  let t: TestApp;
  let token: string;
  let bobToken: string;
  let viewerToken: string;
  let helperToken: string;
  let serverId: string;
  let serverDir: string;
  let bobServerId: string;
  let viewerServerId: string;
  let helperServerId: string;

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, tk = token) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  const manage = async (sid = serverId, tk = token) => {
    const res = await req('GET', `/api/servers/${sid}/players/manage`, undefined, tk);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    await createUser(t.app, token, 'bob', USER_PASSWORD, 'user');
    bobToken = await login(t.app, 'bob', USER_PASSWORD);
    const viewer = await createUser(t.app, token, 'viewer1', USER_PASSWORD, 'viewer');
    viewerToken = await login(t.app, 'viewer1', USER_PASSWORD);
    const helper = await createUser(t.app, token, 'helper1', USER_PASSWORD, 'helper');
    helperToken = await login(t.app, 'helper1', USER_PASSWORD);

    serverId = (await createServer(t.app, token, { name: 'Players Paper', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    bobServerId = (await createServer(t.app, bobToken, { name: 'Bob Players', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    viewerServerId = (await createServer(t.app, token, { name: 'Viewer Players', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    helperServerId = (await createServer(t.app, token, { name: 'Helper Players', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(viewer.id, viewerServerId);
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(helper.id, helperServerId);
  }, 120_000);

  afterAll(async () => {
    await t.close();
  });

  // ---------------------------------------------------------------- lists CRUD

  it('manages whitelist, operators, bans, IP bans and mutes with validation and history', async () => {
    const initial = await manage();
    expect(initial).toMatchObject({
      online: [],
      serverState: 'offline',
      maxPlayers: 20,
      whitelist: [],
      ops: [],
      banned: [],
      bannedIps: [],
      mutes: [],
      blacklist: [],
      whitelistEnforced: false,
      lockdownMode: false,
    });

    // ---- whitelist
    const add = await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'notch' });
    expect(add.statusCode, add.body).toBe(201);
    // Mojang lookup resolved the real UUID and canonical spelling.
    expect(add.json()).toEqual({ ok: true, entry: { uuid: NOTCH_UUID, name: 'Notch' } });
    const wlFile = JSON.parse(fs.readFileSync(path.join(serverDir, 'whitelist.json'), 'utf8')) as Array<{ uuid: string; name: string }>;
    expect(wlFile).toEqual([{ uuid: NOTCH_UUID, name: 'Notch' }]);
    // Duplicate names are case-insensitive conflicts; bad names are rejected.
    const dup = await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'NOTCH' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('ALREADY_WHITELISTED');
    for (const bad of ['', 'has space', 'waytoolongplayername1', '<script>', 'bad-name']) {
      const res = await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: bad });
      expect(res.statusCode, bad).toBe(400);
    }
    // Unknown names fall back to the deterministic offline UUID (server offline-mode / no Mojang account).
    const offline = await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'OfflineGuy' });
    expect(offline.statusCode).toBe(201);
    expect(offline.json().entry).toEqual({ uuid: offlineUuid('OfflineGuy'), name: 'OfflineGuy' });
    const jeb = await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'jeb_' });
    expect(jeb.json().entry).toEqual({ uuid: JEB_UUID, name: 'jeb_' });
    expect((await manage()).whitelist.map((e: { name: string }) => e.name)).toEqual(['Notch', 'OfflineGuy', 'jeb_']);
    // Lookup endpoint is available to any signed-in user and validates the name.
    const lk = await req('GET', '/api/players/lookup?name=Notch', undefined, viewerToken);
    expect(lk.statusCode).toBe(200);
    expect(lk.json()).toEqual({ name: 'Notch', uuid: NOTCH_UUID, source: 'mojang' });
    const lkOffline = await req('GET', '/api/players/lookup?name=NobodyHere', undefined, viewerToken);
    expect(lkOffline.json()).toEqual({ name: 'NobodyHere', uuid: offlineUuid('NobodyHere'), source: 'offline' });
    expect((await req('GET', '/api/players/lookup?name=', undefined, viewerToken)).statusCode).toBe(400);
    expect((await req('GET', '/api/players/lookup?name=bad%20name', undefined, viewerToken)).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'GET', url: '/api/players/lookup?name=Notch' })).statusCode).toBe(401);
    // Removal (case-insensitive in the URL) works and is idempotent-safe (404 the second time).
    const rm = await req('DELETE', `/api/servers/${serverId}/players/whitelist/notch`);
    expect(rm.statusCode).toBe(200);
    expect((await req('DELETE', `/api/servers/${serverId}/players/whitelist/Notch`)).statusCode).toBe(404);
    expect((await manage()).whitelist.map((e: { name: string }) => e.name)).toEqual(['OfflineGuy', 'jeb_']);

    // ---- operators
    const op = await req('POST', `/api/servers/${serverId}/players/op`, { player: 'notch', level: 3 });
    expect(op.statusCode, op.body).toBe(200);
    expect(op.json()).toEqual({ ok: true, entry: { uuid: NOTCH_UUID, name: 'Notch', level: 3, bypassesPlayerLimit: false } });
    // Default level is 4; adding again replaces the entry instead of duplicating it.
    const op2 = await req('POST', `/api/servers/${serverId}/players/op`, { player: 'Notch' });
    expect(op2.json().entry).toMatchObject({ name: 'Notch', level: 4 });
    expect((await manage()).ops).toEqual([{ uuid: NOTCH_UUID, name: 'Notch', level: 4, bypassesPlayerLimit: false }]);
    expect(JSON.parse(fs.readFileSync(path.join(serverDir, 'ops.json'), 'utf8'))).toHaveLength(1);
    for (const level of [0, 5, 1.5]) {
      expect((await req('POST', `/api/servers/${serverId}/players/op`, { player: 'Notch', level })).statusCode).toBe(400);
    }
    expect((await req('POST', `/api/servers/${serverId}/players/deop`, { player: 'notch' })).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${serverId}/players/deop`, { player: 'notch' })).statusCode).toBe(404);
    expect((await manage()).ops).toEqual([]);

    // ---- player bans (temporary and permanent)
    const before = Date.now();
    const ban = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'notch', reason: 'Griefing\nspawn', durationMinutes: 60 });
    expect(ban.statusCode, ban.body).toBe(201);
    const entry = ban.json().entry as { uuid: string; name: string; created: string; source: string; expires: string; reason: string };
    expect(entry).toMatchObject({ uuid: NOTCH_UUID, name: 'Notch', source: 'admin', reason: 'Griefing spawn' });
    expect(Date.parse(entry.expires)).toBeGreaterThan(before + 59 * 60_000);
    expect(Date.parse(entry.expires)).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
    const permBan = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'OfflineGuy' });
    expect(permBan.statusCode).toBe(201);
    expect(permBan.json().entry).toMatchObject({ uuid: offlineUuid('OfflineGuy'), name: 'OfflineGuy', expires: 'forever', reason: 'Banned by an operator.', source: 'admin' });
    // Banning the same player again replaces the old entry; an empty duration string means permanent.
    const reban = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'Notch', reason: 'Still griefing', durationMinutes: '' });
    expect(reban.statusCode).toBe(201);
    expect(reban.json().entry).toMatchObject({ expires: 'forever', reason: 'Still griefing' });
    const bannedNow = (await manage()).banned as Array<{ name: string }>;
    expect(bannedNow.map((b) => b.name).sort()).toEqual(['Notch', 'OfflineGuy']);
    for (const bad of [0, -5, 5_256_001, 1.5, 'soon']) {
      const res = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'Notch', durationMinutes: bad });
      expect(res.statusCode, String(bad)).toBe(400);
    }
    expect((await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'Bad Name' })).statusCode).toBe(400);
    // JSON file on disk uses the vanilla format.
    const bannedFile = JSON.parse(fs.readFileSync(path.join(serverDir, 'banned-players.json'), 'utf8')) as Array<{ name: string; expires: string }>;
    expect(bannedFile.find((b) => b.name === 'Notch')?.expires).toBe('forever');
    expect((await req('POST', `/api/servers/${serverId}/players/unban`, { player: 'notch' })).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${serverId}/players/unban`, { player: 'Notch' })).statusCode).toBe(404);
    expect((await manage()).banned.map((b: { name: string }) => b.name)).toEqual(['OfflineGuy']);

    // ---- IP bans
    const ipBan = await req('POST', `/api/servers/${serverId}/players/ban-ip`, { ip: '203.0.113.7', reason: 'Bot farm', durationMinutes: 30 });
    expect(ipBan.statusCode, ipBan.body).toBe(201);
    expect(ipBan.json().entry).toMatchObject({ ip: '203.0.113.7', reason: 'Bot farm', source: 'admin' });
    expect(Date.parse(ipBan.json().entry.expires)).toBeGreaterThan(Date.now() + 29 * 60_000);
    const ipBan6 = await req('POST', `/api/servers/${serverId}/players/ban-ip`, { ip: '2001:db8::1' });
    expect(ipBan6.statusCode).toBe(201);
    expect(ipBan6.json().entry).toMatchObject({ ip: '2001:db8::1', expires: 'forever' });
    for (const bad of ['999.1.1.1', '1.2.3', 'not-an-ip', '1.2.3.4.5', '']) {
      const res = await req('POST', `/api/servers/${serverId}/players/ban-ip`, { ip: bad });
      expect(res.statusCode, bad).toBe(400);
    }
    expect((await manage()).bannedIps.map((b: { ip: string }) => b.ip).sort()).toEqual(['2001:db8::1', '203.0.113.7']);
    expect(JSON.parse(fs.readFileSync(path.join(serverDir, 'banned-ips.json'), 'utf8'))).toHaveLength(2);
    expect((await req('POST', `/api/servers/${serverId}/players/unban-ip`, { ip: '203.0.113.7' })).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${serverId}/players/unban-ip`, { ip: '203.0.113.7' })).statusCode).toBe(404);
    expect((await manage()).bannedIps.map((b: { ip: string }) => b.ip)).toEqual(['2001:db8::1']);

    // ---- mutes
    const mute = await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'Notch', reason: 'Spam', durationMinutes: 30 });
    expect(mute.statusCode, mute.body).toBe(200);
    expect(mute.json().mute).toMatchObject({ player: 'Notch', reason: 'Spam', created_by: 'admin', until: expect.any(String) });
    expect(Date.parse(mute.json().mute.until)).toBeGreaterThan(Date.now() + 29 * 60_000);
    // Muting again updates the existing mute instead of duplicating it; omitted duration means permanent.
    const mute2 = await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'notch' });
    expect(mute2.json().mute).toMatchObject({ player: 'Notch', reason: null, until: null });
    const mutes = (await manage()).mutes as Array<{ player: string; active: boolean; until: string | null }>;
    expect(mutes).toHaveLength(1);
    expect(mutes[0]).toMatchObject({ player: 'Notch', active: true, until: null });
    for (const bad of [0, 5_256_001, 'later']) {
      expect((await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'Notch', durationMinutes: bad })).statusCode).toBe(400);
    }
    expect((await req('POST', `/api/servers/${serverId}/players/unmute`, { player: 'NOTCH' })).statusCode).toBe(200);
    expect((await req('POST', `/api/servers/${serverId}/players/unmute`, { player: 'Notch' })).statusCode).toBe(404);
    expect((await manage()).mutes).toEqual([]);

    // ---- history records every change; filters work
    const hist = await req('GET', `/api/servers/${serverId}/players/history`);
    expect(hist.statusCode).toBe(200);
    const actions = (hist.json().history as Array<{ action: string; player: string }>).map((h) => h.action);
    for (const expected of ['whitelist_add', 'whitelist_remove', 'op', 'deop', 'ban', 'unban', 'ip_ban', 'ip_unban', 'mute', 'unmute']) {
      expect(actions, expected).toContain(expected);
    }
    const onlyBans = (await req('GET', `/api/servers/${serverId}/players/history?player=notch&action=ban`)).json().history as Array<{ player: string; action: string; detail: string }>;
    expect(onlyBans.length).toBe(2);
    expect(onlyBans.every((h) => h.player === 'Notch' && h.action === 'ban')).toBe(true);
    expect(onlyBans.some((h) => h.detail.includes('Still griefing') && h.detail.includes('permanent'))).toBe(true);
    const limited = (await req('GET', `/api/servers/${serverId}/players/history?limit=2`)).json().history as unknown[];
    expect(limited).toHaveLength(2);
    // The same changes are in the audit log under the "player" group.
    const audit = t.app.ctx.audit.list({ action: 'player.', limit: 100 });
    expect(audit.entries.some((e) => e.action === 'player.ban' && e.server_id === serverId)).toBe(true);
  });

  // ---------------------------------------------------------------- export / import

  it('exports and imports player lists with merge/replace modes and strict validation', async () => {
    const exp = await req('GET', `/api/servers/${serverId}/players/export`);
    expect(exp.statusCode).toBe(200);
    const data = exp.json() as Record<string, unknown>;
    expect(data).toMatchObject({ server: { id: serverId, name: 'Players Paper' } });
    expect(typeof data.exportedAt).toBe('string');
    expect(data.whitelist).toEqual([
      { uuid: offlineUuid('OfflineGuy'), name: 'OfflineGuy' },
      { uuid: JEB_UUID, name: 'jeb_' },
    ]);
    expect((data.bannedPlayers as Array<{ name: string }>).map((b) => b.name)).toEqual(['OfflineGuy']);
    expect((data.bannedIps as Array<{ ip: string }>).map((b) => b.ip)).toEqual(['2001:db8::1']);
    expect(data.ops).toEqual([]);
    expect(data.mutes).toEqual([]);

    // Replace mode swaps the lists completely.
    const replace = await req('POST', `/api/servers/${serverId}/players/import`, {
      mode: 'replace',
      data: {
        whitelist: [{ name: 'Alice' }, { name: 'alice' }, { name: 'Bob', uuid: '069a79f444e94726a5befca90e38aaf5' }],
        bannedPlayers: [{ name: 'Griefer', reason: 'Grief', expires: 'forever', source: 'old-server' }],
        bannedIps: [{ ip: '198.51.100.4' }],
        ops: [{ name: 'Alice', level: 2 }],
      },
    });
    expect(replace.statusCode, replace.body).toBe(200);
    expect(replace.json()).toEqual({ ok: true, mode: 'replace', counts: { whitelist: 2, bannedPlayers: 1, bannedIps: 1, ops: 1 } });
    let now = await manage();
    // Duplicate names in the import are collapsed; a supplied UUID is kept (formatted with dashes).
    expect(now.whitelist).toEqual([
      { uuid: offlineUuid('Alice'), name: 'Alice' },
      { uuid: NOTCH_UUID, name: 'Bob' },
    ]);
    expect(now.banned).toEqual([expect.objectContaining({ name: 'Griefer', reason: 'Grief', source: 'old-server', expires: 'forever', uuid: offlineUuid('Griefer') })]);
    expect(now.bannedIps).toEqual([expect.objectContaining({ ip: '198.51.100.4', reason: 'Banned by an operator.' })]);
    expect(now.ops).toEqual([{ uuid: offlineUuid('Alice'), name: 'Alice', level: 2, bypassesPlayerLimit: false }]);
    // Default mode is merge: existing entries stay, same names are overwritten, new names are added.
    const merge = await req('POST', `/api/servers/${serverId}/players/import`, {
      data: {
        whitelist: [{ name: 'alice' }, { name: 'Charlie', uuid: 'not-a-real-uuid-use-offline' }],
        ops: [{ name: 'Alice', level: 4 }, { name: 'Bob', level: 99 }],
        bannedPlayers: [{ name: 'Cheater' }],
      },
    });
    expect(merge.statusCode, merge.body).toBe(200);
    expect(merge.json()).toEqual({ ok: true, mode: 'merge', counts: { whitelist: 2, bannedPlayers: 1, bannedIps: 0, ops: 2 } });
    now = await manage();
    // Existing "Alice" is replaced by the imported entry (same name, case-insensitive) and the imported spelling is kept.
    expect(now.whitelist.map((e: { name: string }) => e.name)).toEqual(['Bob', 'alice', 'Charlie']);
    expect(now.whitelist.find((e: { name: string }) => e.name === 'Charlie')!.uuid).toBe(offlineUuid('Charlie'));
    // Out-of-range op levels fall back to 4 (and are not trusted from an import file).
    expect(now.ops.map((o: { name: string; level: number }) => `${o.name}:${o.level}`)).toEqual(['Alice:4', 'Bob:4']);
    expect((now.banned as Array<{ name: string }>).map((b) => b.name).sort()).toEqual(['Cheater', 'Griefer']);
    // Lists not mentioned in the import are left untouched (bannedIps stays).
    expect(now.bannedIps.map((b: { ip: string }) => b.ip)).toEqual(['198.51.100.4']);
    const importHistory = (await req('GET', `/api/servers/${serverId}/players/history?action=import`)).json().history as Array<{ detail: string }>;
    expect(importHistory.length).toBe(2);

    // Empty object is a no-op; invalid payloads are rejected without changing anything.
    const noop = await req('POST', `/api/servers/${serverId}/players/import`, { mode: 'merge', data: {} });
    expect(noop.statusCode).toBe(200);
    expect(noop.json().counts).toEqual({ whitelist: 0, bannedPlayers: 0, bannedIps: 0, ops: 0 });
    const invalidPayloads: unknown[] = [
      'not an object',
      [1, 2, 3],
      null,
      { whitelist: 'Alice' },
      { whitelist: [{ name: 'bad name!' }] },
      { ops: [{ name: 'Alice', level: 2 }, 'oops'] },
      { bannedPlayers: [{ name: 'x y' }] },
      { bannedIps: [{ ip: '999.999.999.999' }] },
      { whitelist: Array.from({ length: 5001 }, () => ({ name: 'Alice' })) },
    ];
    for (const d of invalidPayloads) {
      const res = await req('POST', `/api/servers/${serverId}/players/import`, { mode: 'merge', data: d });
      expect(res.statusCode, JSON.stringify(d)?.slice(0, 60)).toBe(400);
    }
    expect((await req('POST', `/api/servers/${serverId}/players/import`, { mode: 'bogus', data: {} })).statusCode).toBe(400);
    // A failed import must not have partially changed the whitelist.
    expect((await manage()).whitelist.map((e: { name: string }) => e.name)).toEqual(['Bob', 'alice', 'Charlie']);

    // Bob cannot import into (or export from) the admin's server; the admin cannot touch Bob's lists.
    expect((await req('POST', `/api/servers/${serverId}/players/import`, { mode: 'replace', data: {} }, bobToken)).statusCode).toBe(404);
    expect((await req('GET', `/api/servers/${bobServerId}/players/export`, undefined, token)).statusCode).toBe(404);
    expect((await req('GET', `/api/servers/${bobServerId}/players/history`, undefined, token)).statusCode).toBe(404);
    // Bob's own lists are independent.
    expect((await manage(bobServerId, bobToken)).whitelist).toEqual([]);
  });

  // ---------------------------------------------------------------- permissions

  it('enforces server.players on every list endpoint and keeps per-user isolation', async () => {
    const calls: Array<{ method: 'GET' | 'POST' | 'DELETE'; url: string; payload?: unknown; permission: string }> = [
      { method: 'GET', url: `/api/servers/${viewerServerId}/players/manage`, permission: 'server.players' },
      { method: 'GET', url: `/api/servers/${viewerServerId}/players/history`, permission: 'server.players' },
      { method: 'GET', url: `/api/servers/${viewerServerId}/players/export`, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/import`, payload: { mode: 'replace', data: {} }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/whitelist`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'DELETE', url: `/api/servers/${viewerServerId}/players/whitelist/Notch`, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/op`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/deop`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/ban`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/unban`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/ban-ip`, payload: { ip: '203.0.113.5' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/unban-ip`, payload: { ip: '203.0.113.5' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/kick`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/mute`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/players/unmute`, payload: { player: 'Notch' }, permission: 'server.players' },
      { method: 'POST', url: '/api/blacklist', payload: { kind: 'player', value: 'BadGuy' }, permission: 'server.players' },
    ];
    for (const c of calls) {
      const res = await req(c.method, c.url, c.payload, viewerToken);
      expect(res.statusCode, `${c.method} ${c.url} -> ${res.body}`).toBe(403);
      expect(res.json().code).toBe('PERMISSION_DENIED');
      expect(res.json().details.permission).toBe(c.permission);
    }
    // A Viewer may still read the shared blacklist and use the UUID lookup.
    expect((await req('GET', '/api/blacklist', undefined, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', '/api/players/lookup?name=Notch', undefined, viewerToken)).statusCode).toBe(200);
    // Nothing changed on the Viewer's own server (checked on disk/DB directly: the Viewer cannot even read the lists,
    // and the admin gets 404 for someone else's server).
    const vDir = t.app.ctx.servers.serverDir(viewerServerId);
    for (const f of ['whitelist.json', 'ops.json', 'banned-players.json', 'banned-ips.json']) {
      expect((JSON.parse(fs.readFileSync(path.join(vDir, f), 'utf8')) as unknown[]).length, f).toBe(0);
    }
    expect(t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM player_mutes WHERE server_id = ?').get(viewerServerId)).toEqual({ c: 0 });
    // A Helper has server.players on their own server but cannot touch the Viewer's or the admin's server.
    expect((await req('POST', `/api/servers/${helperServerId}/players/whitelist`, { player: 'Notch' }, helperToken)).statusCode).toBe(201);
    expect((await req('POST', `/api/servers/${viewerServerId}/players/whitelist`, { player: 'Notch' }, helperToken)).statusCode).toBe(404);
    expect((await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'Notch' }, helperToken)).statusCode).toBe(404);
    // Bob (legacy 'user') and the admin cannot touch each other's lists.
    expect((await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'Notch' }, bobToken)).statusCode).toBe(404);
    expect((await req('POST', `/api/servers/${bobServerId}/players/whitelist`, { player: 'Notch' }, token)).statusCode).toBe(404);
    expect((await req('POST', `/api/servers/${bobServerId}/players/whitelist`, { player: 'Notch' }, bobToken)).statusCode).toBe(201);
  });

  // ---------------------------------------------------------------- running server: commands, anti-bot, lockdown, blacklist

  it('kicks/mutes on a running server, enforces lockdown, the shared blacklist and anti-bot join limits', async () => {
    // ---- offline behaviour: kick needs a running server; whitelist edits still work offline.
    const offlineKick = await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'Alexa' });
    expect(offlineKick.statusCode).toBe(409);
    expect(offlineKick.json().code).toBe('SERVER_NOT_RUNNING');

    // ---- shared blacklist CRUD and validation (per panel account)
    const addBl = await req('POST', '/api/blacklist', { kind: 'player', value: 'BadGuy', reason: 'Spambot' });
    expect(addBl.statusCode, addBl.body).toBe(201);
    expect(addBl.json().entry).toMatchObject({ kind: 'player', value: 'BadGuy', reason: 'Spambot', created_by: 'admin' });
    expect((await req('POST', '/api/blacklist', { kind: 'player', value: 'badguy' })).statusCode).toBe(409);
    const addIp = await req('POST', '/api/blacklist', { kind: 'ip', value: '198.51.100.23', reason: 'Botnet' });
    expect(addIp.statusCode).toBe(201);
    expect((await req('POST', '/api/blacklist', { kind: 'ip', value: 'not-an-ip' })).statusCode).toBe(400);
    expect((await req('POST', '/api/blacklist', { kind: 'player', value: 'bad name!' })).statusCode).toBe(400);
    expect((await req('POST', '/api/blacklist', { kind: 'other', value: 'x' })).statusCode).toBe(400);
    const adminList = (await req('GET', '/api/blacklist')).json().entries as Array<{ id: string; value: string; kind: string }>;
    expect(adminList.map((e) => e.value).sort()).toEqual(['198.51.100.23', 'BadGuy']);
    // Per-user isolation: Bob and the Viewer do not see the admin's entries and cannot delete them.
    expect((await req('GET', '/api/blacklist', undefined, bobToken)).json().entries).toEqual([]);
    expect((await req('GET', '/api/blacklist', undefined, viewerToken)).json().entries).toEqual([]);
    const badGuyId = adminList.find((e) => e.value === 'BadGuy')!.id;
    expect((await req('DELETE', `/api/blacklist/${badGuyId}`, undefined, bobToken)).statusCode).toBe(404);
    expect((await req('DELETE', `/api/blacklist/${badGuyId}`, undefined, viewerToken)).statusCode).toBe(403);
    expect((await req('GET', '/api/blacklist')).json().entries).toHaveLength(2);
    // Bob's own entry is only visible to Bob.
    const bobEntry = await req('POST', '/api/blacklist', { kind: 'player', value: 'BobEnemy' }, bobToken);
    expect(bobEntry.statusCode).toBe(201);
    expect((await req('GET', '/api/blacklist', undefined, bobToken)).json().entries).toHaveLength(1);
    expect((await req('GET', '/api/blacklist')).json().entries).toHaveLength(2);
    // Deleting your own entry works; deleting it again is 404.
    expect((await req('DELETE', `/api/blacklist/${bobEntry.json().entry.id}`, undefined, bobToken)).statusCode).toBe(200);
    expect((await req('DELETE', `/api/blacklist/${bobEntry.json().entry.id}`, undefined, bobToken)).statusCode).toBe(404);

    // ---- start the server
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const cid = () => t.app.ctx.servers.getServerRow(serverId)!.container_id!;
    const logs = () => t.app.ctx.servers.getConsoleBuffer(serverId, 500);

    // ---- kick an online player
    t.runtime.joinPlayer(cid(), 'Alexa');
    await waitFor(async () => (await manage()).online.includes('Alexa'));
    const kick = await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'Alexa', reason: 'AFK at spawn' });
    expect(kick.statusCode, kick.body).toBe(200);
    expect(kick.json()).toEqual({ ok: true, command: 'kick Alexa AFK at spawn' });
    await waitFor(() => logs().some((l) => l.includes('Kicked Alexa: Kicked by an operator')));
    await waitFor(async () => !(await manage()).online.includes('Alexa'));
    // Invalid names / reason sanitisation (newlines are removed).
    expect((await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'bad name' })).statusCode).toBe(400);
    t.runtime.joinPlayer(cid(), 'Alexa');
    const kick2 = await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'Alexa', reason: 'line1\nline2' });
    expect(kick2.json().command).toBe('kick Alexa line1 line2');

    // ---- whitelist changes reload a running server's whitelist
    await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'Alexa' });
    await waitFor(() => logs().some((l) => l.includes('Reloading whitelist')));

    // ---- mute: the send-reminder command is issued while running; muted chat gets a reminder
    const mute = await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'Alexa', reason: 'Spam', durationMinutes: 10 });
    expect(mute.statusCode).toBe(200);
    await waitFor(() => logs().some((l) => l.includes('Executed command: tell Alexa You are muted: Spam')));
    t.runtime.emitLog(cid(), '<Alexa> buy gold cheap');
    await waitFor(() => logs().some((l) => l.includes('Executed command: tell Alexa You are muted: Spam.')));
    await req('POST', `/api/servers/${serverId}/players/unmute`, { player: 'Alexa' });

    // ---- lockdown kicks new joins
    expect((await req('POST', `/api/servers/${serverId}/lockdown`, { enabled: true })).statusCode).toBe(200);
    t.runtime.joinPlayer(cid(), 'Intruder');
    await waitFor(() => logs().some((l) => l.includes('Kicked Intruder: Kicked by an operator')));
    await waitFor(async () => {
      const m = await manage();
      return !m.online.includes('Intruder') && m.lockdownMode === true;
    });
    const lockHist = (await req('GET', `/api/servers/${serverId}/players/history?player=Intruder&action=lockdown_kick`)).json().history as Array<{ detail: string }>;
    expect(lockHist).toHaveLength(1);
    expect(lockHist[0]!.detail).toContain('lockdown');
    await req('POST', `/api/servers/${serverId}/lockdown`, { enabled: false });

    // ---- shared blacklist kicks on join and logs a security event
    t.runtime.joinPlayer(cid(), 'BadGuy');
    await waitFor(() => logs().some((l) => l.includes('Kicked BadGuy: Kicked by an operator')));
    await waitFor(async () => !(await manage()).online.includes('BadGuy'));
    const blHist = (await req('GET', `/api/servers/${serverId}/players/history?player=BadGuy&action=blacklist_kick`)).json().history as Array<{ detail: string }>;
    expect(blHist).toHaveLength(1);
    expect(blHist[0]!.detail).toContain('Spambot');
    expect((t.app.ctx.db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'blacklist_kick' AND detail LIKE '%BadGuy%'").get() as { c: number }).c).toBeGreaterThanOrEqual(1);

    // ---- anti-bot: join-rate limit (2 per minute) kicks the third join
    const sec = await req('PUT', `/api/servers/${serverId}/security`, { antiBotEnabled: true, antiBotMaxJoinsPerMinute: 2, antiBotWhitelistOnly: false, antiBotMinPlaytimeSec: 0 });
    expect(sec.statusCode).toBe(200);
    t.app.ctx.servers.getRuntime(serverId).recentJoins = [];
    t.runtime.joinPlayer(cid(), 'Human1');
    t.runtime.joinPlayer(cid(), 'Human2');
    await waitFor(async () => {
      const on = (await manage()).online as string[];
      return on.includes('Human1') && on.includes('Human2');
    });
    t.runtime.joinPlayer(cid(), 'Bot3');
    await waitFor(() => logs().some((l) => l.includes('Kicked Bot3: Kicked by an operator')));
    await waitFor(async () => !(await manage()).online.includes('Bot3'));
    const abHist = (await req('GET', `/api/servers/${serverId}/players/history?player=Bot3&action=antibot_kick`)).json().history as Array<{ detail: string }>;
    expect(abHist).toHaveLength(1);
    expect(abHist[0]!.detail).toContain('Join rate limit');
    expect((t.app.ctx.db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'antibot_kick' AND detail LIKE '%Bot3%'").get() as { c: number }).c).toBeGreaterThanOrEqual(1);

    // ---- anti-bot: whitelist-only mode kicks non-whitelisted players but lets Alexa (whitelisted) in
    await req('PUT', `/api/servers/${serverId}/security`, { antiBotWhitelistOnly: true, antiBotEnabled: true });
    t.runtime.joinPlayer(cid(), 'RandomGuest');
    await waitFor(() => logs().some((l) => l.includes('Kicked RandomGuest: Kicked by an operator')));
    await waitFor(async () => !(await manage()).online.includes('RandomGuest'));
    const wlKick = (await req('GET', `/api/servers/${serverId}/players/history?player=RandomGuest&action=antibot_kick`)).json().history as Array<{ detail: string }>;
    expect(wlKick[0]!.detail).toContain('whitelist-only');
    t.app.ctx.servers.getRuntime(serverId).recentJoins = [];
    t.runtime.joinPlayer(cid(), 'Alexa');
    await waitFor(async () => (await manage()).online.includes('Alexa'));

    // ---- anti-bot: quick leave after join is recorded as a suspicious event when minimum playtime is set
    await req('PUT', `/api/servers/${serverId}/security`, { antiBotWhitelistOnly: false, antiBotMinPlaytimeSec: 60 });
    t.app.ctx.servers.getRuntime(serverId).recentJoins = [];
    t.runtime.joinPlayer(cid(), 'Runner');
    await waitFor(async () => (await manage()).online.includes('Runner'));
    await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'Runner', reason: 'bye' });
    await waitFor(() => logs().some((l) => l.includes('Kicked Runner: Kicked by an operator')));
    await waitFor(async () => !(await manage()).online.includes('Runner'));
    const quickLeaves = (t.app.ctx.db.prepare("SELECT detail FROM security_events WHERE kind = 'antibot_quick_leave' AND detail LIKE '%Runner%'").all() as Array<{ detail: string }>);
    expect(quickLeaves.length).toBeGreaterThanOrEqual(1);
    const leaveHist = (await req('GET', `/api/servers/${serverId}/players/history?player=Runner&action=leave`)).json().history as Array<{ detail: string }>;
    expect(leaveHist[0]!.detail).toContain('minimum playtime');

    // ---- while running, ban kicks and unbans issue the vanilla commands
    t.runtime.joinPlayer(cid(), 'Cheater');
    await waitFor(async () => (await manage()).online.includes('Cheater'));
    const ban = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'Cheater', reason: 'Cheating', durationMinutes: 5 });
    expect(ban.statusCode).toBe(201);
    await waitFor(() => logs().some((l) => l.includes('Banned Cheater: Banned by an operator')));
    await waitFor(async () => !(await manage()).online.includes('Cheater'));
    const unban = await req('POST', `/api/servers/${serverId}/players/unban`, { player: 'Cheater' });
    expect(unban.statusCode).toBe(200);
    await waitFor(() => logs().some((l) => l.includes('Unbanned Cheater')));

    // ---- stop the server and make sure management keeps working offline
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
    expect((await req('POST', `/api/servers/${serverId}/players/whitelist`, { player: 'OfflineAdd' })).statusCode).toBe(201);
    expect((await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'OfflineAdd' })).statusCode).toBe(409);
  }, 90_000);

  it('tracks online players from real Paper console lines (including panel-prefixed logs) and kicks/bans/mutes them', async () => {
    expect((await req('PUT', `/api/servers/${serverId}/security`, { antiBotEnabled: false, antiBotWhitelistOnly: false, antiBotMinPlaytimeSec: 0 })).statusCode).toBe(200);
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const cid = () => t.app.ctx.servers.getServerRow(serverId)!.container_id!;
    const logs = () => t.app.ctx.servers.getConsoleBuffer(serverId, 500);
    const raw = (line: string) => t.runtime.emitRawLog(cid(), line);

    // Real Paper join lines, once with a leading panel/timestamp prefix and once plain.
    raw('[13:00:01] [Server thread/INFO]: PaperAlex joined the game');
    raw('[RealmPanel] [2026-12-31T13:00:02.000Z] [13:00:02] [Server thread/INFO]: PaperSteve joined the game');
    await waitFor(async () => {
      const on = (await manage()).online as string[];
      return on.includes('PaperAlex') && on.includes('PaperSteve') && on.length === 2;
    });

    // Real Paper `list` output with ANSI colors and the panel prefix.
    raw('\u001b[32m[13:00:03] [Server thread/INFO]: There are 2 of a max of 20 players online: PaperAlex, PaperSteve\u001b[0m');
    await waitFor(async () => {
      const on = (await manage()).online as string[];
      return on.length === 2 && on.includes('PaperAlex') && on.includes('PaperSteve');
    });

    // Real Paper chat line from a muted player triggers the mute reminder.
    expect((await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'PaperAlex', reason: 'Spam', durationMinutes: 10 })).statusCode).toBe(200);
    raw('[13:00:04] [Async Chat Thread - #0/INFO]: <PaperAlex> hello there');
    await waitFor(() => logs().some((l) => l.includes('Executed command: tell PaperAlex You are muted: Spam.')));

    // Real Paper leave line removes the player.
    raw('[13:00:05] [Server thread/INFO]: PaperAlex left the game');
    await waitFor(async () => !(await manage()).online.includes('PaperAlex'));

    // Real Paper `list` with zero players clears the online set too.
    raw('[13:00:06] [Server thread/INFO]: There are 0 of a max of 20 players online:');
    await waitFor(async () => (await manage()).online.length === 0);

    // Bring both back via `list`, then exercise kick / mute / ban on the parsed online players.
    raw('[13:00:07] [Server thread/INFO]: There are 2 of a max of 20 players online: PaperAlex, PaperSteve');
    await waitFor(async () => (await manage()).online.length === 2);
    // Sync the fake server's own player set so its kick/ban commands emit leave lines.
    t.runtime.joinPlayer(cid(), 'PaperAlex');
    t.runtime.joinPlayer(cid(), 'PaperSteve');
    const kick = await req('POST', `/api/servers/${serverId}/players/kick`, { player: 'PaperAlex', reason: 'AFK' });
    expect(kick.statusCode, kick.body).toBe(200);
    expect(kick.json()).toEqual({ ok: true, command: 'kick PaperAlex AFK' });
    await waitFor(async () => !(await manage()).online.includes('PaperAlex'));
    const mute = await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'PaperSteve', reason: 'Spam', durationMinutes: 5 });
    expect(mute.statusCode, mute.body).toBe(200);
    await waitFor(() => logs().some((l) => l.includes('Executed command: tell PaperSteve You are muted: Spam')));

    // A fresh join line brings PaperSteve back for the ban flow.
    raw('[13:00:08] [Server thread/INFO]: PaperSteve left the game');
    raw('[13:00:09] [Server thread/INFO]: PaperSteve joined the game');
    await waitFor(async () => (await manage()).online.includes('PaperSteve'));
    t.runtime.joinPlayer(cid(), 'PaperSteve');
    const ban = await req('POST', `/api/servers/${serverId}/players/ban`, { player: 'PaperSteve', reason: 'Cheating', durationMinutes: 10 });
    expect(ban.statusCode, ban.body).toBe(201);
    await waitFor(() => logs().some((l) => l.includes('Banned PaperSteve: Banned by an operator')));
    await waitFor(async () => !(await manage()).online.includes('PaperSteve'));
    expect((await req('POST', `/api/servers/${serverId}/players/unban`, { player: 'PaperSteve' })).statusCode).toBe(200);

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  }, 90_000);

  it('parses the exact live >.... prefixed Paper/AuthMe console stream for online players', async () => {
    expect((await req('PUT', `/api/servers/${serverId}/security`, { antiBotEnabled: false, antiBotWhitelistOnly: false, antiBotMinPlaytimeSec: 0 })).statusCode).toBe(200);
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const cid = () => t.app.ctx.servers.getServerRow(serverId)!.container_id!;
    const raw = (line: string) => t.runtime.emitRawLog(cid(), line);

    // Exact live prefix format the panel receives from the Paper container.
    raw('>....[04:14:50 INFO]: Venom_Strike69 joined the game');
    await waitFor(async () => (await manage()).online.includes('Venom_Strike69'));

    raw('>....[04:14:54 INFO]: There are 1 of a max of 20 players online: Venom_Strike69');
    await waitFor(async () => {
      const on = (await manage()).online as string[];
      return on.length === 1 && on[0] === 'Venom_Strike69';
    });

    // AuthMe confirms login; use it as an online fallback when a join line is missed.
    raw('>....[04:14:55 INFO]: [AuthMe] Venom_Strike69 logged in with session 1234567890 at /127.0.0.1');
    raw('>....[04:14:56 INFO]: [AuthMe] Alex_AuthMe logged in with session 9876543210 at /127.0.0.1');
    await waitFor(async () => (await manage()).online.includes('Alex_AuthMe'));

    // Colour codes (including §x hex colours) and trailing terminal prompt noise must not break parsing.
    raw('>....[04:14:57 INFO]: There are 2 of a max of 20 players online: §x§a§a§a§a§a§aVenom_Strike69§r, §aAlex_AuthMe§r> ');
    await waitFor(async () => {
      const on = (await manage()).online as string[];
      return on.includes('Venom_Strike69') && on.includes('Alex_AuthMe');
    });

    // A muted chat line with the same prefix still triggers the mute reminder.
    expect((await req('POST', `/api/servers/${serverId}/players/mute`, { player: 'Venom_Strike69', reason: 'Spam', durationMinutes: 5 })).statusCode).toBe(200);
    raw('>....[04:14:58 INFO]: <Venom_Strike69> hello from live');
    await waitFor(() =>
      t.app.ctx.servers.getConsoleBuffer(serverId, 500).some((l) => l.includes('Executed command: tell Venom_Strike69 You are muted: Spam')),
    );

    // Leave lines with the live prefix (and possible trailing prompt noise) remove the player.
    raw('>....[04:14:59 INFO]: Venom_Strike69 left the game');
    await waitFor(async () => !(await manage()).online.includes('Venom_Strike69'));
    raw('>....[04:15:00 INFO]: There are 0 of a max of 20 players online:');
    await waitFor(async () => (await manage()).online.length === 0);

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  }, 90_000);

  it('parses every live leave line format, including >.... prefixed Paper, plugin and AuthMe lines', () => {
    expect(parseLeaveLine('>....[04:14:59 INFO]: [-] Venom_Strike69')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: Venom_Strike69 lost connection: Disconnected')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: Venom_Strike69 lost connection: Timed out')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: Venom_Strike69 left the game')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: [AuthMe] Venom_Strike69 logged out')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: [AuthMe] Venom_Strike69 logged out!')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: [AuthMe] Venom_Strike69 logged out at /127.0.0.1')).toBe('Venom_Strike69');
    expect(parseLeaveLine('>....[04:14:59 INFO]: Venom_Strike69 joined the game')).toBeNull();
    expect(parseLeaveLine('>....[04:14:59 INFO]: There are 0 of a max of 20 players online:')).toBeNull();
  });

  it('removes disconnected players immediately on exact >.... leave lines and reconciles missed leaves with a quiet list probe', async () => {
    expect((await req('PUT', `/api/servers/${serverId}/security`, { antiBotEnabled: false, antiBotWhitelistOnly: false, antiBotMinPlaytimeSec: 0 })).statusCode).toBe(200);
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    const row = () => t.app.ctx.servers.getServerRow(serverId)!;
    const cid = () => row().container_id!;
    const rt = t.app.ctx.servers.getRuntime(serverId);
    // Keep the automatic probe out of the exact-format section so only the emitted lines change state.
    rt.lastPlayerProbeAt = Number.MAX_SAFE_INTEGER;
    const raw = (line: string) => t.runtime.emitRawLog(cid(), line);
    const online = async () => (await manage()).online as string[];
    const headerCount = async () => {
      const res = await req('GET', `/api/servers/${serverId}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().server.status.playerCount as number;
    };

    // 1. Paper/plugin "[-] name" line removes immediately and updates the header player count.
    raw('>....[04:20:00 INFO]: Venom_Strike69 joined the game');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    expect(await headerCount()).toBe(1);
    raw('>....[04:20:01 INFO]: [-] Venom_Strike69');
    await waitFor(async () => !(await online()).includes('Venom_Strike69'));
    expect(await headerCount()).toBe(0);

    // 2. Vanilla/Paper "lost connection" line (rejoin confirmed by AuthMe first).
    raw('>....[04:20:02 INFO]: [AuthMe] Venom_Strike69 logged in with session 1234567890 at /127.0.0.1');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    raw('>....[04:20:03 INFO]: Venom_Strike69 lost connection: Disconnected');
    await waitFor(async () => !(await online()).includes('Venom_Strike69'));
    expect(await headerCount()).toBe(0);

    // 3. Classic "left the game" line.
    raw('>....[04:20:04 INFO]: [AuthMe] Venom_Strike69 logged in with session 1234567890 at /127.0.0.1');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    raw('>....[04:20:05 INFO]: Venom_Strike69 left the game');
    await waitFor(async () => !(await online()).includes('Venom_Strike69'));

    // 4. AuthMe logout line.
    raw('>....[04:20:06 INFO]: [AuthMe] Venom_Strike69 logged in with session 1234567890 at /127.0.0.1');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    raw('>....[04:20:07 INFO]: [AuthMe] Venom_Strike69 logged out!');
    await waitFor(async () => !(await online()).includes('Venom_Strike69'));
    expect(await headerCount()).toBe(0);

    // 5. A missed leave line self-corrects via the automatic list probe and stays out of the visible console.
    raw('>....[04:20:08 INFO]: Venom_Strike69 joined the game');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    expect(await headerCount()).toBe(1);
    // The fake server has no players in its own set, so its list reply reports 0 (simulating a missed leave line).
    const sentBefore = t.runtime.sentCommands(cid()).length;
    const consoleBefore = t.app.ctx.servers.getConsoleBuffer(serverId, 600).length;
    expect(await t.app.ctx.servers.probePlayerList(row(), rt, true)).toBe(true);
    expect(t.runtime.sentCommands(cid()).slice(sentBefore)).toEqual(['list']);
    await waitFor(async () => (await online()).length === 0);
    expect(await headerCount()).toBe(0);
    const consoleAfter = t.app.ctx.servers.getConsoleBuffer(serverId, 600);
    expect(consoleAfter.slice(consoleBefore).filter((l) => /players online:/i.test(l))).toEqual([]);

    // The probe is throttled (no console spam) and runs again after 30 seconds (self-corrects within a minute).
    const sentAfterProbe = t.runtime.sentCommands(cid()).length;
    rt.lastPlayerProbeAt = Date.now();
    expect(await t.app.ctx.servers.probePlayerList(row(), rt)).toBe(false);
    expect(t.runtime.sentCommands(cid()).length).toBe(sentAfterProbe);
    raw('>....[04:20:09 INFO]: Venom_Strike69 joined the game');
    await waitFor(async () => (await online()).includes('Venom_Strike69'));
    rt.lastPlayerProbeAt = Date.now() - 31_000;
    expect(await t.app.ctx.servers.probePlayerList(row(), rt)).toBe(true);
    await waitFor(async () => (await online()).length === 0);
    expect(t.runtime.sentCommands(cid()).filter((c) => c === 'list').length).toBe(2);

    // Manual list output is still shown once the automatic probe window is over.
    rt.autoListProbeUntil = 0;
    raw('>....[04:20:10 INFO]: There are 0 of a max of 20 players online:');
    await waitFor(() => t.app.ctx.servers.getConsoleBuffer(serverId, 600).some((l) => l.includes('There are 0 of a max of 20 players online:')));

    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
  }, 90_000);
});
