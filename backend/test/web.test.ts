import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, setupAdmin, type TestApp } from './helpers.js';

const INDEX_HTML = '<!doctype html><html><head><title>RealmPanel</title><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>';

describe('web frontend serving and SPA fallback', () => {
  let t: TestApp;
  let webDir: string;
  let token: string;

  beforeAll(async () => {
    webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'realmpanel-web-'));
    fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(webDir, 'index.html'), INDEX_HTML);
    fs.writeFileSync(path.join(webDir, 'assets', 'app.js'), 'console.log("realmpanel");');
    fs.writeFileSync(path.join(webDir, 'assets', 'app.css'), 'body{color:#fff}');
    fs.writeFileSync(path.join(webDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(webDir, '.env'), 'TOP_SECRET=do-not-serve');
    t = await createTestApp({ webDistDir: webDir });
    token = (await setupAdmin(t.app)).token;
  });

  afterAll(async () => {
    await t.close();
    fs.rmSync(webDir, { recursive: true, force: true });
  });

  it('serves index.html at the root with security headers and a strict CSP', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/', headers: { accept: 'text/html' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toBe(INDEX_HTML);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-cache');
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    // Inline/eval scripts are not allowed in the panel UI.
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain("script-src 'unsafe-inline'");
    // The root also works without an explicit Accept header (browsers, curl).
    const bare = await t.app.inject({ method: 'GET', url: '/' });
    expect(bare.statusCode).toBe(200);
    expect(bare.body).toBe(INDEX_HTML);
  });

  it('serves built static assets directly', async () => {
    const js = await t.app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toMatch(/javascript/);
    expect(js.body).toBe('console.log("realmpanel");');
    const css = await t.app.inject({ method: 'GET', url: '/assets/app.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toMatch(/text\/css/);
    const ico = await t.app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(ico.statusCode).toBe(200);
    expect(ico.headers['content-type']).toMatch(/svg/);
    // Built assets can be cached aggressively; index.html is what must never go stale.
    expect(String(js.headers['cache-control'])).toContain('max-age');
  });

  it('falls back to index.html for every client-side route', async () => {
    for (const url of ['/login', '/setup', '/servers', '/servers/2f1c3e4d-0000-4000-8000-abcdefabcdef', '/servers/x/console', '/admin/users', '/admin/audit', '/admin/settings', '/some/deep/link?tab=backups']) {
      const res = await t.app.inject({ method: 'GET', url, headers: { accept: 'text/html,application/xhtml+xml' } });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type'], url).toContain('text/html');
      expect(res.body, url).toBe(INDEX_HTML);
      expect(res.headers['cache-control'], url).toBe('no-cache');
    }
  });

  it('returns a real 404 for missing assets instead of the HTML app shell', async () => {
    for (const url of ['/assets/missing.js', '/assets/does-not-exist.css', '/missing.png', '/robots.txt']) {
      const res = await t.app.inject({ method: 'GET', url, headers: { accept: '*/*' } });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain('<div id="root">');
    }
    // A browser asking for a missing file with text/html still gets a 404, not the SPA shell.
    const browserMissing = await t.app.inject({ method: 'GET', url: '/assets/missing.js', headers: { accept: 'text/html' } });
    expect(browserMissing.statusCode).toBe(404);
  });

  it('never serves dotfiles, source maps or files outside the web folder', async () => {
    const secret = path.join(path.dirname(webDir), `secret-${path.basename(webDir)}.txt`);
    fs.writeFileSync(secret, 'TOP SECRET');
    try {
      for (const url of ['/.env', '/%2eenv', '/..%2f' + encodeURIComponent(path.basename(secret)), '/%2e%2e/' + encodeURIComponent(path.basename(secret)), '/assets/..%2f..%2f' + encodeURIComponent(path.basename(secret)), '/..\\' + encodeURIComponent(path.basename(secret))]) {
        const res = await t.app.inject({ method: 'GET', url, headers: { accept: '*/*' } });
        expect(res.body, url).not.toContain('TOP SECRET');
        expect(res.body, url).not.toContain('TOP_SECRET=do-not-serve');
      }
    } finally {
      fs.rmSync(secret, { force: true });
    }
  });

  it('keeps API routing separate from the SPA fallback', async () => {
    const anon = await t.app.inject({ method: 'GET', url: '/api/unknown', headers: { accept: 'text/html' } });
    expect(anon.statusCode).toBe(401);
    expect(anon.headers['content-type']).toContain('application/json');
    const authed = await t.app.inject({ method: 'GET', url: '/api/unknown', headers: { authorization: `Bearer ${token}`, accept: 'text/html' } });
    expect(authed.statusCode).toBe(404);
    expect(authed.headers['content-type']).toContain('application/json');
    expect(authed.json()).toEqual({ error: 'API route not found', code: 'NOT_FOUND' });
    // Wrong method on an existing API route must not return the HTML shell either.
    const wrongMethod = await t.app.inject({ method: 'POST', url: '/api/setup/status', headers: { accept: 'text/html' } });
    expect(wrongMethod.statusCode).toBeGreaterThanOrEqual(400);
    expect(String(wrongMethod.headers['content-type'])).toContain('application/json');
    expect(wrongMethod.body).not.toContain('<div id="root">');
    // The API still works while serving the web app.
    const health = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, needsSetup: false, runtime: 'fake' });
  });

  it('supports HEAD requests for the app shell and assets', async () => {
    const head = await t.app.inject({ method: 'HEAD', url: '/', headers: { accept: 'text/html' } });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(String(head.headers['content-type'])).toContain('text/html');
    const asset = await t.app.inject({ method: 'HEAD', url: '/assets/app.js' });
    expect(asset.statusCode).toBe(200);
  });
});

describe('backend without a built web frontend', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('explains on / that the web UI has not been built yet, and returns JSON 404s elsewhere', async () => {
    const root = await t.app.inject({ method: 'GET', url: '/', headers: { accept: 'text/html' } });
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toContain('application/json');
    expect(root.json()).toMatchObject({ name: 'RealmPanel API', health: '/api/health' });
    expect(root.json().message).toMatch(/npm run build/);

    const other = await t.app.inject({ method: 'GET', url: '/servers', headers: { accept: 'text/html' } });
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('NOT_FOUND');
  });
});
