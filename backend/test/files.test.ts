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

describe('file manager: CRUD, uploads, downloads and path traversal protection', () => {
  let t: TestApp;
  let token: string;
  let serverId: string;
  let serverDir: string;
  let outsideFile: string;

  beforeAll(async () => {
    t = await createTestApp();
    token = (await setupAdmin(t.app)).token;
    serverId = (await createServer(t.app, token, { name: 'File Server', type: 'paper', mcVersion: '1.21.11' })).id as string;
    serverDir = t.app.ctx.servers.serverDir(serverId);
    outsideFile = path.join(t.dir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'TOP SECRET OUTSIDE THE SERVER', 'utf8');
  });

  afterAll(async () => {
    await t.close();
  });

  const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    t.app.inject({ method, url, headers: authHeaders(token), payload: payload as never });

  it('lists the server folder without exposing the panel-internal folder', async () => {
    const res = await req('GET', `/api/servers/${serverId}/files?path=`);
    expect(res.statusCode).toBe(200);
    const names = (res.json().entries as Array<{ name: string }>).map((e) => e.name);
    expect(names).toContain('server.properties');
    expect(names).toContain('eula.txt');
    expect(names).not.toContain('.realmpanel');
    expect(res.json().path).toBe('');

    const sub = await req('GET', `/api/servers/${serverId}/files?path=${encodeURIComponent('.realmpanel')}`);
    expect(sub.statusCode).toBe(400);
    expect(sub.json().code).toBe('FORBIDDEN_PATH');
  });

  it('creates folders, writes, reads, renames, downloads and deletes files inside the server folder', async () => {
    const mkdir = await req('POST', `/api/servers/${serverId}/files/mkdir`, { path: '', name: 'config' });
    expect(mkdir.statusCode).toBe(201);
    expect(mkdir.json().path).toBe('config');

    const dup = await req('POST', `/api/servers/${serverId}/files/mkdir`, { path: '', name: 'config' });
    expect(dup.statusCode).toBe(400);

    const write = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'config/my file.yml', content: 'hello: world\n' });
    expect(write.statusCode).toBe(200);
    expect(write.json()).toMatchObject({ path: 'config/my file.yml', size: 13 });
    expect(fs.readFileSync(path.join(serverDir, 'config', 'my file.yml'), 'utf8')).toBe('hello: world\n');

    const read = await req('GET', `/api/servers/${serverId}/files/read?path=${encodeURIComponent('config/my file.yml')}`);
    expect(read.statusCode).toBe(200);
    expect(read.json().content).toBe('hello: world\n');

    const rename = await req('POST', `/api/servers/${serverId}/files/rename`, { path: 'config/my file.yml', newName: 'renamed.yml' });
    expect(rename.statusCode).toBe(200);
    expect(rename.json().path).toBe('config/renamed.yml');
    expect(fs.existsSync(path.join(serverDir, 'config', 'my file.yml'))).toBe(false);

    const download = await req('GET', `/api/servers/${serverId}/files/download?path=${encodeURIComponent('config/renamed.yml')}`);
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe('hello: world\n');
    expect(String(download.headers['content-disposition'])).toContain('attachment');

    const entries = (await req('GET', `/api/servers/${serverId}/files?path=config`)).json().entries as Array<{ name: string; isFile: boolean; size: number }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ name: 'renamed.yml', isFile: true, size: 13 });

    const del = await req('DELETE', `/api/servers/${serverId}/files?path=config`);
    expect(del.statusCode).toBe(200);
    expect(fs.existsSync(path.join(serverDir, 'config'))).toBe(false);

    const missing = await req('GET', `/api/servers/${serverId}/files/read?path=config/renamed.yml`);
    expect(missing.statusCode).toBe(404);
  });

  it('blocks every path traversal technique', async () => {
    fs.mkdirSync(path.join(serverDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'data', 'inside.txt'), 'inside', 'utf8');

    // Create an "outside" sibling layout that traversal would try to reach.
    fs.mkdirSync(path.join(t.dir, 'servers'), { recursive: true });
    fs.writeFileSync(path.join(t.dir, 'servers', 'outside-secret.txt'), 'TOP SECRET OUTSIDE THE SERVER', 'utf8');
    const relToOutside = path.relative(serverDir, outsideFile).split(path.sep).join('/'); // e.g. ../../outside-secret.txt

    const badPaths = [
      '..',
      '../',
      '..\\',
      '../outside-secret.txt',
      '..\\outside-secret.txt',
      relToOutside,
      encodeURIComponent(relToOutside),
      'data/../../outside-secret.txt',
      'data/./../../outside-secret.txt',
      '....//outside-secret.txt',
      '..%2foutside-secret.txt',
      outsideFile,
      outsideFile.replace(/\\/g, '/'),
      '/etc/passwd',
      'C:/Windows/win.ini',
      'C:\\Windows\\win.ini',
      '~/secret',
      '.realmpanel',
      '.realmpanel/state.json',
      '.realmpanel/../outside-secret.txt',
      'data/../.realmpanel/state.json',
      'bad\u0000name',
    ];

    for (const p of badPaths) {
      const read = await req('GET', `/api/servers/${serverId}/files/read?path=${encodeURIComponent(p)}`);
      expect(read.statusCode, `read ${p}`).toBe(400);

      const list = await req('GET', `/api/servers/${serverId}/files?path=${encodeURIComponent(p)}`);
      expect(list.statusCode, `list ${p}`).toBe(400);

      const write = await req('PUT', `/api/servers/${serverId}/files/write`, { path: p, content: 'pwned' });
      expect(write.statusCode, `write ${p}`).toBe(400);

      const download = await req('GET', `/api/servers/${serverId}/files/download?path=${encodeURIComponent(p)}`);
      expect(download.statusCode, `download ${p}`).toBe(400);

      const del = await req('DELETE', `/api/servers/${serverId}/files?path=${encodeURIComponent(p)}`);
      expect(del.statusCode, `delete ${p}`).toBe(400);
    }

    // The outside file is untouched and its content never leaked.
    expect(fs.readFileSync(outsideFile, 'utf8')).toBe('TOP SECRET OUTSIDE THE SERVER');

    // Folder creation / rename cannot escape either.
    const mkdir = await req('POST', `/api/servers/${serverId}/files/mkdir`, { path: '', name: '../escaped' });
    expect(mkdir.statusCode).toBe(400);
    expect(fs.existsSync(path.join(t.dir, 'escaped'))).toBe(false);
    const mkdir2 = await req('POST', `/api/servers/${serverId}/files/mkdir`, { path: '..', name: 'escaped' });
    expect(mkdir2.statusCode).toBe(400);

    const renameEscape = await req('POST', `/api/servers/${serverId}/files/rename`, { path: 'data/inside.txt', newName: '../escaped.txt' });
    expect(renameEscape.statusCode).toBe(400);
    expect(fs.existsSync(path.join(serverDir, 'data', 'inside.txt'))).toBe(true);

    const renameOutside = await req('POST', `/api/servers/${serverId}/files/rename`, { path: relToOutside, newName: 'stolen.txt' });
    expect(renameOutside.statusCode).toBe(400);
    expect(fs.existsSync(outsideFile)).toBe(true);

    const renameRoot = await req('POST', `/api/servers/${serverId}/files/rename`, { path: '', newName: 'renamed-root' });
    expect(renameRoot.statusCode).toBe(400);

    // Paths that are syntactically fine but do not exist are 404, not a leak.
    const notThere = await req('GET', `/api/servers/${serverId}/files/read?path=no-such-file.txt`);
    expect(notThere.statusCode).toBe(404);
  });

  it('refuses to delete, overwrite or write into the panel-internal folder', async () => {
    const statePath = path.join(serverDir, '.realmpanel', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{"internal":true}', 'utf8');

    for (const p of ['.realmpanel', '.realmpanel/state.json', '.realmpanel/upload.jar']) {
      expect((await req('DELETE', `/api/servers/${serverId}/files?path=${encodeURIComponent(p)}`)).statusCode).toBe(400);
      expect((await req('PUT', `/api/servers/${serverId}/files/write`, { path: p, content: '{}' })).statusCode).toBe(400);
      expect((await req('GET', `/api/servers/${serverId}/files/download?path=${encodeURIComponent(p)}`)).statusCode).toBe(400);
    }
    expect(fs.existsSync(statePath)).toBe(true);

    // Writing a new file needs an existing parent folder.
    const noParent = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'missing-dir/file.txt', content: 'x' });
    expect(noParent.statusCode).toBe(400);

    // Writing over a directory is refused.
    const overDir = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'data', content: 'x' });
    expect(overDir.statusCode).toBe(400);

    // Root cannot be deleted.
    const root = await req('DELETE', `/api/servers/${serverId}/files?path=`);
    expect(root.statusCode).toBe(400);
  });

  it('rejects symlinks that point outside the server folder', async () => {
    const linkPath = path.join(serverDir, 'escape-link.txt');
    let created = false;
    try {
      fs.symlinkSync(outsideFile, linkPath, 'file');
      created = true;
    } catch {
      created = false;
    }
    if (!created) {
      // Creating symlinks on Windows needs Developer Mode / elevation. The traversal logic is still covered above.
      return;
    }
    try {
      const read = await req('GET', `/api/servers/${serverId}/files/read?path=escape-link.txt`);
      expect(read.statusCode).toBe(400);
      expect(read.json().code).toBe('PATH_TRAVERSAL');
      const dl = await req('GET', `/api/servers/${serverId}/files/download?path=escape-link.txt`);
      expect(dl.statusCode).toBe(400);
      const write = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'escape-link.txt', content: 'overwrite outside' });
      expect(write.statusCode).toBe(400);
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('TOP SECRET OUTSIDE THE SERVER');

      // Symlinked directories pointing outside are blocked for child paths too.
      const outDir = path.join(t.dir, 'outside-dir');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'x.txt'), 'outside dir', 'utf8');
      const dirLink = path.join(serverDir, 'escape-dir');
      fs.symlinkSync(outDir, dirLink, 'dir');
      expect((await req('GET', `/api/servers/${serverId}/files?path=escape-dir`)).statusCode).toBe(400);
      expect((await req('GET', `/api/servers/${serverId}/files/read?path=escape-dir/x.txt`)).statusCode).toBe(400);
      expect((await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'escape-dir/new.txt', content: 'x' })).statusCode).toBe(400);
      expect(fs.existsSync(path.join(outDir, 'new.txt'))).toBe(false);
    } finally {
      fs.rmSync(linkPath, { force: true });
      fs.rmSync(path.join(serverDir, 'escape-dir'), { force: true });
    }
  });

  it('uploads files into the chosen folder and rejects unsafe upload names', async () => {
    const mkdir = await req('POST', `/api/servers/${serverId}/files/mkdir`, { path: '', name: 'uploads' });
    expect(mkdir.statusCode).toBe(201);

    const body = multipartBody({}, [
      { field: 'files', filename: 'hello world.txt', content: Buffer.from('uploaded content') },
      { field: 'files', filename: 'second.bin', content: Buffer.from([1, 2, 3, 4]) },
    ]);
    const up = await t.app.inject({
      method: 'POST',
      url: `/api/servers/${serverId}/files/upload?path=uploads`,
      headers: { ...authHeaders(token), ...body.headers },
      payload: body.payload,
    });
    expect(up.statusCode, up.body).toBe(201);
    const uploaded = up.json().uploaded as Array<{ name: string; path: string; size: number }>;
    expect(uploaded.map((u) => u.path).sort()).toEqual(['uploads/hello world.txt', 'uploads/second.bin']);
    expect(fs.readFileSync(path.join(serverDir, 'uploads', 'hello world.txt'), 'utf8')).toBe('uploaded content');
    expect(fs.readFileSync(path.join(serverDir, 'uploads', 'second.bin'))).toEqual(Buffer.from([1, 2, 3, 4]));

    // Path components in an uploaded file name are stripped by the multipart parser, so "dir/name.txt"
    // arrives as "name.txt" and lands in the uploads folder. Nothing may ever be written outside it.
    for (const [badName, expectedName] of [
      ['../evil.txt', 'evil.txt'],
      ['..\\evil.txt', 'evil.txt'],
      ['sub/evil.txt', 'evil.txt'],
      ['..', null],
      ['bad\u0000.txt', null],
      ['C:evil.txt', null],
    ] as Array<[string, string | null]>) {
      const bad = multipartBody({}, [{ field: 'files', filename: badName, content: Buffer.from('evil') }]);
      const res = await t.app.inject({
        method: 'POST',
        url: `/api/servers/${serverId}/files/upload?path=uploads`,
        headers: { ...authHeaders(token), ...bad.headers },
        payload: bad.payload,
      });
      if (res.statusCode === 201) {
        expect(expectedName, badName).toBeTruthy();
        const names = (res.json().uploaded as Array<{ name: string; path: string }>).map((u) => u.name);
        expect(names, badName).toEqual([expectedName]);
        expect(fs.existsSync(path.join(serverDir, 'uploads', expectedName!)), badName).toBe(true);
        fs.rmSync(path.join(serverDir, 'uploads', expectedName!), { force: true });
      } else {
        expect(res.statusCode, badName).toBe(400);
        expect(expectedName, badName).toBeNull();
      }
    }
    expect(fs.existsSync(path.join(serverDir, 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, 'uploads', '..', 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(serverDir, 'sub'))).toBe(false);
    const afterBad = (await req('GET', `/api/servers/${serverId}/files?path=uploads`)).json().entries as Array<{ name: string }>;
    expect(afterBad.map((e) => e.name).sort()).toEqual(['hello world.txt', 'second.bin']);

    // Uploading into a traversal destination is refused before anything is written.
    const dest = multipartBody({}, [{ field: 'files', filename: 'x.txt', content: Buffer.from('x') }]);
    const badDest = await t.app.inject({
      method: 'POST',
      url: `/api/servers/${serverId}/files/upload?path=${encodeURIComponent('../')}`,
      headers: { ...authHeaders(token), ...dest.headers },
      payload: dest.payload,
    });
    expect(badDest.statusCode).toBe(400);

    // No files -> 400.
    const empty = multipartBody({ note: 'x' }, []);
    const none = await t.app.inject({
      method: 'POST',
      url: `/api/servers/${serverId}/files/upload?path=uploads`,
      headers: { ...authHeaders(token), ...empty.headers },
      payload: empty.payload,
    });
    expect(none.statusCode).toBe(400);

    // Temporary upload folder is cleaned up.
    expect(fs.existsSync(path.join(serverDir, '.realmpanel', 'tmp'))).toBe(false);
  });

  it('refuses to edit binary files as text and validates content', async () => {
    fs.writeFileSync(path.join(serverDir, 'data', 'blob.bin'), Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x02]));
    const read = await req('GET', `/api/servers/${serverId}/files/read?path=data/blob.bin`);
    expect(read.statusCode).toBe(400);
    expect(read.json().code).toBe('BINARY_FILE');

    const notText = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'data/x.txt', content: 123 });
    expect(notText.statusCode).toBe(400);

    const huge = await req('PUT', `/api/servers/${serverId}/files/write`, { path: 'data/x.txt', content: 'a'.repeat(5 * 1024 * 1024 + 10) });
    expect([400, 413]).toContain(huge.statusCode);
  });

  it('records file operations in the audit log', async () => {
    const { entries } = t.app.ctx.audit.list({ limit: 200 });
    const actions = new Set(entries.filter((e) => e.server_id === serverId).map((e) => e.action));
    for (const a of ['file.mkdir', 'file.write', 'file.rename', 'file.delete', 'file.upload']) {
      expect(actions.has(a), a).toBe(true);
    }
  });
});
