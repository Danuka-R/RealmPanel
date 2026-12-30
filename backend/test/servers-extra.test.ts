import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerRow } from '../src/types.js';
import {
  authHeaders,
  createCustomServer,
  createServer,
  createTestApp,
  nextPort,
  power,
  setupAdmin,
  waitFor,
  waitForState,
  type TestApp,
} from './helpers.js';

describe('server.properties, custom jar upload, version changes, scheduled tasks and the scheduler', () => {
  let t: TestApp;
  let token: string;

  let clock = new Date('2026-03-10T10:00:00.000Z');
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };

  beforeAll(async () => {
    t = await createTestApp({ now: () => clock });
    token = (await setupAdmin(t.app)).token;
  });

  afterAll(async () => {
    await t.close();
  });

  const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  describe('server.properties', () => {
    let id: string;
    let dir: string;
    let port: number;

    beforeAll(async () => {
      port = await nextPort(t.app, token);
      const created = await createServer(t.app, token, { name: 'Props Server', type: 'paper', mcVersion: '1.21.11', port, motd: 'Initial MOTD' });
      id = created.id as string;
      dir = t.app.ctx.servers.serverDir(id);
    });

    it('returns parsed properties, raw text and the panel port', async () => {
      const res = await req('GET', `/api/servers/${id}/properties`);
      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.serverPort).toBe(port);
      expect(data.raw).toContain(`server-port=${port}`);
      expect(data.map['server-port']).toBe(String(port));
      expect(data.map['online-mode']).toBe('true');
      expect(data.map.motd).toBe('Initial MOTD');
      expect(data.map['level-type']).toBe('minecraft:normal');
    });

    it('applies friendly updates, keeps unknown keys and syncs the panel database', async () => {
      const before = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
      expect(before).toContain('#Minecraft server properties');

      const res = await req('PUT', `/api/servers/${id}/properties`, {
        updates: {
          motd: 'Updated MOTD \u00e9\u00e8',
          'max-players': '42',
          'online-mode': 'false',
          difficulty: 'peaceful',
          gamemode: 'adventure',
          'view-distance': '12',
          'my-custom-key': 'custom value',
        },
      });
      expect(res.statusCode, res.body).toBe(200);
      const data = res.json();
      expect(data.map.motd).toBe('Updated MOTD \u00e9\u00e8');
      expect(data.map['max-players']).toBe('42');
      expect(data.map['online-mode']).toBe('false');
      expect(data.map.difficulty).toBe('peaceful');
      expect(data.map.gamemode).toBe('adventure');
      expect(data.map['view-distance']).toBe('12');
      expect(data.map['my-custom-key']).toBe('custom value');
      expect(data.raw).toContain('#Minecraft server properties');
      expect(data.server).toMatchObject({ motd: 'Updated MOTD \u00e9\u00e8', maxPlayers: 42, onlineMode: false, difficulty: 'peaceful', gamemode: 'adventure' });

      const row = t.app.ctx.servers.getServerRow(id)!;
      expect(row).toMatchObject({ motd: 'Updated MOTD \u00e9\u00e8', max_players: 42, online_mode: 0, difficulty: 'peaceful', gamemode: 'adventure' });

      // Keys that are not in the panel's friendly list can still be set through updates.
      const added = await req('PUT', `/api/servers/${id}/properties`, { updates: { 'enable-command-block': 'true' } });
      expect(added.statusCode).toBe(200);
      expect(added.json().map['enable-command-block']).toBe('true');

      const audit = t.app.ctx.audit.list({ action: 'server.properties_update', limit: 10 });
      expect(audit.entries.some((e) => e.server_id === id)).toBe(true);
    });

    it('neutralises line injection in property updates', async () => {
      // Newlines in a value are flattened to spaces, so an injected "server-port=1234" stays inside the MOTD value.
      const res = await req('PUT', `/api/servers/${id}/properties`, { updates: { motd: 'hello\nserver-port=1234' } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().map['server-port']).toBe(String(port));
      expect(res.json().map.motd).toBe('hello server-port=1234');
      expect(res.json().raw.split('\n').some((l: string) => l.startsWith('server-port=1234'))).toBe(false);
      // Restore the MOTD for the tests that follow.
      const restore = await req('PUT', `/api/servers/${id}/properties`, { updates: { motd: 'Updated MOTD \u00e9\u00e8' } });
      expect(restore.statusCode).toBe(200);
    });

    it('rejects unsafe or invalid property values', async () => {
      const cases: Array<{ label: string; payload: unknown }> = [
        { label: 'max-players out of range', payload: { updates: { 'max-players': '0' } } },
        { label: 'max-players not a number', payload: { updates: { 'max-players': 'many' } } },
        { label: 'motd too long', payload: { updates: { motd: 'x'.repeat(80) } } },
        { label: 'bad key', payload: { updates: { 'bad key; stop': 'x' } } },
        { label: 'bad key chars', payload: { updates: { '../x': 'x' } } },
        { label: 'empty payload', payload: {} },
        { label: 'port too low', payload: { updates: { 'server-port': '80' } } },
        { label: 'port not numeric', payload: { updates: { 'server-port': 'abc' } } },
        { label: 'raw line without =', payload: { raw: 'motd=ok\nthis line is broken\n' } },
        { label: 'raw control character', payload: { raw: 'motd=ok\u0007\n' } },
        { label: 'raw too long', payload: { raw: 'a=b\n'.repeat(140000) } },
      ];
      for (const c of cases) {
        const res = await req('PUT', `/api/servers/${id}/properties`, c.payload);
        expect(res.statusCode, `${c.label}: ${res.body.slice(0, 300)}`).toBe(400);
      }
      // Nothing changed.
      const props = (await req('GET', `/api/servers/${id}/properties`)).json();
      expect(props.map.motd).toBe('Updated MOTD \u00e9\u00e8');
      expect(props.map['my-custom-key']).toBe('custom value');
    });

    it('supports raw mode and keeps updates in sync with the database', async () => {
      const current = (await req('GET', `/api/servers/${id}/properties`)).json();
      const raw = current.raw.replace('max-players=42', 'max-players=25').replace('difficulty=peaceful', 'difficulty=hard');
      const res = await req('PUT', `/api/servers/${id}/properties`, { raw });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().map['max-players']).toBe('25');
      expect(res.json().server).toMatchObject({ maxPlayers: 25, difficulty: 'hard' });
      expect(fs.readFileSync(path.join(dir, 'server.properties'), 'utf8')).toContain('max-players=25');

      // Invalid max-players in raw mode is refused rather than syncing bogus data.
      const bad = await req('PUT', `/api/servers/${id}/properties`, { raw: raw.replace('max-players=25', 'max-players=9999') });
      expect(bad.statusCode).toBe(400);
    });

    it('changes the server port when stopped: DB, file and container are recreated on next start', async () => {
      const other = await createServer(t.app, token, { name: 'Port Neighbour', type: 'paper', mcVersion: '1.21.11' });

      // Conflicts with another server are rejected.
      const conflictRes = await req('PUT', `/api/servers/${id}/properties`, { updates: { 'server-port': String(other.port) } });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json().code).toBe('PORT_IN_USE');

      // Changing the port while running is refused.
      await power(t.app, token, id, 'start');
      await waitForState(t.app, token, id, 'online');
      const running = await req('PUT', `/api/servers/${id}/properties`, { updates: { 'server-port': '34567' } });
      expect(running.statusCode).toBe(409);
      expect(running.json().code).toBe('SERVER_RUNNING');
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');

      const oldContainer = t.app.ctx.servers.getServerRow(id)!.container_id!;
      const newPort = await nextPort(t.app, token);
      const res = await req('PUT', `/api/servers/${id}/properties`, { updates: { 'server-port': String(newPort) } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().serverPort).toBe(newPort);
      expect(res.json().map['server-port']).toBe(String(newPort));
      expect(res.json().server.port).toBe(newPort);
      expect(t.app.ctx.servers.getServerRow(id)!.container_id).toBeNull();
      expect(await t.runtime.inspectContainer(oldContainer)).toBeNull();

      // The next start creates a new container that publishes the new port.
      const start = await power(t.app, token, id, 'start');
      expect(start.statusCode, start.body).toBe(200);
      await waitForState(t.app, token, id, 'online');
      const row = t.app.ctx.servers.getServerRow(id)!;
      expect(row.container_id).not.toBe(oldContainer);
      const spec = t.app.ctx.servers.buildContainerSpec(row);
      expect(spec.ports.map((p) => p.hostPort)).toEqual([newPort, newPort]);
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');
      await req('DELETE', `/api/servers/${other.id as string}`);
    });
  });

  describe('custom jar upload', () => {
    const jarBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('my custom server software')]);

    it('uploads a jar with a chosen Java version, installs it as server.jar and can run it', async () => {
      const res = await createCustomServer(t.app, token, { name: 'My Custom Jar', mcVersion: '1.20.4-custom', javaVersion: '17', ramMb: '1024' }, { filename: 'spigot-fork.jar', content: jarBytes });
      expect(res.statusCode, res.body).toBe(201);
      const id = res.json().server.id as string;
      const ready = await waitFor(async () => {
        const r = await req('GET', `/api/servers/${id}`);
        const s = r.json().server;
        if (s.installState === 'failed') throw new Error(`install failed: ${s.installError}`);
        return s.installState === 'ready' ? s : null;
      });
      expect(ready).toMatchObject({ type: 'custom', mcVersion: '1.20.4-custom', javaVersion: 17, name: 'My Custom Jar' });
      const row = t.app.ctx.servers.getServerRow(id)!;
      const dir = t.app.ctx.servers.serverDir(id);
      expect(fs.readFileSync(path.join(dir, 'server.jar'))).toEqual(jarBytes);
      expect(row.addon_kind).toBeNull();
      expect(row.jar_file).toBe('server.jar');
      const spec = t.app.ctx.servers.buildContainerSpec(row);
      expect(spec.image).toBe('eclipse-temurin:17-jre');
      expect(spec.cmd).toEqual(['-Xms256M', '-Xmx1024M', '-Dfile.encoding=UTF-8', '-jar', 'server.jar', 'nogui']);
      expect(t.runtime.pulledImages.has('eclipse-temurin:17-jre')).toBe(true);
      // The uploaded copy is moved out of the internal folder.
      expect(fs.existsSync(path.join(dir, '.realmpanel', 'upload.jar'))).toBe(false);
      // Temp upload files are cleaned up.
      expect(fs.existsSync(path.join(t.dir, 'tmp')) ? fs.readdirSync(path.join(t.dir, 'tmp')) : []).toEqual([]);

      const start = await power(t.app, token, id, 'start');
      expect(start.statusCode, start.body).toBe(200);
      await waitForState(t.app, token, id, 'online');
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');

      // Custom servers do not support Modrinth add-ons.
      const addons = await req('GET', `/api/servers/${id}/addons?checkUpdates=0`);
      expect(addons.json()).toMatchObject({ kind: null, addons: [], supportsModrinth: false });
    });

    it('validates the uploaded file, java version and server fields', async () => {
      const notJarName = await createCustomServer(t.app, token, {}, { filename: 'server.txt', content: jarBytes });
      expect(notJarName.statusCode).toBe(400);
      expect(notJarName.json().error).toMatch(/\.jar/);

      const fakeJar = await createCustomServer(t.app, token, {}, { filename: 'fake.jar', content: Buffer.from('not a zip file at all') });
      expect(fakeJar.statusCode).toBe(400);
      expect(fakeJar.json().error).toMatch(/not a valid \.jar/i);

      const emptyJar = await createCustomServer(t.app, token, {}, { filename: 'empty.jar', content: Buffer.alloc(0) });
      expect(emptyJar.statusCode).toBe(400);

      const badJava = await createCustomServer(t.app, token, { javaVersion: '11' });
      expect(badJava.statusCode).toBe(400);
      const badJava2 = await createCustomServer(t.app, token, { javaVersion: 'latest' });
      expect(badJava2.statusCode).toBe(400);
      const badRam = await createCustomServer(t.app, token, { ramMb: '128' });
      expect(badRam.statusCode).toBe(400);
      const badName = await createCustomServer(t.app, token, { name: '' });
      expect(badName.statusCode).toBe(400);

      // Without a jar part there is nothing to install.
      const { multipartBody, nextPort: np } = await import('./helpers.js');
      const port = await np(t.app, token);
      const body = multipartBody({ name: 'No Jar', javaVersion: '21', ramMb: '1024', port: String(port), maxPlayers: '10', motd: 'x', onlineMode: 'true', difficulty: 'normal', gamemode: 'survival', worldType: 'normal' }, []);
      const noJar = await t.app.inject({ method: 'POST', url: '/api/servers/custom', headers: { ...authHeaders(token), ...body.headers }, payload: body.payload });
      expect(noJar.statusCode).toBe(400);

      // None of the failed attempts created a server.
      const count = t.app.ctx.db.prepare("SELECT COUNT(*) AS c FROM servers WHERE name = 'Custom Server' AND install_state != 'ready'").get() as { c: number };
      expect(count.c).toBe(0);
    });

    it('supports every Java version for custom jars', async () => {
      const expected: Array<[string, string]> = [
        ['8', 'eclipse-temurin:8-jre'],
        ['16', 'bellsoft/liberica-openjre-debian:16'],
        ['17', 'eclipse-temurin:17-jre'],
        ['21', 'eclipse-temurin:21-jre'],
        ['25', 'eclipse-temurin:25-jre'],
      ];
      for (const [java, image] of expected) {
        const res = await createCustomServer(t.app, token, { name: `Custom Java ${java}`, javaVersion: java, ramMb: '512' });
        expect(res.statusCode, res.body).toBe(201);
        const id = res.json().server.id as string;
        await waitFor(async () => {
          const r = await req('GET', `/api/servers/${id}`);
          const s = r.json().server;
          if (s.installState === 'failed') throw new Error(`install failed: ${s.installError}`);
          return s.installState === 'ready' ? s : null;
        });
        const row = t.app.ctx.servers.getServerRow(id)!;
        expect(row.java_version, java).toBe(Number(java));
        expect(t.app.ctx.servers.buildContainerSpec(row).image, `Java ${java}`).toBe(image);
      }
    });
  });

  describe('changing version or type', () => {
    let id: string;
    let dir: string;

    beforeAll(async () => {
      const created = await createServer(t.app, token, { name: 'Changeable', type: 'paper', mcVersion: '1.21.11', motd: 'Keep me', worldType: 'flat', maxPlayers: 33 });
      id = created.id as string;
      dir = t.app.ctx.servers.serverDir(id);
      fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'plugins', 'keep-me.jar'), 'plugin-data');
      fs.mkdirSync(path.join(dir, 'world'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'world', 'level.dat'), 'my world data');
    });

    it('refuses invalid targets, running servers and unfinished installs', async () => {
      const bad = await req('POST', `/api/servers/${id}/change-version`, { type: 'paper', mcVersion: '1.99.99' });
      expect(bad.statusCode).toBe(400);
      const badType = await req('POST', `/api/servers/${id}/change-version`, { type: 'custom', mcVersion: 'x' });
      expect(badType.statusCode).toBe(400);

      await power(t.app, token, id, 'start');
      await waitForState(t.app, token, id, 'online');
      const running = await req('POST', `/api/servers/${id}/change-version`, { type: 'purpur', mcVersion: '1.20.4' });
      expect(running.statusCode).toBe(409);
      expect(running.json().code).toBe('SERVER_RUNNING');
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');
    });

    it('switches type and version with a forced full backup while keeping world, plugins and settings', async () => {
      const res = await req('POST', `/api/servers/${id}/change-version`, { type: 'purpur', mcVersion: '1.20.4' });
      expect(res.statusCode, res.body).toBe(202);
      expect(res.json().ok).toBe(true);

      const ready = await waitFor(async () => {
        const r = await req('GET', `/api/servers/${id}`);
        const s = r.json().server;
        if (s.installState === 'failed') throw new Error(`change failed: ${s.installError}`);
        return s.installState === 'ready' ? s : null;
      }, 12000);
      expect(ready).toMatchObject({ type: 'purpur', mcVersion: '1.20.4', javaVersion: 17, motd: 'Keep me', maxPlayers: 33, worldType: 'flat' });
      expect(ready.previousVersion).toBe('Paper 1.21.11 (build 120)');
      expect(t.app.ctx.servers.buildContainerSpec(t.app.ctx.servers.getServerRow(id)!).image).toBe('eclipse-temurin:17-jre');

      // World, plugins and properties survived.
      expect(fs.readFileSync(path.join(dir, 'world', 'level.dat'), 'utf8')).toBe('my world data');
      expect(fs.readFileSync(path.join(dir, 'plugins', 'keep-me.jar'), 'utf8')).toBe('plugin-data');
      const props = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
      expect(props).toContain('motd=Keep me');
      expect(props).toContain('max-players=33');
      expect(fs.existsSync(path.join(dir, 'server.jar'))).toBe(true);

      // A forced full backup was created before the switch.
      const backups = (await req('GET', `/api/servers/${id}/backups`)).json().backups as Array<{ kind: string; note: string | null }>;
      const pre = backups.find((b) => b.kind === 'pre_change');
      expect(pre).toBeTruthy();
      expect(pre!.note).toMatch(/Automatic backup before switching to Purpur 1.20.4/);

      const audit = t.app.ctx.audit.list({ action: 'server.version_change', limit: 10 });
      const entry = audit.entries.find((e) => e.server_id === id);
      expect(entry?.details).toContain('Paper 1.21.11 -> Purpur 1.20.4');

      // The switched server starts under its new Java image.
      const start = await power(t.app, token, id, 'start');
      expect(start.statusCode, start.body).toBe(200);
      await waitForState(t.app, token, id, 'online');
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');
    });

    it('rolls back to the previous version when the new download fails', async () => {
      t.upstream.state.failDownloads = true;
      let res;
      let sawFailure = false;
      try {
        res = await req('POST', `/api/servers/${id}/change-version`, { type: 'paper', mcVersion: '1.21.11' });
        expect(res.statusCode, res.body).toBe(202);
        const row = await waitFor(async () => {
          const r = t.app.ctx.servers.getServerRow(id)!;
          if (r.install_state === 'installing') return null;
          return r;
        }, 12000);
        const server = (await req('GET', `/api/servers/${id}`)).json().server;
        expect(server.installState).toBe('ready');
        expect(row.type).toBe('purpur');
        expect(row.mc_version).toBe('1.20.4');
        expect(row.install_error).toMatch(/Version change failed/);
        expect(row.install_error).toMatch(/HTTP 500/);
        sawFailure = true;
      } finally {
        t.upstream.state.failDownloads = false;
      }
      expect(sawFailure).toBe(true);
      const logs = (await req('GET', `/api/servers/${id}/console`)).json().lines as string[];
      expect(logs.some((l) => l.includes('ERROR'))).toBe(true);

      // A pre-change backup was still taken before the failed attempt.
      const backups = (await req('GET', `/api/servers/${id}/backups`)).json().backups as Array<{ kind: string }>;
      expect(backups.filter((b) => b.kind === 'pre_change').length).toBeGreaterThanOrEqual(2);

      // And the server can still start normally afterwards.
      await power(t.app, token, id, 'start');
      await waitForState(t.app, token, id, 'online');
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');
    });
  });

  describe('scheduled tasks and automatic backups', () => {
    let id: string;
    let commandTaskId: string;

    beforeAll(async () => {
      const created = await createServer(t.app, token, { name: 'Scheduled Server', type: 'paper', mcVersion: '1.21.11' });
      id = created.id as string;
    });

    it('validates task input', async () => {
      const bad = [
        { type: 'restart', scheduleKind: 'daily' },
        { type: 'restart', scheduleKind: 'daily', atTime: '25:00' },
        { type: 'restart', scheduleKind: 'interval', intervalMinutes: 0 },
        { type: 'restart', scheduleKind: 'interval', intervalMinutes: 99999 },
        { type: 'command', scheduleKind: 'daily', atTime: '04:00' },
        { type: 'command', scheduleKind: 'daily', atTime: '04:00', command: '   ' },
        { type: 'stop', scheduleKind: 'daily', atTime: '04:00' },
        { type: 'restart', scheduleKind: 'weekly', atTime: '04:00' },
        { type: 'command', scheduleKind: 'daily', atTime: '04:00', command: 'x'.repeat(600) },
      ];
      for (const payload of bad) {
        const res = await req('POST', `/api/servers/${id}/tasks`, payload);
        expect([400, 404], JSON.stringify(payload).slice(0, 80)).toContain(res.statusCode);
      }
      expect((await req('GET', `/api/servers/${id}/tasks`)).json().tasks).toEqual([]);
    });

    it('creates, updates and deletes tasks with computed next run times', async () => {
      const daily = await req('POST', `/api/servers/${id}/tasks`, { type: 'restart', scheduleKind: 'daily', atTime: '04:00' });
      expect(daily.statusCode, daily.body).toBe(201);
      const task = daily.json().task;
      expect(task).toMatchObject({ type: 'restart', schedule_kind: 'daily', at_time: '04:00', enabled: 1, command: null });
      expect(Date.parse(task.next_run_at)).toBeGreaterThan(clock.getTime());
      expect(new Date(task.next_run_at).getHours()).toBe(4);

      const interval = await req('POST', `/api/servers/${id}/tasks`, { type: 'command', scheduleKind: 'interval', intervalMinutes: 30, command: '  say  hello from the scheduler  ' });
      expect(interval.statusCode, interval.body).toBe(201);
      commandTaskId = interval.json().task.id;
      expect(interval.json().task).toMatchObject({ type: 'command', command: 'say  hello from the scheduler', interval_minutes: 30 });
      expect(Date.parse(interval.json().task.next_run_at)).toBe(clock.getTime() + 30 * 60 * 1000);

      // PATCH: change the command, switch to daily, disable and re-enable.
      const patched = await req('PATCH', `/api/servers/${id}/tasks/${commandTaskId}`, { command: 'say tick tock', scheduleKind: 'daily', atTime: '06:15' });
      expect(patched.statusCode, patched.body).toBe(200);
      expect(patched.json().task).toMatchObject({ command: 'say tick tock', schedule_kind: 'daily', at_time: '06:15', interval_minutes: null });

      const disabled = await req('PATCH', `/api/servers/${id}/tasks/${commandTaskId}`, { enabled: false });
      expect(disabled.json().task).toMatchObject({ enabled: 0, next_run_at: null });
      const enabled = await req('PATCH', `/api/servers/${id}/tasks/${commandTaskId}`, { enabled: true });
      expect(enabled.json().task.enabled).toBe(1);
      expect(enabled.json().task.next_run_at).toBeTruthy();

      const badPatch = await req('PATCH', `/api/servers/${id}/tasks/${commandTaskId}`, { atTime: '99:99' });
      expect(badPatch.statusCode).toBe(400);
      const missing = await req('PATCH', `/api/servers/${id}/tasks/nope`, { enabled: false });
      expect(missing.statusCode).toBe(404);
    });

    it('runs due tasks on tick and advances their next run time', async () => {
      await power(t.app, token, id, 'start');
      await waitForState(t.app, token, id, 'online');
      const scheduler = t.app.ctx.scheduler;
      const past = new Date(clock.getTime() - 60_000).toISOString();
      t.app.ctx.db.prepare('UPDATE scheduled_tasks SET next_run_at = ? WHERE server_id = ?').run(past, id);

      await scheduler.tick();

      const tasks = (await req('GET', `/api/servers/${id}/tasks`)).json().tasks as Array<{ id: string; next_run_at: string; last_run_at: string | null }>;
      for (const task of tasks) {
        expect(Date.parse(task.next_run_at)).toBeGreaterThan(clock.getTime());
        expect(task.last_run_at).toBeTruthy();
      }
      await waitFor(() => t.app.ctx.servers.getConsoleBuffer(id, 300).some((l) => l.includes('[Server] tick tock')));
      // The restart task restarted the server (fresh start banner after the initial one).
      await waitForState(t.app, token, id, 'online');
      const logs = t.app.ctx.servers.getConsoleBuffer(id, 600);
      expect(logs.filter((l) => l.includes('Done (')) .length).toBeGreaterThanOrEqual(2);
      const audits = t.app.ctx.audit.list({ limit: 50 }).entries;
      expect(audits.some((e) => e.action === 'task.restart' && e.server_id === id)).toBe(true);
      expect(audits.some((e) => e.action === 'task.command' && e.server_id === id)).toBe(true);

      // A second tick right away does nothing because next_run_at is in the future.
      const before = t.app.ctx.servers.getConsoleBuffer(id, 600).length;
      await scheduler.tick();
      expect(t.app.ctx.servers.getConsoleBuffer(id, 600).length).toBe(before);
    });

    it('runs a scheduled command task only while the server is running', async () => {
      await power(t.app, token, id, 'stop');
      await waitForState(t.app, token, id, 'offline');
      const task = await req('POST', `/api/servers/${id}/tasks`, { type: 'command', scheduleKind: 'interval', intervalMinutes: 5, command: 'say should-not-run' });
      const taskId = task.json().task.id;
      t.app.ctx.db.prepare('UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?').run(new Date(clock.getTime() - 1000).toISOString(), taskId);
      await t.app.ctx.scheduler.tick();
      const after = t.app.ctx.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(taskId) as { next_run_at: string };
      expect(Date.parse(after.next_run_at)).toBeGreaterThan(clock.getTime());
      expect(t.app.ctx.servers.getConsoleBuffer(id, 600).some((l) => l.includes('should-not-run'))).toBe(false);

      const del = await req('DELETE', `/api/servers/${id}/tasks/${taskId}`);
      expect(del.statusCode).toBe(200);
      expect((await req('DELETE', `/api/servers/${id}/tasks/${taskId}`)).statusCode).toBe(404);
      const audit = t.app.ctx.audit.list({ action: 'task.delete', limit: 10 });
      expect(audit.entries.some((e) => e.server_id === id)).toBe(true);
    });

    it('creates automatic backups once per day at the configured time and keeps them', async () => {
      const before = await req('GET', `/api/servers/${id}`);
      expect(before.json().server.autoBackupEnabled).toBe(true);
      // Start from a clean slate: switching it off clears the schedule.
      const firstOff = await req('PATCH', `/api/servers/${id}`, { autoBackupEnabled: false });
      expect(firstOff.json().server.autoBackupEnabled).toBe(false);
      expect(firstOff.json().server.nextAutoBackupAt).toBeNull();

      const bad = await req('PATCH', `/api/servers/${id}`, { autoBackupTime: '25:99' });
      expect(bad.statusCode).toBe(400);
      const badRetention = await req('PATCH', `/api/servers/${id}`, { autoBackupRetention: 0 });
      expect(badRetention.statusCode).toBe(400);

      // It is 10:00 UTC in the test clock; schedule for 03:30 so the next run is tomorrow.
      const patch = await req('PATCH', `/api/servers/${id}`, { autoBackupEnabled: true, autoBackupTime: '03:30', autoBackupRetention: 3 });
      expect(patch.statusCode, patch.body).toBe(200);
      const nextAt = Date.parse(patch.json().server.nextAutoBackupAt);
      expect(nextAt).toBeGreaterThan(clock.getTime());
      const nextDate = new Date(nextAt);
      // Times are interpreted in the server's local timezone (what a beginner expects from "03:30 on this machine").
      expect([nextDate.getHours(), nextDate.getMinutes()]).toEqual([3, 30]);

      // Nothing is due yet.
      await t.app.ctx.scheduler.tick();
      expect(t.app.ctx.backups.list(id).filter((b) => b.kind === 'auto')).toHaveLength(0);

      // Move the clock past the scheduled time (using local time via computeNextRun-independent approach:
      // force next_auto_backup_at into the past, exactly as if the scheduled moment had arrived).
      advance(24 * 60 * 60 * 1000);
      t.app.ctx.db.prepare('UPDATE servers SET next_auto_backup_at = ? WHERE id = ?').run(new Date(clock.getTime() - 1000).toISOString(), id);
      await t.app.ctx.scheduler.tick();
      const auto = await waitFor(() => {
        const rows = t.app.ctx.backups.list(id).filter((b) => b.kind === 'auto');
        return rows.length ? rows[0]! : null;
      }, 8000);
      expect(auto.note).toBe('Scheduled automatic backup');
      expect(auto.local_present).toBe(1);
      expect(fs.existsSync(t.app.ctx.backups.backupPath(auto))).toBe(true);

      const rowAfter = t.app.ctx.servers.getServerRow(id)!;
      expect(Date.parse(rowAfter.next_auto_backup_at!)).toBeGreaterThan(clock.getTime());

      // The backup contains the server files.
      const { extractZipSafely } = await import('../src/services/zip.js');
      const out = fs.mkdtempSync(path.join(t.dir, 'auto-zip-'));
      await extractZipSafely(t.app.ctx.backups.backupPath(auto), out);
      expect(fs.existsSync(path.join(out, 'server.properties'))).toBe(true);
      expect(fs.existsSync(path.join(out, 'server.jar'))).toBe(true);

      // A second tick does not create a duplicate.
      await t.app.ctx.scheduler.tick();
      expect(t.app.ctx.backups.list(id).filter((b) => b.kind === 'auto')).toHaveLength(1);

      // Turning it off clears the schedule.
      const off = await req('PATCH', `/api/servers/${id}`, { autoBackupEnabled: false });
      expect(off.json().server.autoBackupEnabled).toBe(false);
      expect(off.json().server.nextAutoBackupAt).toBeNull();
    });

    it('changes the backup time and re-computes the next automatic backup', async () => {
      await req('PATCH', `/api/servers/${id}`, { autoBackupEnabled: true, autoBackupTime: '03:30' });
      const changed = await req('PATCH', `/api/servers/${id}`, { autoBackupTime: '23:45' });
      expect(changed.statusCode).toBe(200);
      const next = new Date(changed.json().server.nextAutoBackupAt);
      expect([next.getHours(), next.getMinutes()]).toEqual([23, 45]);
      expect(next.getTime()).toBeGreaterThan(clock.getTime());
    });
  });

  describe('panel database safety', () => {
    it('keeps server names sanitized and unique-per-user is not required', async () => {
      const a = await createServer(t.app, token, { name: '  Spaced\u0000\u0007  Name  ', type: 'paper', mcVersion: '1.21.11' });
      expect(a.name).toBe('Spaced Name');
      const b = await createServer(t.app, token, { name: 'Spaced Name', type: 'paper', mcVersion: '1.21.11' });
      expect(b.name).toBe('Spaced Name');
      expect(a.id).not.toBe(b.id);
      const rows = t.app.ctx.db.prepare('SELECT id FROM servers WHERE id IN (?, ?)').all(a.id as string, b.id as string) as ServerRow[];
      expect(rows).toHaveLength(2);
    });
  });
});
