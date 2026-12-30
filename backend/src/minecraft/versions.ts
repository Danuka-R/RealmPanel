import { badRequest, HttpError } from '../errors.js';
import { compareVersions } from '../util.js';
import { isSupportedJava, javaMajorFor, usesModernForgeLaunch } from './java.js';
import type { LaunchMode, ServerRow, ServerType } from '../types.js';

export const USER_AGENT = 'RealmPanel/1.0 (self-hosted Minecraft server panel)';

export type DownloadableType = Exclude<ServerType, 'custom'>;
export const DOWNLOADABLE_TYPES: DownloadableType[] = ['paper', 'vanilla', 'purpur', 'fabric', 'forge', 'neoforge'];

export const TYPE_LABELS: Record<ServerType, string> = {
  paper: 'Paper',
  vanilla: 'Vanilla',
  purpur: 'Purpur',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  custom: 'Custom JAR',
};

export interface VersionEntry {
  id: string;
  stable: boolean;
  java: number;
  releaseTime?: string;
  /** Forge / NeoForge: available loader builds, newest first. */
  loaderVersions?: string[];
}

export interface VersionList {
  type: DownloadableType;
  latest: string | null;
  latestLoader: string | null;
  versions: VersionEntry[];
  snapshotsIncluded: boolean;
  fetchedAt: string;
  source: string;
}

export interface DownloadInfo {
  type: DownloadableType;
  mcVersion: string;
  loaderVersion: string | null;
  filename: string;
  url: string;
  sha256?: string;
  sha1?: string;
  md5?: string;
  /** True when the downloaded file is an installer that must be run with --installServer. */
  installer: boolean;
  launchMode: LaunchMode;
  /** args mode: classpath args file relative to the server dir. */
  argsFile?: string;
  /** jar mode: jar to launch, relative to the server dir. */
  jarFile: string;
  javaVersion: number;
}

export type FetchLike = typeof fetch;

export const SOURCES = {
  mojangManifest: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  paperProject: 'https://fill.papermc.io/v3/projects/paper',
  paperBuilds: (v: string) => `https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(v)}/builds`,
  purpurProject: 'https://api.purpurmc.org/v2/purpur',
  purpurVersion: (v: string) => `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(v)}`,
  fabricGame: 'https://meta.fabricmc.net/v2/versions/game',
  fabricLoader: 'https://meta.fabricmc.net/v2/versions/loader',
  fabricInstaller: 'https://meta.fabricmc.net/v2/versions/installer',
  fabricServerJar: (mc: string, loader: string, installer: string) =>
    `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}/${encodeURIComponent(loader)}/${encodeURIComponent(installer)}/server/jar`,
  forgeMetadata: 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml',
  forgeBase: 'https://maven.minecraftforge.net/net/minecraftforge/forge',
  neoforgeVersions: 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge',
  neoforgeBase: 'https://maven.neoforged.net/releases/net/neoforged/neoforge',
};

const listCache = new Map<string, { expires: number; value: VersionList }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function clearVersionCache(): void {
  listCache.clear();
}

export function isValidVersionString(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(v);
}

async function request(fetchImpl: FetchLike, url: string, accept = 'application/json'): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: accept },
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new HttpError(502, `Could not reach ${new URL(url).host}: ${(err as Error).message}`, 'UPSTREAM_UNREACHABLE');
  }
  return res;
}

async function getJson<T>(fetchImpl: FetchLike, url: string): Promise<T> {
  const res = await request(fetchImpl, url);
  if (!res.ok) {
    throw new HttpError(502, `Upstream service ${new URL(url).host} returned HTTP ${res.status}`, 'UPSTREAM_ERROR');
  }
  return (await res.json()) as T;
}

async function getText(fetchImpl: FetchLike, url: string, accept = 'text/plain'): Promise<string> {
  const res = await request(fetchImpl, url, accept);
  if (!res.ok) {
    throw new HttpError(502, `Upstream service ${new URL(url).host} returned HTTP ${res.status}`, 'UPSTREAM_ERROR');
  }
  return await res.text();
}

interface MojangManifest {
  latest: { release: string; snapshot: string };
  versions: Array<{ id: string; type: string; url: string; time: string; releaseTime: string }>;
}

interface MojangVersionJson {
  id: string;
  javaVersion?: { majorVersion?: number };
  downloads?: { server?: { url: string; sha1: string; size: number } };
}

function sortLoadersDesc(loaders: string[]): string[] {
  return [...loaders].sort((a, b) => compareVersions(b, a));
}

export function neoForgeMcVersion(loaderVersion: string): string | null {
  const m = /^(\d+)\.(\d+)\./.exec(loaderVersion);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major >= 26) return `${major}.${minor}`;
  if (major === 20 || major === 21) return minor === 0 ? `1.${major}` : `1.${major}.${minor}`;
  return null;
}

export function parseForgeMetadata(xml: string, snapshotsIncluded: boolean): VersionEntry[] {
  const groups = new Map<string, string[]>();
  const re = /<version>([^<]+)<\/version>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const full = m[1]!.trim();
    const dash = full.indexOf('-');
    if (dash <= 0) continue;
    const mc = full.slice(0, dash);
    const loader = full.slice(dash + 1);
    if (!loader) continue;
    const stable = !/-(rc|pre|snapshot|beta|alpha)/i.test(mc);
    if (!snapshotsIncluded && !stable) continue;
    const arr = groups.get(mc) ?? [];
    arr.push(loader);
    groups.set(mc, arr);
  }
  return [...groups.entries()]
    .sort((a, b) => compareVersions(b[0], a[0]))
    .map(([id, loaders]) => ({ id, stable: true, java: javaMajorFor(id), loaderVersions: sortLoadersDesc(loaders) }));
}

export function parseNeoForgeVersions(versions: string[], snapshotsIncluded: boolean): VersionEntry[] {
  const groups = new Map<string, string[]>();
  for (const loader of versions) {
    const stable = !/(beta|alpha)/i.test(loader);
    if (!snapshotsIncluded && !stable) continue;
    const mc = neoForgeMcVersion(loader);
    if (!mc) continue;
    const arr = groups.get(mc) ?? [];
    arr.push(loader);
    groups.set(mc, arr);
  }
  return [...groups.entries()]
    .sort((a, b) => compareVersions(b[0], a[0]))
    .map(([id, loaders]) => ({ id, stable: true, java: javaMajorFor(id), loaderVersions: sortLoadersDesc(loaders) }));
}

async function fetchVanillaVersions(fetchImpl: FetchLike, snapshots: boolean): Promise<{ versions: VersionEntry[]; latest: string; source: string }> {
  const manifest = await getJson<MojangManifest>(fetchImpl, SOURCES.mojangManifest);
  const versions: VersionEntry[] = [];
  for (const v of manifest.versions) {
    const stable = v.type === 'release';
    if (!stable && !snapshots) continue;
    versions.push({ id: v.id, stable, java: javaMajorFor(v.id), releaseTime: v.releaseTime });
  }
  return { versions, latest: manifest.latest.release, source: 'Mojang version manifest' };
}

async function fetchPaperVersions(fetchImpl: FetchLike, snapshots: boolean): Promise<{ versions: VersionEntry[]; latest: string; source: string }> {
  const data = await getJson<{ versions: Record<string, string[]> }>(fetchImpl, SOURCES.paperProject);
  const versions: VersionEntry[] = [];
  for (const ids of Object.values(data.versions)) {
    for (const id of ids) {
      const stable = !id.includes('-');
      if (!stable && !snapshots) continue;
      versions.push({ id, stable, java: javaMajorFor(id) });
    }
  }
  const firstStable = versions.find((v) => v.stable);
  return { versions, latest: firstStable?.id ?? versions[0]?.id ?? '', source: 'PaperMC Fill API v3' };
}

async function fetchPurpurVersions(fetchImpl: FetchLike): Promise<{ versions: VersionEntry[]; latest: string; source: string }> {
  const data = await getJson<{ metadata: { current: string }; versions: string[] }>(fetchImpl, SOURCES.purpurProject);
  const versions: VersionEntry[] = [...data.versions].reverse().map((id) => ({ id, stable: true, java: javaMajorFor(id) }));
  return { versions, latest: versions[0]?.id ?? data.metadata.current, source: 'PurpurMC API v2' };
}

async function fetchFabricLoaders(fetchImpl: FetchLike): Promise<{ loader: string; installers: string[] }> {
  const loaders = await getJson<Array<{ version: string; stable: boolean }>>(fetchImpl, SOURCES.fabricLoader);
  const installers = await getJson<Array<{ version: string; stable: boolean }>>(fetchImpl, SOURCES.fabricInstaller);
  const stableLoader = loaders.find((l) => l.stable) ?? loaders[0];
  if (!stableLoader) throw new HttpError(502, 'Fabric meta returned no loader versions', 'UPSTREAM_ERROR');
  const installerList = (installers.length ? installers : [{ version: '1.1.0', stable: true }])
    .filter((i) => i.stable)
    .map((i) => i.version);
  if (!installerList.length) installerList.push(installers[0]?.version ?? '1.1.0');
  return { loader: stableLoader.version, installers: installerList };
}

async function fetchFabricVersions(fetchImpl: FetchLike, snapshots: boolean): Promise<{ versions: VersionEntry[]; latest: string; latestLoader: string; source: string }> {
  const [game, loaderInfo] = await Promise.all([
    getJson<Array<{ version: string; stable: boolean }>>(fetchImpl, SOURCES.fabricGame),
    fetchFabricLoaders(fetchImpl),
  ]);
  const versions: VersionEntry[] = [];
  for (const g of game) {
    if (!g.stable && !snapshots) continue;
    versions.push({ id: g.version, stable: g.stable, java: javaMajorFor(g.version) });
  }
  const firstStable = versions.find((v) => v.stable) ?? versions[0];
  return {
    versions,
    latest: firstStable?.id ?? '',
    latestLoader: loaderInfo.loader,
    source: 'Fabric Meta API',
  };
}

async function fetchForgeVersions(fetchImpl: FetchLike, snapshots: boolean): Promise<{ versions: VersionEntry[]; latest: string; latestLoader: string; source: string }> {
  const xml = await getText(fetchImpl, SOURCES.forgeMetadata, 'application/xml');
  const versions = parseForgeMetadata(xml, snapshots);
  return {
    versions,
    latest: versions[0]?.id ?? '',
    latestLoader: versions[0]?.loaderVersions?.[0] ?? '',
    source: 'MinecraftForge Maven metadata',
  };
}

async function fetchNeoForgeVersions(fetchImpl: FetchLike, snapshots: boolean): Promise<{ versions: VersionEntry[]; latest: string; latestLoader: string; source: string }> {
  const data = await getJson<{ versions: string[] }>(fetchImpl, SOURCES.neoforgeVersions);
  const versions = parseNeoForgeVersions(data.versions, snapshots);
  return {
    versions,
    latest: versions[0]?.id ?? '',
    latestLoader: versions[0]?.loaderVersions?.[0] ?? '',
    source: 'NeoForged Maven API',
  };
}

/**
 * Fetches the full, live official version list for a server type. Results are cached for 5 minutes.
 * Set snapshots=true to include snapshots / pre-releases / beta builds.
 */
export async function listVersions(type: DownloadableType, snapshots: boolean, fetchImpl: FetchLike = fetch): Promise<VersionList> {
  if (!DOWNLOADABLE_TYPES.includes(type)) throw badRequest(`Unsupported server type: ${String(type)}`);
  if (type === 'purpur') snapshots = false;
  const key = `${type}:${snapshots ? 'all' : 'stable'}`;
  const cached = listCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;

  let partial: { versions: VersionEntry[]; latest: string; latestLoader?: string; source: string };
  switch (type) {
    case 'vanilla':
      partial = await fetchVanillaVersions(fetchImpl, snapshots);
      break;
    case 'paper':
      partial = await fetchPaperVersions(fetchImpl, snapshots);
      break;
    case 'purpur':
      partial = await fetchPurpurVersions(fetchImpl);
      break;
    case 'fabric':
      partial = await fetchFabricVersions(fetchImpl, snapshots);
      break;
    case 'forge':
      partial = await fetchForgeVersions(fetchImpl, snapshots);
      break;
    case 'neoforge':
      partial = await fetchNeoForgeVersions(fetchImpl, snapshots);
      break;
  }
  const list: VersionList = {
    type,
    latest: partial.latest || null,
    latestLoader: partial.latestLoader ?? null,
    versions: partial.versions,
    snapshotsIncluded: snapshots,
    fetchedAt: new Date().toISOString(),
    source: partial.source,
  };
  listCache.set(key, { expires: Date.now() + CACHE_TTL_MS, value: list });
  return list;
}

/** Resolves the official download for a server type + Minecraft version (+ loader build). */
export async function resolveDownload(
  type: DownloadableType,
  mcVersion: string,
  loaderVersion: string | null | undefined,
  fetchImpl: FetchLike = fetch,
): Promise<DownloadInfo> {
  if (!DOWNLOADABLE_TYPES.includes(type)) throw badRequest(`Unsupported server type: ${String(type)}`);
  if (!isValidVersionString(mcVersion)) throw badRequest('Invalid Minecraft version');
  if (loaderVersion !== null && loaderVersion !== undefined && !isValidVersionString(loaderVersion)) {
    throw badRequest('Invalid loader version');
  }
  const javaVersion = javaMajorFor(mcVersion);

  switch (type) {
    case 'vanilla': {
      const manifest = await getJson<MojangManifest>(fetchImpl, SOURCES.mojangManifest);
      const entry = manifest.versions.find((v) => v.id === mcVersion);
      if (!entry) throw badRequest(`Minecraft ${mcVersion} was not found in the official Mojang version manifest`);
      const json = await getJson<MojangVersionJson>(fetchImpl, entry.url);
      const server = json.downloads?.server;
      if (!server?.url) throw badRequest(`Minecraft ${mcVersion} has no downloadable server jar`);
      let java = javaVersion;
      const metaJava = json.javaVersion?.majorVersion;
      if (metaJava && isSupportedJava(metaJava)) java = metaJava;
      return {
        type,
        mcVersion,
        loaderVersion: null,
        filename: 'server.jar',
        url: server.url,
        sha1: server.sha1,
        installer: false,
        launchMode: 'jar',
        jarFile: 'server.jar',
        javaVersion: java,
      };
    }
    case 'paper': {
      let builds: Array<{ id: number; channel?: string; downloads?: Record<string, { name?: string; url?: string; checksums?: { sha256?: string } }> }>;
      try {
        builds = await getJson(fetchImpl, SOURCES.paperBuilds(mcVersion));
      } catch (err) {
        if (err instanceof HttpError && err.code === 'UPSTREAM_ERROR') {
          throw badRequest(`Paper does not offer a build for Minecraft ${mcVersion}`);
        }
        throw err;
      }
      const build = builds.find((b) => b.downloads?.['server:default']?.url);
      const dl = build?.downloads?.['server:default'];
      if (!build || !dl?.url) throw badRequest(`Paper does not offer a downloadable build for Minecraft ${mcVersion}`);
      return {
        type,
        mcVersion,
        loaderVersion: `build ${build.id}`,
        filename: dl.name || `paper-${mcVersion}-${build.id}.jar`,
        url: dl.url,
        sha256: dl.checksums?.sha256,
        installer: false,
        launchMode: 'jar',
        jarFile: 'server.jar',
        javaVersion,
      };
    }
    case 'purpur': {
      let info: { build: string };
      try {
        info = await getJson(fetchImpl, `${SOURCES.purpurVersion(mcVersion)}/latest`);
      } catch (err) {
        if (err instanceof HttpError && err.code === 'UPSTREAM_ERROR') {
          throw badRequest(`Purpur does not offer a build for Minecraft ${mcVersion}`);
        }
        throw err;
      }
      return {
        type,
        mcVersion,
        loaderVersion: `build ${info.build}`,
        filename: `purpur-${mcVersion}-${info.build}.jar`,
        url: `${SOURCES.purpurVersion(mcVersion)}/${encodeURIComponent(info.build)}/download`,
        md5: (info as { md5?: string }).md5,
        installer: false,
        launchMode: 'jar',
        jarFile: 'server.jar',
        javaVersion,
      };
    }
    case 'fabric': {
      const [game, loaderInfo] = await Promise.all([
        getJson<Array<{ version: string; stable: boolean }>>(fetchImpl, SOURCES.fabricGame),
        fetchFabricLoaders(fetchImpl),
      ]);
      if (!game.some((g) => g.version === mcVersion)) throw badRequest(`Fabric does not support Minecraft ${mcVersion}`);
      const loader = loaderVersion || loaderInfo.loader;
      if (loaderVersion) {
        const loaders = await getJson<Array<{ version: string }>>(fetchImpl, SOURCES.fabricLoader);
        if (!loaders.some((l) => l.version === loaderVersion)) throw badRequest(`Unknown Fabric loader version ${loaderVersion}`);
      }
      const installer = loaderInfo.installers[0]!;
      return {
        type,
        mcVersion,
        loaderVersion: loader,
        filename: `fabric-server-mc.${mcVersion}-loader.${loader}-launcher.${installer}.jar`,
        url: SOURCES.fabricServerJar(mcVersion, loader, installer),
        installer: false,
        launchMode: 'jar',
        jarFile: 'server.jar',
        javaVersion,
      };
    }
    case 'forge': {
      const list = await listVersions('forge', true, fetchImpl);
      const entry = list.versions.find((v) => v.id === mcVersion);
      if (!entry?.loaderVersions?.length) throw badRequest(`Forge does not support Minecraft ${mcVersion}`);
      const loader = loaderVersion || entry.loaderVersions[0]!;
      if (loaderVersion && !entry.loaderVersions.includes(loaderVersion)) {
        throw badRequest(`Forge ${loaderVersion} is not available for Minecraft ${mcVersion}`);
      }
      const mavenVersion = `${mcVersion}-${loader}`;
      const url = `${SOURCES.forgeBase}/${encodeURIComponent(mavenVersion)}/forge-${encodeURIComponent(mavenVersion)}-installer.jar`;
      let sha1: string | undefined;
      try {
        const text = await getText(fetchImpl, `${url}.sha1`);
        if (/^[a-f0-9]{40}$/i.test(text.trim())) sha1 = text.trim().toLowerCase();
      } catch {
        sha1 = undefined;
      }
      const modern = usesModernForgeLaunch(mcVersion);
      return {
        type,
        mcVersion,
        loaderVersion: loader,
        filename: `forge-${mavenVersion}-installer.jar`,
        url,
        sha1,
        installer: true,
        launchMode: modern ? 'args' : 'jar',
        argsFile: modern ? `libraries/net/minecraftforge/forge/${mavenVersion}/unix_args.txt` : undefined,
        jarFile: modern ? 'server.jar' : `forge-${mavenVersion}.jar`,
        javaVersion,
      };
    }
    case 'neoforge': {
      const list = await listVersions('neoforge', true, fetchImpl);
      const entry = list.versions.find((v) => v.id === mcVersion);
      if (!entry?.loaderVersions?.length) throw badRequest(`NeoForge does not support Minecraft ${mcVersion}`);
      const loader = loaderVersion || entry.loaderVersions[0]!;
      if (loaderVersion && !entry.loaderVersions.includes(loaderVersion)) {
        throw badRequest(`NeoForge ${loaderVersion} is not available for Minecraft ${mcVersion}`);
      }
      const url = `${SOURCES.neoforgeBase}/${encodeURIComponent(loader)}/neoforge-${encodeURIComponent(loader)}-installer.jar`;
      let sha1: string | undefined;
      try {
        const text = await getText(fetchImpl, `${url}.sha1`);
        if (/^[a-f0-9]{40}$/i.test(text.trim())) sha1 = text.trim().toLowerCase();
      } catch {
        sha1 = undefined;
      }
      return {
        type,
        mcVersion,
        loaderVersion: loader,
        filename: `neoforge-${loader}-installer.jar`,
        url,
        sha1,
        installer: true,
        launchMode: 'args',
        argsFile: `libraries/net/neoforged/neoforge/${loader}/unix_args.txt`,
        jarFile: 'server.jar',
        javaVersion,
      };
    }
  }
}

export function addonKindFor(type: ServerType): 'plugin' | 'mod' | null {
  if (type === 'paper' || type === 'purpur') return 'plugin';
  if (type === 'fabric' || type === 'forge' || type === 'neoforge') return 'mod';
  return null;
}

export function versionDisplay(server: Pick<ServerRow, 'type' | 'mc_version' | 'loader_version'>): string {
  const base = `${TYPE_LABELS[server.type]} ${server.mc_version}`;
  if (server.type === 'forge' || server.type === 'neoforge') return server.loader_version ? `${base} (${server.loader_version})` : base;
  if (server.type === 'fabric' && server.loader_version) return `${base} (Fabric Loader ${server.loader_version})`;
  if ((server.type === 'paper' || server.type === 'purpur') && server.loader_version) return `${base} (${server.loader_version})`;
  return base;
}
