import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  authHeaders,
  createServer,
  createTestApp,
  nextPort,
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
  code?: number;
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

describe('server creation validation, installs, power and console', () => {
  let t: TestApp;
  let adminToken: string;
  let baselinePort: number;

  beforeAll(async () => {
    t = await createTestApp();
    adminToken = (await setupAdmin(t.app)).token;
    baselinePort = await nextPort(t.app, adminToken);
  });

  afterAll(async () => {
    await t.close();
  });

  const postServer = (payload: Record<string, unknown>, token = adminToken) =>
    t.app.inject({ method: 'POST', url: '/api/servers', headers: authHeaders(token), payload: { name: 'Validation Server', type: 'paper', mcVersion: '1.21.11', ramMb: 2048, port: baselinePort, maxPlayers: 20, motd: 'Test', ...payload } });

  const serverCount = () => (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM servers').get() as { c: number }).c;

  it('rejects out-of-range, malformed and unsafe create input without creating anything', async () => {
    const before = serverCount();
    const cases: Array<[string, Record<string, unknown>]> = [
      ['ram too small', { ramMb: 256 }],
      ['ram too large', { ramMb: 70000 }],
      ['ram not a number', { ramMb: 'lots' }],
      ['ram fractional', { ramMb: 1024.5 }],
      ['ram negative', { ramMb: -1024 }],
      ['port privileged', { port: 80 }],
      ['port too large', { port: 70000 }],
      ['port not a number', { port: 'http' }],
      ['max players zero', { maxPlayers: 0 }],
      ['max players too high', { maxPlayers: 501 }],
      ['motd too long', { motd: 'x'.repeat(60) }],
      ['motd newline', { motd: 'line one\nline two' }],
      ['motd control char', { motd: 'bad\u0007bell' }],
      ['bad difficulty', { difficulty: 'insane' }],
      ['bad gamemode', { gamemode: 'flying' }],
      ['bad world type', { worldType: 'amplified' }],
      ['bad server type', { type: 'modded' }],
      ['custom type on json endpoint', { type: 'custom' }],
      ['missing version', { mcVersion: '' }],
      ['bad version string', { mcVersion: '1.21; rm -rf /' }],
      ['unknown paper version', { mcVersion: '1.99.99' }],
      ['unknown vanilla version', { type: 'vanilla', mcVersion: '1.0.0-not-real' }],
      ['bad flat layers', { worldType: 'superflat', flatLayers: 'dirt:0' }],
      ['bad flat layers text', { worldType: 'superflat', flatLayers: '<script>' }],
      ['blank name', { name: '   ' }],
      ['control-only name', { name: '\u0000\u0001' }],
      ['name too long', { name: 'n'.repeat(61) }],
    ];
    for (const [label, override] of cases) {
      const res = await postServer(override);
      expect(res.statusCode, `${label}: ${res.body}`).toBe(400);
      expect(res.json().error, label).toBeTruthy();
    }
    expect(serverCount()).toBe(before);
  });

  it('rejects unknown fields gracefully and a duplicate port with 409', async () => {
    const created = await createServer(t.app, adminToken, { name: 'Port Owner', type: 'paper', mcVersion: '1.21.11', port: await nextPort(t.app, adminToken) });
    expect(created.port).toBeTypeOf('number');
    const dup = await postServer({ name: 'Port Thief', port: created.port });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('PORT_IN_USE');
  });

  it('creates every server type with the correct Java version, launch mode and download', async () => {
    const cases: Array<{ type: string; mcVersion: string; java: number; launchMode: 'jar' | 'args'; image: string; loader?: string | null }> = [
      { type: 'paper', mcVersion: '1.21.11', java: 21, launchMode: 'jar', image: 'eclipse-temurin:21-jre' },
      { type: 'paper', mcVersion: '1.20.4', java: 17, launchMode: 'jar', image: 'eclipse-temurin:17-jre' },
      { type: 'purpur', mcVersion: '1.8.9', java: 8, launchMode: 'jar', image: 'eclipse-temurin:8-jre' },
      { type: 'vanilla', mcVersion: '1.16.5', java: 8, launchMode: 'jar', image: 'eclipse-temurin:8-jre' },
      { type: 'vanilla', mcVersion: '1.17.1', java: 16, launchMode: 'jar', image: 'bellsoft/liberica-openjre-debian:16' },
      { type: 'vanilla', mcVersion: '1.18.2', java: 17, launchMode: 'jar', image: 'eclipse-temurin:17-jre' },
      { type: 'vanilla', mcVersion: '1.20.5', java: 21, launchMode: 'jar', image: 'eclipse-temurin:21-jre' },
      { type: 'vanilla', mcVersion: '26.4.1', java: 25, launchMode: 'jar', image: 'eclipse-temurin:25-jre' },
      { type: 'fabric', mcVersion: '1.21.11', java: 21, launchMode: 'jar', image: 'eclipse-temurin:21-jre', loader: '0.19.0' },
      { type: 'forge', mcVersion: '1.21.11', java: 21, launchMode: 'args', image: 'eclipse-temurin:21-jre', loader: '61.0.2' },
      { type: 'forge', mcVersion: '1.12.2', java: 8, launchMode: 'jar', image: 'eclipse-temurin:8-jre', loader: '14.23.5.2859' },
      { type: 'neoforge', mcVersion: '1.21.1', java: 21, launchMode: 'args', image: 'eclipse-temurin:21-jre', loader: '21.1.269' },
    ];
    for (const c of cases) {
      const created = await createServer(t.app, adminToken, { name: `${c.type} ${c.mcVersion}`, type: c.type, mcVersion: c.mcVersion, ramMb: 1536 });
      const id = created.id as string;
      const row = t.app.ctx.servers.getServerRow(id)!;
      const label = `${c.type} ${c.mcVersion}`;
      expect(row.install_state, label).toBe('ready');
      expect(row.java_version, label).toBe(c.java);
      expect(row.launch_mode, label).toBe(c.launchMode);
      expect(row.ram_mb, label).toBe(1536);
      if (c.loader) expect(row.loader_version, label).toBe(c.loader);
      const spec = t.app.ctx.servers.buildContainerSpec(row);
      expect(spec.image, label).toBe(c.image);
      expect(spec.memoryMb, label).toBe(1536);
      expect(spec.restartPolicy, label).toBe('unless-stopped');
      expect(spec.entrypoint, label).toEqual(['java']);
      expect(spec.cmd[0], label).toMatch(/^-Xms\d+M$/);
      expect(spec.cmd[1], label).toBe('-Xmx1536M');
      expect(spec.ports, label).toEqual([
        { hostPort: row.port, containerPort: 25565, protocol: 'tcp' },
        { hostPort: row.port, containerPort: 25565, protocol: 'udp' },
      ]);
      expect(spec.labels['realmpanel.managed'], label).toBe('true');
      expect(spec.labels['realmpanel.serverId'], label).toBe(id);
      expect(spec.labels['realmpanel.mcVersion'], label).toBe(c.mcVersion);
      expect(spec.binds[0]!.containerPath, label).toBe('/data');
      expect(spec.env, label).toContain('EULA=true');
      const dir = t.app.ctx.servers.serverDir(id);
      expect(fs.existsSync(path.join(dir, 'eula.txt')), label).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'eula.txt'), 'utf8').trim(), label).toBe('eula=true');
      expect(fs.existsSync(path.join(dir, 'server.properties')), label).toBe(true);
      if (c.launchMode === 'jar') {
        expect(fs.existsSync(path.join(dir, row.jar_file!)), `${label}: missing ${row.jar_file}`).toBe(true);
        expect(spec.cmd.slice(-3), label).toEqual(['-jar', row.jar_file, 'nogui']);
      } else {
        expect(row.args_file, label).toBeTruthy();
        expect(fs.existsSync(path.join(dir, ...row.args_file!.split('/'))), `${label}: args file missing`).toBe(true);
        expect(fs.existsSync(path.join(dir, 'user_jvm_args.txt')), label).toBe(true);
        expect(spec.cmd, label).toEqual(['-Xms256M', '-Xmx1536M', '-Dfile.encoding=UTF-8', '@user_jvm_args.txt', `@${row.args_file}`, 'nogui']);
      }
      // The fake runtime records containers with the same limits and restart policy.
      const info = await t.runtime.inspectContainer(row.container_id);
      expect(info?.labels['realmpanel.serverId'], label).toBe(id);
      expect(info?.state, label).toBe('created');
    }
    const pulled = (t.runtime as unknown as { pulledImages: Set<string> }).pulledImages;
    for (const image of ['eclipse-temurin:8-jre', 'bellsoft/liberica-openjre-debian:16', 'eclipse-temurin:17-jre', 'eclipse-temurin:21-jre', 'eclipse-temurin:25-jre']) {
      expect(pulled.has(image), image).toBe(true);
    }
  });

  it('sanitizes the display name and writes friendly server.properties values (superflat, online-mode off)', async () => {
    const created = await createServer(t.app, adminToken, {
      name: '  My\u0000   Flat   World  ',
      type: 'paper',
      mcVersion: '1.21.11',
      motd: 'Flat & Fun',
      maxPlayers: 30,
      difficulty: 'hard',
      gamemode: 'creative',
      onlineMode: false,
      worldType: 'superflat',
      flatLayers: 'bedrock:1, stone:2, sand:1',
    });
    expect(created.name).toBe('My Flat World');
    const dir = t.app.ctx.servers.serverDir(created.id as string);
    const raw = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
    expect(raw).toContain('motd=Flat & Fun');
    expect(raw).toContain('max-players=30');
    expect(raw).toContain('difficulty=hard');
    expect(raw).toContain('gamemode=creative');
    expect(raw).toContain('online-mode=false');
    expect(raw).toContain('level-type=minecraft:flat');
    expect(raw).toContain('generator-settings={"layers":[{"block":"minecraft:bedrock","height":1},{"block":"minecraft:stone","height":2},{"block":"minecraft:sand","height":1}],"biome":"minecraft:plains"}');
  });

  it('reports a failed installation and supports retrying it', async () => {
    t.upstream.state.failDownloads = true;
    const port = await nextPort(t.app, adminToken);
    const res = await postServer({ name: 'Flaky Server', port });
    expect(res.statusCode).toBe(201);
    const id = res.json().server.id as string;
    try {
      const failed = await waitFor(async () => {
        const row = t.app.ctx.servers.getServerRow(id);
        return row?.install_state === 'failed' ? row : null;
      }, 8000);
      expect(failed.install_error).toMatch(/HTTP 500/);
      const logs = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken) })).json().lines as string[];
      expect(logs.some((l) => l.includes('ERROR'))).toBe(true);
      expect((await power(t.app, adminToken, id, 'start')).statusCode).toBe(409);

      t.upstream.state.failDownloads = false;
      const retry = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/retry-install`, headers: authHeaders(adminToken) });
      expect(retry.statusCode).toBe(200);
      await waitFor(async () => t.app.ctx.servers.getServerRow(id)?.install_state === 'ready', 8000);

      const again = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/retry-install`, headers: authHeaders(adminToken) });
      expect(again.statusCode).toBe(409);
    } finally {
      t.upstream.state.failDownloads = false;
    }
  });

  it('starts, reports status/players/stats, accepts console commands, stops and kills', async () => {
    const created = await createServer(t.app, adminToken, { name: 'Power Server', type: 'paper', mcVersion: '1.21.11', ramMb: 2048 });
    const id = created.id as string;
    const row = () => t.app.ctx.servers.getServerRow(id)!;

    // Commands are refused while offline.
    const offlineCmd = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken), payload: { command: 'list' } });
    expect(offlineCmd.statusCode).toBe(409);
    expect(offlineCmd.json().code).toBe('SERVER_NOT_RUNNING');

    const start = await power(t.app, adminToken, id, 'start');
    expect(start.statusCode).toBe(200);
    expect(['starting', 'online']).toContain(start.json().server.status.state);
    const online = await waitForState(t.app, adminToken, id, 'online');
    expect(online.maxPlayers).toBe(20);

    // Sending commands is refused for empty/oversized input.
    const emptyCmd = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken), payload: { command: '   ' } });
    expect(emptyCmd.statusCode).toBe(400);
    const longCmd = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken), payload: { command: 'say ' + 'x'.repeat(600) } });
    expect(longCmd.statusCode).toBe(400);

    const say = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken), payload: { command: 'say hello from the test' } });
    expect(say.statusCode).toBe(200);
    await waitFor(() => t.app.ctx.servers.getConsoleBuffer(id, 600).some((l) => l.includes('[Server] hello from the test')));

    // A player joins: status and players endpoint both reflect it.
    t.runtime.joinPlayer(row().container_id!, 'Steve');
    await waitFor(async () => {
      const st = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/status`, headers: authHeaders(adminToken) })).json().status;
      return st.players.includes('Steve');
    });
    const players = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/players`, headers: authHeaders(adminToken) })).json();
    expect(players.online).toContain('Steve');
    expect(players.maxPlayers).toBe(20);

    const kick = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/players/action`, headers: authHeaders(adminToken), payload: { action: 'kick', player: 'Steve', reason: 'AFK' } });
    expect(kick.statusCode).toBe(200);
    expect(kick.json().command).toBe('kick Steve AFK');
    await waitFor(async () => {
      const st = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/status`, headers: authHeaders(adminToken) })).json().status;
      return st.players.length === 0;
    });
    const invalidPlayer = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/players/action`, headers: authHeaders(adminToken), payload: { action: 'ban', player: 'bad name; stop' } });
    expect(invalidPlayer.statusCode).toBe(400);

    const whitelist = await t.app.inject({ method: 'POST', url: `/api/servers/${id}/players/action`, headers: authHeaders(adminToken), payload: { action: 'whitelist_add', player: 'Alex' } });
    expect(whitelist.statusCode).toBe(200);
    await waitFor(() => t.app.ctx.servers.getConsoleBuffer(id, 600).some((l) => l.includes('Added Alex to the whitelist')));

    // Stats are sampled lazily (at most every 2s) and build the graph history.
    const s1 = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/status`, headers: authHeaders(adminToken) })).json().status;
    expect(s1.state).toBe('online');
    expect(s1.ramMb).toBeGreaterThan(0);
    expect(s1.ramLimitMb).toBe(2048);
    expect(s1.cpuPercent).toBeGreaterThan(0);
    expect(s1.uptimeSeconds).toBeGreaterThanOrEqual(0);
    await new Promise((r) => setTimeout(r, 2150));
    const s2 = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/status`, headers: authHeaders(adminToken) })).json().status;
    expect(s2.history.length).toBeGreaterThanOrEqual(2);
    expect(s2.history[0]).toHaveProperty('cpu');
    expect(s2.history[0]).toHaveProperty('ram');

    const consoleRes = await t.app.inject({ method: 'GET', url: `/api/servers/${id}/console`, headers: authHeaders(adminToken) });
    expect(consoleRes.json().lines.some((l: string) => l.includes('Done ('))).toBe(true);

    const stop = await power(t.app, adminToken, id, 'stop');
    expect(stop.statusCode).toBe(200);
    expect(stop.json().server.status.state).toBe('offline');
    // Stopping an already stopped server is harmless.
    expect((await power(t.app, adminToken, id, 'stop')).statusCode).toBe(200);

    // Start + restart + kill.
    await power(t.app, adminToken, id, 'start');
    await waitForState(t.app, adminToken, id, 'online');
    const restart = await power(t.app, adminToken, id, 'restart');
    expect(restart.statusCode).toBe(200);
    await waitForState(t.app, adminToken, id, 'online');
    const kill = await power(t.app, adminToken, id, 'kill');
    expect(kill.statusCode).toBe(200);
    expect(kill.json().server.status.state).toBe('offline');
    expect(kill.json().server.status.lastCrash).toBeNull();
  });

  it('detects crashes and clears the warning on the next start', async () => {
    const created = await createServer(t.app, adminToken, { name: 'Crash Server', type: 'paper', mcVersion: '1.21.11' });
    const id = created.id as string;
    await power(t.app, adminToken, id, 'start');
    await waitForState(t.app, adminToken, id, 'online');
    const containerId = t.app.ctx.servers.getServerRow(id)!.container_id!;
    t.runtime.crash(containerId, 1);
    const crashed = await waitFor(async () => {
      const st = (await t.app.inject({ method: 'GET', url: `/api/servers/${id}/status`, headers: authHeaders(adminToken) })).json().status;
      return st.state === 'offline' && st.lastCrash ? st : null;
    }, 9000);
    expect(crashed.lastCrash.exitCode).toBe(1);
    expect(crashed.players).toEqual([]);

    const audit = t.app.ctx.audit.list({ action: 'server.crash', limit: 20 });
    expect(audit.entries.some((e) => e.server_id === id)).toBe(true);

    await power(t.app, adminToken, id, 'start');
    const running = await waitForState(t.app, adminToken, id, 'online');
    expect((running as { lastCrash: unknown }).lastCrash).toBeNull();
    await power(t.app, adminToken, id, 'stop');
  });

  it('streams the live console over WebSocket with token auth and ownership checks', async () => {
    const created = await createServer(t.app, adminToken, { name: 'WS Server', type: 'paper', mcVersion: '1.21.11' });
    const id = created.id as string;
    await power(t.app, adminToken, id, 'start');
    await waitForState(t.app, adminToken, id, 'online');
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = t.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `ws://127.0.0.1:${port}/api/ws/servers/${id}`;

    // No token -> 4401; wrong owner -> 4404.
    const noAuth = await connectConsole(base);
    expect(await noAuth.closed).toBe(4401);

    const other = await t.app.inject({ method: 'POST', url: '/api/users', headers: authHeaders(adminToken), payload: { username: 'wsuser', password: 'WsUserPass123', role: 'user' } });
    expect(other.statusCode).toBe(201);
    const otherToken = (await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'wsuser', password: 'WsUserPass123' } })).json().token as string;
    const wrongOwner = await connectConsole(`${base}?token=${encodeURIComponent(otherToken)}`);
    expect(await wrongOwner.closed).toBe(4404);

    const client = await connectConsole(`${base}?token=${encodeURIComponent(adminToken)}`);
    await waitFor(() => client.messages.find((m) => m.type === 'init'));
    const init = client.messages.find((m) => m.type === 'init')!;
    expect(init.status?.state).toBe('online');
    expect(Array.isArray(init.lines)).toBe(true);

    client.ws.send(JSON.stringify({ type: 'ping' }));
    await waitFor(() => client.messages.find((m) => m.type === 'pong'));

    client.ws.send(JSON.stringify({ type: 'command', command: 'say websocket hello' }));
    await waitFor(() => client.messages.find((m) => m.type === 'log' && m.line?.includes('[Server] websocket hello')));

    // Player events are pushed as status updates.
    t.runtime.joinPlayer(t.app.ctx.servers.getServerRow(id)!.container_id!, 'Alexa');
    await waitFor(() => client.messages.find((m) => m.type === 'status' && m.status?.players.includes('Alexa')));

    // Commands over WS when the server is stopped produce an error message, not a crash.
    await power(t.app, adminToken, id, 'stop');
    await waitFor(() => client.messages.find((m) => m.type === 'status' && m.status?.state === 'offline'));
    client.ws.send(JSON.stringify({ type: 'command', command: 'list' }));
    await waitFor(() => client.messages.find((m) => m.type === 'error'));
    client.ws.send(JSON.stringify({ type: 'nonsense' }));
    client.ws.send('not json');
    await waitFor(() => client.messages.filter((m) => m.type === 'error').length >= 2);

    client.ws.close();
    await client.closed;
  });

  it('deletes a server together with its container, files and backups', async () => {
    const created = await createServer(t.app, adminToken, { name: 'Disposable', type: 'paper', mcVersion: '1.21.11' });
    const id = created.id as string;
    const containerId = t.app.ctx.servers.getServerRow(id)!.container_id!;
    await t.app.inject({ method: 'POST', url: `/api/servers/${id}/backups`, headers: authHeaders(adminToken), payload: { kind: 'full' } });
    const del = await t.app.inject({ method: 'DELETE', url: `/api/servers/${id}`, headers: authHeaders(adminToken) });
    expect(del.statusCode).toBe(200);
    expect(t.app.ctx.db.prepare('SELECT id FROM servers WHERE id = ?').get(id)).toBeUndefined();
    expect(t.app.ctx.db.prepare('SELECT id FROM backups WHERE server_id = ?').all(id)).toEqual([]);
    expect(fs.existsSync(t.app.ctx.servers.serverDir(id))).toBe(false);
    expect(fs.existsSync(t.app.ctx.servers.backupsDir(id))).toBe(false);
    expect(await t.runtime.inspectContainer(containerId)).toBeNull();
    expect((await t.app.inject({ method: 'GET', url: `/api/servers/${id}`, headers: authHeaders(adminToken) })).statusCode).toBe(404);
  });

  it('exposes version lists from all supported upstreams with snapshot filtering', async () => {
    for (const type of ['vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge']) {
      const res = await t.app.inject({ method: 'GET', url: `/api/versions?type=${type}`, headers: authHeaders(adminToken) });
      expect(res.statusCode, type).toBe(200);
      const data = res.json();
      expect(data.type, type).toBe(type);
      expect(data.versions.length, type).toBeGreaterThan(0);
      expect(data.latest, type).toBeTruthy();
    }
    const stable = (await t.app.inject({ method: 'GET', url: '/api/versions?type=vanilla', headers: authHeaders(adminToken) })).json();
    expect(stable.versions.some((v: { id: string }) => v.id === '26.4-snapshot-1')).toBe(false);
    expect(stable.latest).toBe('26.4.1');
    const all = (await t.app.inject({ method: 'GET', url: '/api/versions?type=vanilla&snapshots=1', headers: authHeaders(adminToken) })).json();
    expect(all.versions.some((v: { id: string }) => v.id === '26.4-snapshot-1')).toBe(true);
    const bad = await t.app.inject({ method: 'GET', url: '/api/versions?type=spigot', headers: authHeaders(adminToken) });
    expect(bad.statusCode).toBe(400);
    const forge = (await t.app.inject({ method: 'GET', url: '/api/versions?type=forge', headers: authHeaders(adminToken) })).json();
    expect(forge.versions[0].loaderVersions).toEqual(['61.0.2', '61.0.1']);
    const neoAll = (await t.app.inject({ method: 'GET', url: '/api/versions?type=neoforge&snapshots=1', headers: authHeaders(adminToken) })).json();
    expect(neoAll.versions.some((v: { loaderVersions: string[] }) => v.loaderVersions.includes('26.4.12-beta'))).toBe(true);
  });
});
