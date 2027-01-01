import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NET_HELPER_PATH, type CommandExecutor } from '../src/services/security.js';
import { parseMeminfoSwap, parseProcSwaps } from '../src/services/system.js';
import { USER_PASSWORD, authHeaders, createTestApp, createUser, login, setupAdmin, type TestApp } from './helpers.js';

type Method = 'GET' | 'POST' | 'DELETE';

describe('swap parsing helpers', () => {
  it('reads SwapTotal and SwapFree from /proc/meminfo', () => {
    const meminfo = ['MemTotal:        8388608 kB', 'MemFree:         2097152 kB', 'SwapTotal:       2097152 kB', 'SwapFree:        1572864 kB', ''].join('\n');
    expect(parseMeminfoSwap(meminfo)).toEqual({ totalKb: 2097152, freeKb: 1572864 });

    // Older kernels or machines without swap can omit the fields or report zero.
    expect(parseMeminfoSwap('MemTotal: 1024 kB\n')).toEqual({ totalKb: 0, freeKb: 0 });
    expect(parseMeminfoSwap('SwapTotal: 0 kB\nSwapFree: 0 kB\n')).toEqual({ totalKb: 0, freeKb: 0 });
    // Free can never exceed total.
    expect(parseMeminfoSwap('SwapTotal: 1024 kB\nSwapFree: 2048 kB\n')).toEqual({ totalKb: 1024, freeKb: 1024 });
  });

  it('parses /proc/swaps entries and recognises /swapfile only', () => {
    const procSwaps = [
      'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority',
      '/swapfile                               file\t\t2097148\t\t524284\t\t-2',
      '/dev/sda2                               partition\t1048572\t\t0\t\t-3',
      '',
    ].join('\n');
    const entries = parseProcSwaps(procSwaps);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ filename: '/swapfile', type: 'file', sizeKb: 2097148, usedKb: 524284, priority: -2 });
    expect(entries[1]).toMatchObject({ filename: '/dev/sda2', type: 'partition', sizeKb: 1048572, usedKb: 0, priority: -3 });
    expect(parseProcSwaps('')).toEqual([]);
  });
});

describe('swap management API', () => {
  let on: TestApp;
  let off: TestApp;
  let ownerToken: string;
  let adminToken: string;
  let userToken: string;
  let watcherToken: string;
  let offAdminToken: string;
  let execCalls: Array<{ command: string; args: string[] }> = [];
  let execResult = { code: 0, stdout: 'ok\n', stderr: '' };
  const fakeExec: CommandExecutor = async (command, args) => {
    execCalls.push({ command, args: [...args] });
    return { ...execResult };
  };

  const onReq = (method: Method, url: string, payload?: unknown, tk = ownerToken) =>
    on.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });
  const offReq = (method: Method, url: string, payload?: unknown, tk = ownerToken) =>
    off.app.inject({ method, url, headers: authHeaders(tk), payload: payload as never });

  beforeAll(async () => {
    on = await createTestApp({ systemExec: fakeExec });
    off = await createTestApp();
    ownerToken = (await setupAdmin(on.app)).token;
    const offOwnerToken = (await setupAdmin(off.app)).token;
    offAdminToken = await login(off.app, (await createUser(off.app, offOwnerToken, 'admin2', USER_PASSWORD, 'admin')).username, USER_PASSWORD);
    adminToken = await login(on.app, (await createUser(on.app, ownerToken, 'admin2', USER_PASSWORD, 'admin')).username, USER_PASSWORD);
    userToken = await login(on.app, (await createUser(on.app, ownerToken, 'bob', USER_PASSWORD, 'user')).username, USER_PASSWORD);
    const roleRes = await onReq('POST', '/api/roles', { name: 'Settings Viewer', permissions: ['panel.settings'] });
    expect(roleRes.statusCode, roleRes.body).toBe(201);
    const roleKey = roleRes.json().role.key as string;
    watcherToken = await login(on.app, (await createUser(on.app, ownerToken, 'watcher', USER_PASSWORD, roleKey)).username, USER_PASSWORD);
  });

  afterAll(async () => {
    await on.close();
    await off.close();
  });

  it('includes swap usage and management permissions in system stats', async () => {
    const ownerRes = await onReq('GET', '/api/system/stats');
    expect(ownerRes.statusCode, ownerRes.body).toBe(200);
    const stats = ownerRes.json();
    expect(stats.swap.totalMb).toBeGreaterThanOrEqual(0);
    expect(stats.swap.usedMb).toBeGreaterThanOrEqual(0);
    expect(stats.swap.freeMb).toBeGreaterThanOrEqual(0);
    expect(stats.swap.percent).toBeGreaterThanOrEqual(0);
    expect(stats.swap.percent).toBeLessThanOrEqual(100);
    expect(stats.swap.swapfile).toMatchObject({ exists: expect.any(Boolean), active: expect.any(Boolean) });
    expect(stats.swap).toMatchObject({ ownerAdminOnly: true, systemOpsEnabled: true, canManage: true });

    // A custom role with panel.settings can view stats but is not allowed to manage swap.
    const watcherRes = await onReq('GET', '/api/system/stats', undefined, watcherToken);
    expect(watcherRes.statusCode, watcherRes.body).toBe(200);
    expect(watcherRes.json().swap).toMatchObject({ ownerAdminOnly: false, systemOpsEnabled: true, canManage: false });

    // A regular user cannot view VPS stats at all.
    expect((await onReq('GET', '/api/system/stats', undefined, userToken)).statusCode).toBe(403);

    // System operations disabled: stats are readable but swap management is unavailable.
    const offStats = await offReq('GET', '/api/system/stats', undefined, offAdminToken);
    expect(offStats.statusCode, offStats.body).toBe(200);
    expect(offStats.json().swap).toMatchObject({ ownerAdminOnly: true, systemOpsEnabled: false, canManage: false });
  });

  it('adds, replaces and removes swap through the privileged helper and audits actor and size', async () => {
    execCalls = [];
    execResult = { code: 0, stdout: 'Created 2048 MB swap file at /swapfile\n', stderr: '' };
    const added = await onReq('POST', '/api/system/swap', { sizeMb: 2048 });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json()).toMatchObject({ ok: true, sizeMb: 2048 });
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'swap-add', '2048', '0'] }]);
    const addAudit = on.app.ctx.audit.list({ action: 'system.swap_add', limit: 5 }).entries[0];
    expect(addAudit).toMatchObject({ action: 'system.swap_add', username: 'admin' });
    expect(addAudit!.details).toContain('2048 MB');

    // An Admin (not only the Owner) can replace the swap file when confirmReplace is passed.
    execCalls = [];
    execResult = { code: 0, stdout: 'Replaced existing /swapfile with 4096 MB swap\n', stderr: '' };
    const replaced = await onReq('POST', '/api/system/swap', { sizeMb: 4096, confirmReplace: true }, adminToken);
    expect(replaced.statusCode, replaced.body).toBe(200);
    expect(replaced.json()).toMatchObject({ ok: true, sizeMb: 4096 });
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'swap-add', '4096', '1'] }]);
    const replaceAudit = on.app.ctx.audit.list({ action: 'system.swap_add', limit: 5 }).entries[0];
    expect(replaceAudit).toMatchObject({ action: 'system.swap_add', username: 'admin2' });
    expect(replaceAudit!.details).toContain('4096 MB');
    expect(replaceAudit!.details).toContain('replaced');

    // Removing passes no extra arguments and reports the removed size in the audit log.
    execCalls = [];
    execResult = {
      code: 0,
      stdout: '[realmpanel-net] Removed /swapfile (4096 MB swap); other swap devices were not touched\n',
      stderr: '',
    };
    const removed = await onReq('DELETE', '/api/system/swap');
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json()).toMatchObject({ ok: true, removedMb: 4096 });
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'swap-remove'] }]);
    const removeAudit = on.app.ctx.audit.list({ action: 'system.swap_remove', limit: 5 }).entries[0];
    expect(removeAudit).toMatchObject({ action: 'system.swap_remove', username: 'admin' });
    expect(removeAudit!.details).toContain('4096 MB');
  });

  it('surfaces helper safety refusals as 409 responses with clear codes', async () => {
    const beforeCount = on.app.ctx.audit.list({ limit: 500 }).total;

    execCalls = [];
    execResult = {
      code: 1,
      stdout: '',
      stderr: '[realmpanel-net] ERROR[SWAP_REPLACE_REQUIRED]: /swapfile already exists with a different size (4096 MB). Confirm replacing it to continue.\n',
    };
    const replaceRequired = await onReq('POST', '/api/system/swap', { sizeMb: 1024 });
    expect(replaceRequired.statusCode, replaceRequired.body).toBe(409);
    expect(replaceRequired.json()).toMatchObject({ code: 'SWAP_REPLACE_REQUIRED' });
    expect(replaceRequired.json().error).toContain('/swapfile already exists');
    expect(execCalls).toEqual([{ command: 'sudo', args: ['-n', NET_HELPER_PATH, 'swap-add', '1024', '0'] }]);

    execCalls = [];
    execResult = {
      code: 1,
      stdout: '',
      stderr: '[realmpanel-net] ERROR[SWAP_NOT_ENOUGH_SPACE]: not enough free disk space for 4096 MB swap plus a 1 GB safety margin (only 1024 MB free)\n',
    };
    const noSpace = await onReq('POST', '/api/system/swap', { sizeMb: 4096 });
    expect(noSpace.statusCode, noSpace.body).toBe(409);
    expect(noSpace.json()).toMatchObject({ code: 'SWAP_NOT_ENOUGH_SPACE' });
    expect(noSpace.json().error).toContain('not enough free disk space');

    execCalls = [];
    execResult = { code: 1, stdout: '', stderr: 'mkswap: /swapfile: failed\n' };
    const generic = await onReq('POST', '/api/system/swap', { sizeMb: 2048 });
    expect(generic.statusCode, generic.body).toBe(409);
    expect(generic.json()).toMatchObject({ code: 'SWAP_ADD_FAILED' });
    expect(generic.json().error).toContain('mkswap');

    execCalls = [];
    execResult = {
      code: 1,
      stdout: '',
      stderr: '[realmpanel-net] ERROR[SWAP_NOT_FOUND]: no RealmPanel-managed /swapfile was found; other swap devices were left untouched\n',
    };
    const missing = await onReq('DELETE', '/api/system/swap');
    expect(missing.statusCode, missing.body).toBe(409);
    expect(missing.json()).toMatchObject({ code: 'SWAP_NOT_FOUND' });
    expect(missing.json().error).toContain('other swap devices were left untouched');

    // Failed attempts never write a misleading "swap added/removed" audit entry.
    expect(on.app.ctx.audit.list({ limit: 500 }).total).toBe(beforeCount);
  });

  it('validates sizes and restricts swap management to Owner/Admin accounts', async () => {
    execCalls = [];
    for (const payload of [
      {},
      { sizeMb: 0 },
      { sizeMb: 255 },
      { sizeMb: 65537 },
      { sizeMb: 1024.5 },
      { sizeMb: 'not-a-number' },
      { sizeMb: 2048, confirmReplace: 'yes' },
    ]) {
      const res = await onReq('POST', '/api/system/swap', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(execCalls).toEqual([]);

    // Regular users and custom roles with panel.settings are refused.
    for (const tk of [userToken, watcherToken]) {
      const add = await onReq('POST', '/api/system/swap', { sizeMb: 2048 }, tk);
      expect(add.statusCode, add.body).toBe(403);
      expect(add.json().code).toBe('OWNER_ADMIN_ONLY');
      const remove = await onReq('DELETE', '/api/system/swap', undefined, tk);
      expect(remove.statusCode, remove.body).toBe(403);
      expect(remove.json().code).toBe('OWNER_ADMIN_ONLY');
    }
    expect(execCalls).toEqual([]);
  });

  it('refuses swap operations when system operations are disabled', async () => {
    const beforeCount = off.app.ctx.audit.list({ limit: 500 }).total;
    const add = await offReq('POST', '/api/system/swap', { sizeMb: 2048 }, offAdminToken);
    expect(add.statusCode, add.body).toBe(409);
    expect(add.json().code).toBe('SYSTEM_OPS_DISABLED');
    const remove = await offReq('DELETE', '/api/system/swap', undefined, offAdminToken);
    expect(remove.statusCode, remove.body).toBe(409);
    expect(remove.json().code).toBe('SYSTEM_OPS_DISABLED');
    expect(off.app.ctx.audit.list({ limit: 500 }).total).toBe(beforeCount);
  });
});
