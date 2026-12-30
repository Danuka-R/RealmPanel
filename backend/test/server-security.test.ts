import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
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

const WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function makePng(size: number): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 20;
    png.data[i + 1] = 160;
    png.data[i + 2] = 140;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe('server security: Discord alerts, crash auto-restart, JVM flags, MOTD icon, anti-bot/proxy/lockdown', () => {
  let t: TestApp;
  let token: string;
  let bobToken: string;
  let viewerToken: string;
  let modToken: string;
  let viewerId: string;
  let serverId: string;
  let serverDir: string;
  let bobServerId: string;
  let viewerServerId: string;

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, tk = token) =>
    t.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  const upload = (url: string, field: string, filename: string, content: Buffer, tk = token) => {
    const body = multipartBody({}, [{ field, filename, content }]);
    return t.app.inject({ method: 'POST', url, headers: { ...authHeaders(tk), ...body.headers }, payload: body.payload });
  };

  const auditCount = (action: string, sid = serverId) =>
    (t.app.ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND server_id = ?').get(action, sid) as { c: number }).c;

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    await createUser(t.app, token, 'bob', USER_PASSWORD, 'user');
    bobToken = await login(t.app, 'bob', USER_PASSWORD);
    viewerId = (await createUser(t.app, token, 'viewer1', USER_PASSWORD, 'viewer')).id;
    viewerToken = await login(t.app, 'viewer1', USER_PASSWORD);
    await createUser(t.app, token, 'moduser', USER_PASSWORD, 'moderator');
    modToken = await login(t.app, 'moduser', USER_PASSWORD);
    serverId = (await createServer(t.app, token, { name: 'Secure Paper', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    bobServerId = (await createServer(t.app, bobToken, { name: 'Bob Secure', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    // A server owned by the Viewer, for server-level permission checks.
    viewerServerId = (await createServer(t.app, token, { name: 'Viewer Secure', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(viewerId, viewerServerId);
  }, 120_000);

  afterAll(async () => {
    await t.close();
  });

  it('stores Discord webhooks encrypted, never returns them, sends test/join/crash alerts and auto-restarts after crashes up to the limit', async () => {
    const defaults = await req('GET', `/api/servers/${serverId}/alerts`);
    expect(defaults.statusCode).toBe(200);
    // New servers start with crash and security alerts switched on (they only send once a webhook is configured).
    expect(defaults.json()).toEqual({
      configured: false,
      alertCrash: true,
      alertJoin: false,
      alertSecurity: true,
      crashRestartEnabled: false,
      crashRestartMax: 3,
      crashRestartWindowMin: 10,
    });
    // Testing without a webhook is a 404 (nothing to send to).
    expect((await req('POST', `/api/servers/${serverId}/alerts/test`)).statusCode).toBe(404);

    // Invalid webhook URLs are rejected and nothing is saved.
    for (const bad of ['not a url', 'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', 'https://evil.example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', 'https://discord.com/api/webhooks/123/abc']) {
      const res = await req('PUT', `/api/servers/${serverId}/alerts`, { discordWebhook: bad });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().code).toBe('INVALID_WEBHOOK');
    }
    expect((t.app.ctx.db.prepare('SELECT discord_webhook FROM servers WHERE id = ?').get(serverId) as { discord_webhook: string | null }).discord_webhook).toBeNull();

    // Validation of the numeric settings.
    expect((await req('PUT', `/api/servers/${serverId}/alerts`, { crashRestartMax: 0 })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/alerts`, { crashRestartMax: 21 })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/alerts`, { crashRestartWindowMin: 0 })).statusCode).toBe(400);

    // Save the webhook and alert settings.
    const saved = await req('PUT', `/api/servers/${serverId}/alerts`, {
      discordWebhook: WEBHOOK,
      alertCrash: true,
      alertJoin: true,
      alertSecurity: true,
      crashRestartEnabled: true,
      crashRestartMax: 2,
      crashRestartWindowMin: 5,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({
      configured: true,
      alertCrash: true,
      alertJoin: true,
      alertSecurity: true,
      crashRestartEnabled: true,
      crashRestartMax: 2,
      crashRestartWindowMin: 5,
    });
    // The webhook URL is stored encrypted and never appears in API responses, logs or audit details.
    const raw = (t.app.ctx.db.prepare('SELECT discord_webhook FROM servers WHERE id = ?').get(serverId) as { discord_webhook: string | null }).discord_webhook as string;
    expect(raw).toBeTruthy();
    expect(raw).not.toContain('discord.com');
    expect(raw).not.toContain('ABCDEFGHIJKLMNOP');
    expect(t.app.ctx.secretBox.decrypt(raw)).toBe(WEBHOOK);
    const getAlerts = await req('GET', `/api/servers/${serverId}/alerts`);
    expect(JSON.stringify(getAlerts.json())).not.toContain('ABCDEFGHIJKLMNOP');
    const serverView = await req('GET', `/api/servers/${serverId}`);
    expect(serverView.json().server).toMatchObject({
      discordWebhookConfigured: true,
      alertCrash: true,
      alertJoin: true,
      alertSecurity: true,
      crashRestartEnabled: true,
      crashRestartMax: 2,
      crashRestartWindowMin: 5,
    });
    expect(JSON.stringify(serverView.json())).not.toContain('ABCDEFGHIJKLMNOP');
    const listView = await req('GET', '/api/servers');
    expect(JSON.stringify(listView.json())).not.toContain('ABCDEFGHIJKLMNOP');
    const auditText = JSON.stringify(t.app.ctx.db.prepare("SELECT details FROM audit_log WHERE action = 'server.alerts'").all());
    expect(auditText).not.toContain('ABCDEFGHIJKLMNOP');
    // The alert settings are echoed back without the URL; sending a second PUT without discordWebhook keeps it.
    const keep = await req('PUT', `/api/servers/${serverId}/alerts`, { alertSecurity: false });
    expect(keep.json().configured).toBe(true);

    // "Send test" posts an embed to the saved webhook.
    const test1 = await req('POST', `/api/servers/${serverId}/alerts/test`);
    expect(test1.statusCode).toBe(200);
    expect(test1.json()).toEqual({ ok: true, status: 204 });
    expect(t.upstream.state.discordCalls.at(-1)?.url).toBe(WEBHOOK);
    expect((t.upstream.state.discordCalls.at(-1)?.body.embeds as Array<{ title: string }>)[0]!.title).toBe('RealmPanel test alert');
    t.upstream.state.discordFail = true;
    const testFail = await req('POST', `/api/servers/${serverId}/alerts/test`);
    expect(testFail.statusCode).toBe(200);
    expect(testFail.json()).toEqual({ ok: false, status: 500 });
    t.upstream.state.discordFail = false;

    // Join alert fires when a player joins a running server with join alerts enabled.
    const before = t.upstream.state.discordCalls.length;
    expect((await req('PUT', `/api/servers/${serverId}/alerts`, { alertJoin: true })).statusCode).toBe(200);
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    t.runtime.joinPlayer(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 'Alexa');
    const joinCall = await waitFor(() => t.upstream.state.discordCalls.slice(before).find((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Player joined'));
    expect(joinCall.body.embeds).toEqual([expect.objectContaining({ title: 'Player joined', description: expect.stringContaining('Alexa') })]);

    // Crashes are noticed on the next status poll (the panel polls at most once per second), so poll the status endpoint
    // while waiting for the side effects.
    const pollStatus = async () => (await req('GET', `/api/servers/${serverId}/status`)).json().status as { state: string; lastCrash: { exitCode: number | null } | null };
    const pollCrashed = (check: () => boolean | unknown, timeoutMs = 9000) =>
      waitFor(async () => {
        const st = await pollStatus();
        return check() ? st : null;
      }, timeoutMs);

    // Crash #1: alert + automatic restart after ~1.2 s.
    const crashesBefore = auditCount('server.crash');
    const restartsBefore = auditCount('server.crash_restart');
    t.runtime.crash(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 1);
    const crashCall = await waitFor(async () => {
      await pollStatus();
      return t.upstream.state.discordCalls.slice(before).find((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Server crashed');
    });
    expect((crashCall.body.embeds as Array<{ description: string }>)[0]!.description).toContain('Secure Paper');
    await pollCrashed(() => auditCount('server.crash_restart') === restartsBefore + 1, 8000);
    await waitForState(t.app, token, serverId, 'online', 10_000);
    expect(auditCount('server.crash')).toBe(crashesBefore + 1);

    // Crash #2: restarted again (2 of 2 allowed in the window).
    t.runtime.crash(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 137);
    await pollCrashed(() => auditCount('server.crash_restart') === restartsBefore + 2, 8000);
    await waitForState(t.app, token, serverId, 'online', 10_000);
    expect(auditCount('server.crash_restart_limit')).toBe(0);
    const perf = (await req('GET', `/api/servers/${serverId}/performance`)).json();
    expect(perf).toMatchObject({ crashRestartEnabled: true, crashRestartMax: 2, crashRestartWindowMin: 5, crashRestarts: 2 });

    // Crash #3: the limit is reached, so it is NOT restarted and the user is alerted instead.
    const beforeLimitCalls = t.upstream.state.discordCalls.length;
    t.runtime.crash(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 1);
    await pollCrashed(() => auditCount('server.crash_restart_limit') === 1, 5000);
    const limitCall = await waitFor(async () => {
      await pollStatus();
      return t.upstream.state.discordCalls.slice(beforeLimitCalls).find((c) => (c.body.embeds as Array<{ title: string }>)[0]?.title === 'Crash restart limit reached');
    });
    expect((limitCall.body.embeds as Array<{ description: string }>)[0]!.description).toContain('2 times');
    await new Promise((r) => setTimeout(r, 1700));
    expect((await pollStatus()).state).toBe('offline');
    expect(auditCount('server.crash_restart')).toBe(restartsBefore + 2);

    // With crash alerts turned off, a crash produces no Discord message.
    await req('PUT', `/api/servers/${serverId}/alerts`, { alertCrash: false, crashRestartEnabled: false });
    const quietBefore = t.upstream.state.discordCalls.length;
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    t.runtime.crash(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 1);
    await pollCrashed(() => auditCount('server.crash') === crashesBefore + 4, 5000);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await pollStatus()).state).toBe('offline');
    expect(t.upstream.state.discordCalls.length).toBe(quietBefore);

    // Removing the webhook clears it ('' or null) and testing then returns 404 again.
    const removed = await req('PUT', `/api/servers/${serverId}/alerts`, { discordWebhook: '' });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().configured).toBe(false);
    expect((t.app.ctx.db.prepare('SELECT discord_webhook FROM servers WHERE id = ?').get(serverId) as { discord_webhook: string | null }).discord_webhook).toBeNull();
    expect((await req('POST', `/api/servers/${serverId}/alerts/test`)).statusCode).toBe(404);
    // A failing webhook on join never breaks the server: set a webhook, make Discord fail, join still works.
    expect((await req('PUT', `/api/servers/${serverId}/alerts`, { discordWebhook: WEBHOOK, alertJoin: true })).statusCode).toBe(200);
    t.upstream.state.discordFail = true;
    expect((await power(t.app, token, serverId, 'start')).statusCode).toBe(200);
    await waitForState(t.app, token, serverId, 'online');
    t.runtime.joinPlayer(t.app.ctx.servers.getServerRow(serverId)!.container_id!, 'Bob');
    await waitFor(() => req('GET', `/api/servers/${serverId}/players/manage`).then((r) => (r.json().online as string[]).includes('Bob')));
    t.upstream.state.discordFail = false;
    await power(t.app, token, serverId, 'stop');
    await waitForState(t.app, token, serverId, 'offline');
    await req('PUT', `/api/servers/${serverId}/alerts`, { discordWebhook: null, alertJoin: false });
  }, 90_000);

  it('validates and stores JVM flags, uses Aikar flags plus custom arguments in the container command, and keeps them out of other users\' reach', async () => {
    const def = await req('GET', `/api/servers/${serverId}/jvm`);
    expect(def.statusCode).toBe(200);
    expect(def.json()).toEqual({ aikarFlags: false, customJvmArgs: null });

    // Every custom argument must start with "-" and the value must be one line with no control characters.
    for (const bad of ['UseG1GC', '-XX:+UseG1GC -Dfoo=bar extra', '-XX:+UseG1GC\n-XX:+PrintGC', '-XX:+UseG1GC\r-Xmx1G', '-X'.repeat(400), Array.from({ length: 61 }, () => '-XX:+UseG1GC').join(' '), '-XX:+UseG1GC\tfoo']) {
      const res = await req('PUT', `/api/servers/${serverId}/jvm`, { customJvmArgs: bad });
      expect(res.statusCode, JSON.stringify(bad.slice(0, 60))).toBe(400);
    }
    expect((await req('GET', `/api/servers/${serverId}/jvm`)).json()).toEqual({ aikarFlags: false, customJvmArgs: null });

    // Valid custom flags are trimmed and normalised.
    const saved = await req('PUT', `/api/servers/${serverId}/jvm`, {
      aikarFlags: true,
      customJvmArgs: '  -XX:+UseG1GC   -XX:MaxGCPauseMillis=120 -Dsome.property=value  ',
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ aikarFlags: true, customJvmArgs: '-XX:+UseG1GC -XX:MaxGCPauseMillis=120 -Dsome.property=value' });
    const row = t.app.ctx.servers.getServerRow(serverId)!;
    expect(row.aikar_flags).toBe(1);
    const spec = t.app.ctx.servers.buildContainerSpec(row);
    expect(spec.cmd).toEqual(
      expect.arrayContaining([
        '-Xmx1024M',
        '-XX:+UseG1GC',
        '-XX:MaxGCPauseMillis=120',
        '-Dsome.property=value',
        '-Dusing.aikars.flags=https://mcflags.emc.gs',
        '-Daikars.new.flags=true',
        '-jar',
        'server.jar',
      ]),
    );
    // Without Aikar flags only the custom arguments are added.
    const onlyCustom = await req('PUT', `/api/servers/${serverId}/jvm`, { aikarFlags: false });
    expect(onlyCustom.json()).toEqual({ aikarFlags: false, customJvmArgs: '-XX:+UseG1GC -XX:MaxGCPauseMillis=120 -Dsome.property=value' });
    const spec2 = t.app.ctx.servers.buildContainerSpec(t.app.ctx.servers.getServerRow(serverId)!);
    expect(spec2.cmd).toContain('-XX:MaxGCPauseMillis=120');
    expect(spec2.cmd).not.toContain('-XX:+ParallelRefProcEnabled');
    // null / empty clears the custom flags.
    const cleared = await req('PUT', `/api/servers/${serverId}/jvm`, { customJvmArgs: '   ' });
    expect(cleared.json()).toEqual({ aikarFlags: false, customJvmArgs: null });
    expect(t.app.ctx.servers.getServerRow(serverId)!.custom_jvm_args).toBeNull();
    // Setting the same flags while the server runs still records the change for the next restart.
    expect((await req('PUT', `/api/servers/${serverId}/jvm`, { aikarFlags: true, customJvmArgs: '-XX:+UseG1GC' })).statusCode).toBe(200);
    expect(auditCount('server.jvm')).toBeGreaterThan(0);

    // Isolation: another user gets 404, never sees or changes the flags.
    expect((await req('GET', `/api/servers/${serverId}/jvm`, undefined, bobToken)).statusCode).toBe(404);
    expect((await req('PUT', `/api/servers/${serverId}/jvm`, { aikarFlags: false }, bobToken)).statusCode).toBe(404);
    expect(t.app.ctx.servers.getServerRow(serverId)!.aikar_flags).toBe(1);
  });

  it('accepts only a real 64x64 PNG under 64 KB as MOTD icon, writes server-icon.png and lets Viewers read it', async () => {
    const empty = await req('GET', `/api/servers/${serverId}/motd-icon`);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ icon: null, configured: false });

    const png = makePng(64);
    const ok = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'server-icon.png', png);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().configured).toBe(true);
    expect(ok.json().icon).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(fs.readFileSync(path.join(serverDir, 'server-icon.png')).equals(png)).toBe(true);
    expect((await req('GET', `/api/servers/${serverId}/motd-icon`)).json().configured).toBe(true);
    // The serialized server carries the icon for the UI, and the audit log records the change.
    expect((await req('GET', `/api/servers/${serverId}`)).json().server.motdIcon).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(auditCount('server.motd_icon')).toBe(1);

    // Wrong dimensions, wrong format, empty file and oversized files are rejected; the old icon stays.
    const small = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'small.png', makePng(32));
    expect(small.statusCode).toBe(400);
    expect(small.json().code).toBe('INVALID_ICON');
    expect(small.json().error).toContain('64x64');
    const big = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'big.png', makePng(128));
    expect(big.statusCode).toBe(400);
    const notPng = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'fake.png', Buffer.from('GIF89a not a png'));
    expect(notPng.statusCode).toBe(400);
    expect(notPng.json().code).toBe('INVALID_ICON');
    // A PNG header followed by garbage is rejected by the decoder.
    const garbage = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'bad.png', Buffer.concat([png.subarray(0, 8), Buffer.from('garbage-not-a-png')]));
    expect(garbage.statusCode).toBe(400);
    expect(garbage.json().code).toBe('INVALID_ICON');
    const emptyFile = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'empty.png', Buffer.alloc(0));
    expect(emptyFile.statusCode).toBe(400);
    const tooLarge = await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'large.png', Buffer.concat([png, Buffer.alloc(70 * 1024)]));
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json().code).toBe('ICON_TOO_LARGE');
    expect((await req('GET', `/api/servers/${serverId}/motd-icon`)).json().icon).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(auditCount('server.motd_icon')).toBe(1);

    // The "file" form field also works; replacing the icon overwrites server-icon.png.
    const png2 = PNG.sync.write(Object.assign(new PNG({ width: 64, height: 64 }), { data: Buffer.alloc(64 * 64 * 4, 255) }));
    const replaced = await upload(`/api/servers/${serverId}/motd-icon`, 'file', 'other.png', png2);
    expect(replaced.statusCode, replaced.body).toBe(200);
    expect(fs.readFileSync(path.join(serverDir, 'server-icon.png')).equals(png2)).toBe(true);

    // Viewers can read the icon (server.view) on their own server but cannot change or delete it.
    const viewerRead = await req('GET', `/api/servers/${viewerServerId}/motd-icon`, undefined, viewerToken);
    expect(viewerRead.statusCode).toBe(200);
    expect((await upload(`/api/servers/${viewerServerId}/motd-icon`, 'icon', 'icon.png', png, viewerToken)).statusCode).toBe(403);
    expect((await req('DELETE', `/api/servers/${viewerServerId}/motd-icon`, undefined, viewerToken)).statusCode).toBe(403);
    // Other users get 404 on read and write.
    expect((await req('GET', `/api/servers/${serverId}/motd-icon`, undefined, bobToken)).statusCode).toBe(404);
    expect((await upload(`/api/servers/${serverId}/motd-icon`, 'icon', 'icon.png', png, bobToken)).statusCode).toBe(404);

    // Delete removes the file and the stored data URL.
    const del = await req('DELETE', `/api/servers/${serverId}/motd-icon`);
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true, icon: null, configured: false });
    expect(fs.existsSync(path.join(serverDir, 'server-icon.png'))).toBe(false);
    expect((await req('GET', `/api/servers/${serverId}/motd-icon`)).json()).toEqual({ icon: null, configured: false });
    expect((await req('DELETE', `/api/servers/${serverId}/motd-icon`)).statusCode).toBe(200);
  });

  it('configures anti-bot, proxy forwarding (encrypted secret + paper-global.yml), lockdown, whitelist and throttling', async () => {
    const initial = await req('GET', `/api/servers/${serverId}/security`);
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      antiBotEnabled: false,
      antiBotMaxJoinsPerMinute: 8,
      antiBotMinPlaytimeSec: 30,
      antiBotWhitelistOnly: false,
      proxyMode: 'none',
      proxySecretConfigured: false,
      lockdownMode: false,
      whitelistEnforced: false,
      maxConnectionsPerIp: 0,
      connectionThrottleMs: 0,
      encryptBackups: false,
    });

    // Validation bounds.
    expect((await req('PUT', `/api/servers/${serverId}/security`, { proxyMode: 'unknown' })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/security`, { antiBotMaxJoinsPerMinute: 0 })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/security`, { connectionThrottleMs: 60001 })).statusCode).toBe(400);
    expect((await req('PUT', `/api/servers/${serverId}/security`, { maxConnectionsPerIp: -1 })).statusCode).toBe(400);

    // One PUT with everything: Velocity mode generates a secret, returns it once and writes the Paper proxy config.
    const saved = await req('PUT', `/api/servers/${serverId}/security`, {
      antiBotEnabled: true,
      antiBotMaxJoinsPerMinute: 5,
      antiBotMinPlaytimeSec: 2,
      antiBotWhitelistOnly: true,
      proxyMode: 'velocity',
      whitelistEnforced: true,
      maxConnectionsPerIp: 2,
      connectionThrottleMs: 1500,
      encryptBackups: true,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const body = saved.json();
    expect(body).toMatchObject({
      antiBotEnabled: true,
      antiBotMaxJoinsPerMinute: 5,
      antiBotMinPlaytimeSec: 2,
      antiBotWhitelistOnly: true,
      proxyMode: 'velocity',
      proxySecretConfigured: true,
      proxySecretGenerated: true,
      whitelistEnforced: true,
      maxConnectionsPerIp: 2,
      connectionThrottleMs: 1500,
      encryptBackups: true,
    });
    const secret = body.proxySecret as string;
    expect(secret).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    // Stored encrypted at rest.
    const stored = (t.app.ctx.db.prepare('SELECT proxy_secret FROM servers WHERE id = ?').get(serverId) as { proxy_secret: string | null }).proxy_secret as string;
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(secret);
    expect(t.app.ctx.secretBox.decrypt(stored)).toBe(secret);
    // config/paper-global.yml is written with modern forwarding and the same secret.
    const paperGlobal = fs.readFileSync(path.join(serverDir, 'config', 'paper-global.yml'), 'utf8');
    expect(paperGlobal).toContain('velocity:');
    expect(paperGlobal).toContain('enabled: true');
    expect(paperGlobal).toContain(`secret: '${secret}'`);
    // server.properties has whitelist on, bukkit.yml has the throttle.
    const props = fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8');
    expect(props).toMatch(/^white-list=true$/m);
    expect(props).toMatch(/^enforce-whitelist=true$/m);
    expect(fs.readFileSync(path.join(serverDir, 'bukkit.yml'), 'utf8')).toMatch(/^\s*connection-throttle:\s*1500$/m);

    // The secret is never returned by GET (only "configured"), and a later PUT does not regenerate it.
    const fresh = await req('GET', `/api/servers/${serverId}/security`);
    expect(fresh.json().proxySecret).toBeUndefined();
    expect(JSON.stringify(fresh.json())).not.toContain(secret);
    expect((await req('GET', `/api/servers/${serverId}`)).json().server).toMatchObject({ proxyMode: 'velocity', proxySecretConfigured: true, antiBotEnabled: true, lockdownMode: false });
    expect(JSON.stringify((await req('GET', `/api/servers/${serverId}`)).json())).not.toContain(secret);
    const again = await req('PUT', `/api/servers/${serverId}/security`, { antiBotMaxJoinsPerMinute: 7 });
    expect(again.statusCode).toBe(200);
    expect(again.json().proxySecret).toBeUndefined();
    expect(again.json().proxySecretGenerated).toBeUndefined();
    expect(again.json().antiBotMaxJoinsPerMinute).toBe(7);
    expect(t.app.ctx.secretBox.decrypt((t.app.ctx.db.prepare('SELECT proxy_secret FROM servers WHERE id = ?').get(serverId) as { proxy_secret: string }).proxy_secret)).toBe(secret);

    // Rotating the secret returns a new one and rewrites paper-global.yml.
    const rotated = await req('POST', `/api/servers/${serverId}/security/proxy-secret`);
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json().proxyMode).toBe('velocity');
    expect(rotated.json().proxySecretConfigured).toBe(true);
    const secret2 = rotated.json().secret as string;
    expect(secret2).not.toBe(secret);
    const paperGlobal2 = fs.readFileSync(path.join(serverDir, 'config', 'paper-global.yml'), 'utf8');
    expect(paperGlobal2).toContain(`secret: '${secret2}'`);
    expect(paperGlobal2).not.toContain(secret);
    expect(auditCount('server.proxy_secret')).toBe(1);

    // tcpShield uses the same modern forwarding config; bungeeguard/none do not write paper-global.yml on their own.
    fs.rmSync(path.join(serverDir, 'config', 'paper-global.yml'), { force: true });
    const tcp = await req('PUT', `/api/servers/${serverId}/security`, { proxyMode: 'tcpShield' });
    expect(tcp.statusCode).toBe(200);
    expect(tcp.json().proxyMode).toBe('tcpShield');
    expect(fs.readFileSync(path.join(serverDir, 'config', 'paper-global.yml'), 'utf8')).toContain(`secret: '${secret2}'`);
    fs.rmSync(path.join(serverDir, 'config', 'paper-global.yml'), { force: true });
    const none = await req('PUT', `/api/servers/${serverId}/security`, { proxyMode: 'none' });
    expect(none.json().proxyMode).toBe('none');
    expect(fs.existsSync(path.join(serverDir, 'config', 'paper-global.yml'))).toBe(false);

    // Lockdown toggles on/off via both endpoints and records a security event when enabled.
    const lock = await req('POST', `/api/servers/${serverId}/lockdown`, { enabled: true });
    expect(lock.statusCode).toBe(200);
    expect(lock.json()).toEqual({ ok: true, lockdownMode: true });
    expect((await req('GET', `/api/servers/${serverId}/security`)).json().lockdownMode).toBe(true);
    const events = (await t.app.ctx.db.prepare("SELECT kind, detail FROM security_events WHERE kind = 'lockdown_enabled'").all()) as Array<{ kind: string; detail: string }>;
    expect(events.some((e) => e.detail.includes('Secure Paper'))).toBe(true);
    expect(auditCount('server.lockdown')).toBe(1);
    const unlock = await req('POST', `/api/servers/${serverId}/lockdown`, { enabled: false });
    expect(unlock.json()).toEqual({ ok: true, lockdownMode: false });
    expect((await req('GET', `/api/servers/${serverId}/security`)).json().lockdownMode).toBe(false);
    // The PUT endpoint toggles lockdown as well; enabling via PUT also records an event.
    await req('PUT', `/api/servers/${serverId}/security`, { lockdownMode: true });
    expect((await t.app.ctx.db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'lockdown_enabled'").get() as { c: number }).c).toBe(2);
    await req('PUT', `/api/servers/${serverId}/security`, { lockdownMode: false });
    expect((await req('POST', `/api/servers/${serverId}/lockdown`, { enabled: 'yes' })).statusCode).toBe(400);

    // Whitelist enforcement toggles white-list + enforce-whitelist in server.properties.
    const wlOff = await req('POST', `/api/servers/${serverId}/whitelist-enforce`, { enabled: false });
    expect(wlOff.json()).toEqual({ ok: true, whitelistEnforced: false });
    expect(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8')).toMatch(/^white-list=false$/m);
    await req('POST', `/api/servers/${serverId}/whitelist-enforce`, { enabled: true });
    expect(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8')).toMatch(/^enforce-whitelist=true$/m);

    // Throttle 0 and maxConnectionsPerIp 0 disable the limits again.
    const off = await req('PUT', `/api/servers/${serverId}/security`, { connectionThrottleMs: 0, maxConnectionsPerIp: 0 });
    expect(off.json()).toMatchObject({ connectionThrottleMs: 0, maxConnectionsPerIp: 0 });
    expect(fs.readFileSync(path.join(serverDir, 'bukkit.yml'), 'utf8')).toMatch(/^\s*connection-throttle:\s*0$/m);
    // The changed settings are audited.
    expect(auditCount('server.security')).toBeGreaterThanOrEqual(3);
  });

  it('enforces server.security / server.alerts permissions on the server and isolates other users', async () => {
    const protectedCalls: Array<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; payload?: unknown; permission: string }> = [
      { method: 'GET', url: `/api/servers/${viewerServerId}/alerts`, permission: 'server.alerts' },
      { method: 'PUT', url: `/api/servers/${viewerServerId}/alerts`, payload: { alertCrash: true }, permission: 'server.alerts' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/alerts/test`, permission: 'server.alerts' },
      { method: 'GET', url: `/api/servers/${viewerServerId}/jvm`, permission: 'server.alerts' },
      { method: 'PUT', url: `/api/servers/${viewerServerId}/jvm`, payload: { aikarFlags: true }, permission: 'server.alerts' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/motd-icon`, permission: 'server.alerts' },
      { method: 'DELETE', url: `/api/servers/${viewerServerId}/motd-icon`, permission: 'server.alerts' },
      { method: 'GET', url: `/api/servers/${viewerServerId}/security`, permission: 'server.security' },
      { method: 'PUT', url: `/api/servers/${viewerServerId}/security`, payload: { antiBotEnabled: true }, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/security/proxy-secret`, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/lockdown`, payload: { enabled: true }, permission: 'server.security' },
      { method: 'POST', url: `/api/servers/${viewerServerId}/whitelist-enforce`, payload: { enabled: true }, permission: 'server.security' },
    ];
    for (const c of protectedCalls) {
      const res = await req(c.method, c.url, c.payload, viewerToken);
      expect(res.statusCode, `${c.method} ${c.url} -> ${res.body}`).toBe(403);
      expect(res.json().code).toBe('PERMISSION_DENIED');
      expect(res.json().details.permission).toBe(c.permission);
    }
    // The Viewer keeps the read-only MOTD icon endpoint and server view.
    expect((await req('GET', `/api/servers/${viewerServerId}/motd-icon`, undefined, viewerToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${viewerServerId}`, undefined, viewerToken)).json().server).toMatchObject({
      antiBotEnabled: false,
      lockdownMode: false,
      proxyMode: 'none',
      proxySecretConfigured: false,
    });
    // Nothing the Viewer tried had any effect.
    const viewerRow = t.app.ctx.servers.getServerRow(viewerServerId)!;
    expect(viewerRow.anti_bot_enabled).toBe(0);
    expect(viewerRow.lockdown_mode).toBe(0);
    expect(viewerRow.aikar_flags).toBe(0);

    // A Moderator has server.alerts and server.security on their own server (create + transfer ownership).
    const modServerId = (await createServer(t.app, token, { name: 'Mod Secure', type: 'paper', mcVersion: '1.21.11', ramMb: 1024 })).id as string;
    const modId = (t.app.ctx.db.prepare("SELECT id FROM users WHERE username = 'moduser'").get() as { id: string }).id;
    t.app.ctx.db.prepare('UPDATE servers SET user_id = ? WHERE id = ?').run(modId, modServerId);
    expect((await req('GET', `/api/servers/${modServerId}/alerts`, undefined, modToken)).statusCode).toBe(200);
    expect((await req('PUT', `/api/servers/${modServerId}/alerts`, { alertCrash: true }, modToken)).statusCode).toBe(200);
    expect((await req('PUT', `/api/servers/${modServerId}/security`, { antiBotEnabled: true, antiBotMaxJoinsPerMinute: 3 }, modToken)).statusCode).toBe(200);
    // The Moderator cannot touch Bob's or the admin's server.
    expect((await req('GET', `/api/servers/${serverId}/security`, undefined, modToken)).statusCode).toBe(404);
    expect((await req('PUT', `/api/servers/${bobServerId}/alerts`, { alertCrash: true }, modToken)).statusCode).toBe(404);

    // Other users (including legacy 'user' and admin) get 404 on every endpoint for someone else's server.
    const bobViewerProbes: Array<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; payload?: unknown }> = [
      { method: 'GET', url: `/api/servers/${serverId}/alerts` },
      { method: 'PUT', url: `/api/servers/${serverId}/alerts`, payload: { alertCrash: true } },
      { method: 'POST', url: `/api/servers/${serverId}/alerts/test` },
      { method: 'GET', url: `/api/servers/${serverId}/jvm` },
      { method: 'PUT', url: `/api/servers/${serverId}/jvm`, payload: { aikarFlags: false } },
      { method: 'GET', url: `/api/servers/${serverId}/motd-icon` },
      { method: 'POST', url: `/api/servers/${serverId}/motd-icon` },
      { method: 'DELETE', url: `/api/servers/${serverId}/motd-icon` },
      { method: 'GET', url: `/api/servers/${serverId}/security` },
      { method: 'PUT', url: `/api/servers/${serverId}/security`, payload: { antiBotEnabled: false } },
      { method: 'POST', url: `/api/servers/${serverId}/security/proxy-secret` },
      { method: 'POST', url: `/api/servers/${serverId}/lockdown`, payload: { enabled: true } },
      { method: 'POST', url: `/api/servers/${serverId}/whitelist-enforce`, payload: { enabled: false } },
    ];
    for (const p of bobViewerProbes) {
      const res = await req(p.method, p.url, p.payload, bobToken);
      expect(res.statusCode, `bob ${p.method} ${p.url} -> ${res.body}`).toBe(404);
      expect(res.json().code).toBe('NOT_FOUND');
      // Admin does not bypass ownership: probing Bob's server as admin is also 404.
      const adminOnBob = await req(p.method, p.url.replace(serverId, bobServerId), p.payload, token);
      expect(adminOnBob.statusCode, `admin ${p.method} ${p.url}`).toBe(404);
    }
    // And Bob can use the endpoints on his own server.
    expect((await req('GET', `/api/servers/${bobServerId}/security`, undefined, bobToken)).statusCode).toBe(200);
    expect((await req('PUT', `/api/servers/${bobServerId}/security`, { antiBotEnabled: true, antiBotMaxJoinsPerMinute: 4 }, bobToken)).statusCode).toBe(200);
    expect((await req('GET', `/api/servers/${bobServerId}/alerts`, undefined, bobToken)).statusCode).toBe(200);
  });
});
