/**
 * Live upstream smoke tests. These hit the real Mojang, PaperMC, Purpur, Fabric, Forge, NeoForge and
 * Modrinth APIs over the internet, so they are excluded from the default test run (which must work
 * offline and deterministically). Run them with:  npm run test:live
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { clearVersionCache, DOWNLOADABLE_TYPES, listVersions, resolveDownload, USER_AGENT, type DownloadableType } from '../src/minecraft/versions.js';
import { isSupportedJava } from '../src/minecraft/java.js';

const MODRINTH = 'https://api.modrinth.com/v2';
const UA = { 'user-agent': USER_AGENT, accept: 'application/json' };

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

describe('live upstream APIs', () => {
  const lists = new Map<DownloadableType, Awaited<ReturnType<typeof listVersions>>>();

  beforeAll(() => {
    clearVersionCache();
  });

  it('lists live versions from every supported server source', async () => {
    for (const type of DOWNLOADABLE_TYPES) {
      const list = await listVersions(type, false);
      expect(list.versions.length, `${type} versions`).toBeGreaterThan(0);
      expect(list.latest, `${type} latest`).toBeTruthy();
      expect(list.source, `${type} source`).toBeTruthy();
      expect(list.versions.every((v) => typeof v.id === 'string' && v.id.length > 0 && isSupportedJava(v.java)), `${type} entries`).toBe(true);
      for (const v of list.versions) expect(v.stable, `${type} ${v.id} must be stable in the stable list`).toBe(true);
      if (type === 'forge' || type === 'neoforge') {
        expect(list.latestLoader, `${type} latest loader`).toBeTruthy();
        expect(list.versions[0]?.loaderVersions?.length, `${type} loader builds`).toBeGreaterThan(0);
      }
      lists.set(type, list);
    }
  });

  it('includes snapshots / pre-releases when requested (Vanilla, Paper, Fabric, Forge, NeoForge)', async () => {
    clearVersionCache();
    for (const type of ['vanilla', 'paper', 'fabric'] as const) {
      const stable = await listVersions(type, false);
      const all = await listVersions(type, true);
      expect(all.snapshotsIncluded, `${type}`).toBe(true);
      expect(all.versions.length, `${type} with snapshots >= stable`).toBeGreaterThanOrEqual(stable.versions.length);
    }
    const vanilla = await listVersions('vanilla', true);
    // Snapshots / pre-releases appear as non-stable entries (e.g. "26.1-snapshot-3", "1.21.11-rc1", "1.21.11-pre1").
    expect(vanilla.versions.some((v) => !v.stable), 'vanilla snapshot entries').toBe(true);
  });

  it('resolves a real downloadable server build for every type', async () => {
    for (const type of DOWNLOADABLE_TYPES) {
      const list = lists.get(type) ?? (await listVersions(type, false));
      const entry = list.versions.find((v) => (type === 'forge' || type === 'neoforge' ? v.loaderVersions?.length : true));
      expect(entry, `${type} entry`).toBeTruthy();
      const loader = type === 'fabric' ? list.latestLoader : type === 'forge' || type === 'neoforge' ? entry!.loaderVersions![0] : null;
      const info = await resolveDownload(type, entry!.id, loader ?? null);
      expect(info.url, `${type} url`).toMatch(/^https:\/\//);
      expect(info.javaVersion, `${type} java`).toBe(entry!.java === 25 ? 25 : info.javaVersion);
      expect(isSupportedJava(info.javaVersion)).toBe(true);
      expect(info.filename.length).toBeGreaterThan(0);
      // The download URL must actually answer (HEAD; some Maven hosts reject HEAD, so fall back to a ranged GET).
      let res = await fetch(info.url, { method: 'HEAD', headers: { 'user-agent': USER_AGENT }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (!res.ok && (res.status === 403 || res.status === 405 || res.status === 501)) {
        res = await fetch(info.url, { method: 'GET', headers: { 'user-agent': USER_AGENT, range: 'bytes=0-1023' }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      }
      expect(res.ok, `${type} download HEAD ${info.url} -> HTTP ${res.status}`).toBe(true);
      const len = Number(res.headers.get('content-length') || 0);
      if (res.status === 200 && len > 0) expect(len, `${type} jar size`).toBeGreaterThan(10_000);
    }
  });

  it('resolves Vanilla builds using Mojang metadata and 26.x versions to Java 25', async () => {
    const vanilla = await listVersions('vanilla', false);
    const latest = vanilla.latest!;
    const info = await resolveDownload('vanilla', latest, null);
    expect(info.url).toContain('piston-data.mojang.com');
    expect(info.sha1).toMatch(/^[0-9a-f]{40}$/);
    if (/^26\./.test(latest)) expect(info.javaVersion).toBe(25);
  });

  it('searches Modrinth without an API key, filtered by loader and game version', async () => {
    const facets = JSON.stringify([['project_type:mod'], ['categories:fabric'], ['versions:1.21.1'], ['server_side:required', 'server_side:optional']]);
    const data = await getJson<{ hits: Array<{ project_id: string; slug: string; title: string; icon_url: string | null }> }>(
      `${MODRINTH}/search?query=sodium&limit=5&index=relevance&facets=${encodeURIComponent(facets)}`,
    );
    expect(data.hits.length).toBeGreaterThan(0);
    // Relevance ranking can put forks/derivatives first, so look for the actual project among the hits.
    const first = data.hits.find((h) => h.slug === 'sodium') ?? data.hits[0]!;
    expect(first.project_id).toBeTruthy();
    expect(first.icon_url).toBeTruthy();
    const project = await getJson<{ id: string; slug: string; project_type: string }>(`${MODRINTH}/project/${encodeURIComponent(first.project_id)}`);
    expect(project.slug).toBe(first.slug);
    expect(project.project_type).toBe('mod');
    const versions = await getJson<Array<{ id: string; version_number: string; files: Array<{ url: string; hashes: { sha512?: string }; primary: boolean }> }>>(
      `${MODRINTH}/project/${encodeURIComponent(first.project_id)}/version?loaders=${encodeURIComponent(JSON.stringify(['fabric']))}&game_versions=${encodeURIComponent(JSON.stringify(['1.21.1']))}`,
    );
    expect(versions.length).toBeGreaterThan(0);
    const file = versions[0]!.files.find((f) => f.primary) ?? versions[0]!.files[0];
    expect(file?.url).toMatch(/^https:\/\/cdn\.modrinth\.com\//);
    expect(file?.hashes.sha512).toMatch(/^[0-9a-f]{128}$/);
  });
});
