import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError, badRequest, conflict, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import type { AddonRow, ServerRow } from '../types.js';
import { newId, nowIso } from '../util.js';
import type { BackupActor } from './backups.js';

const API = 'https://api.modrinth.com/v2';
const UA = 'realmpanel/1.0.0 (self-hosted Minecraft server control panel)';
const CACHE_TTL = 5 * 60 * 1000;

export interface LoaderContext {
  projectType: 'plugin' | 'mod';
  /** Loaders that can run on this server type (OR). */
  loaders: string[];
  folder: 'plugins' | 'mods';
}

export function loaderContextFor(server: Pick<ServerRow, 'type' | 'addon_kind'>): LoaderContext | null {
  switch (server.type) {
    case 'paper':
      return { projectType: 'plugin', loaders: ['paper', 'spigot', 'bukkit'], folder: 'plugins' };
    case 'purpur':
      return { projectType: 'plugin', loaders: ['purpur', 'paper', 'spigot', 'bukkit'], folder: 'plugins' };
    case 'fabric':
      return { projectType: 'mod', loaders: ['fabric'], folder: 'mods' };
    case 'forge':
      return { projectType: 'mod', loaders: ['forge'], folder: 'mods' };
    case 'neoforge':
      return { projectType: 'mod', loaders: ['neoforge'], folder: 'mods' };
    default:
      return null;
  }
}

/** Platform loaders that only exist for plugins (server-side mods for Bukkit/Spigot/Paper-style servers). */
const PLUGIN_PLATFORM_LOADERS = ['paper', 'purpur', 'spigot', 'bukkit', 'folia', 'velocity', 'waterfall', 'bungeecord'];
/** Platform loaders that only exist for mods (Fabric/Forge/NeoForge/Quilt). */
const MOD_PLATFORM_LOADERS = ['fabric', 'forge', 'neoforge', 'quilt'];

/** The add-on kinds a project is published as. Modrinth's `project_type` is "mod" for everything nowadays. */
function projectTypesOf(project: { project_type?: string; all_project_types?: string[] }): string[] {
  if (Array.isArray(project.all_project_types) && project.all_project_types.length > 0) return project.all_project_types;
  return project.project_type ? [project.project_type] : [];
}

/**
 * Whether a project is published for the kind of add-on this server needs: a plugin for Paper/Purpur or a mod
 * for Fabric/Forge/NeoForge. Projects that ship both (for example LuckPerms or WorldEdit) count for both, and the
 * actual file is then chosen by loader + game version.
 */
export function projectSupportsType(project: Pick<ModrinthProject, 'project_type' | 'all_project_types' | 'loaders'>, ctx: LoaderContext): boolean {
  if (Array.isArray(project.all_project_types) && project.all_project_types.length > 0) {
    return project.all_project_types.includes(ctx.projectType);
  }
  const loaders = (project.loaders ?? []).map((l) => l.toLowerCase());
  const wanted = ctx.projectType === 'plugin' ? PLUGIN_PLATFORM_LOADERS : MOD_PLATFORM_LOADERS;
  return loaders.some((l) => wanted.includes(l));
}

export interface ModrinthSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  downloads: number;
  follows: number;
  categories: string[];
  versions: string[];
  project_type: string;
  /**
   * Every kind of add-on the project is published as ("plugin", "mod", "datapack", ...).
   * Modrinth reports `project_type: "mod"` for every project in search results and project
   * endpoints, so this list (present on search hits) is what tells plugins apart from mods.
   */
  all_project_types?: string[];
  date_modified?: string;
  author?: string;
}

export interface ModrinthProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  downloads: number;
  categories: string[];
  project_type: string;
  /** Present on newer Modrinth responses; when absent the project's `loaders` are used to tell plugins from mods. */
  all_project_types?: string[];
  loaders?: string[];
  game_versions?: string[];
}

export interface ModrinthDependency {
  version_id: string | null;
  project_id: string | null;
  dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded';
}

export interface ModrinthFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha512?: string; sha1?: string };
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  date_published: string;
  downloads: number;
  files: ModrinthFile[];
  dependencies: ModrinthDependency[];
}

export interface ResolvedAddon {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  versionId: string;
  versionNumber: string;
  versionDate: string;
  filename: string;
  url: string;
  sha512: string | null;
  size: number;
  role: 'main' | 'required';
}

export interface ResolveResult {
  main: ResolvedAddon;
  dependencies: ResolvedAddon[];
  missing: Array<{ projectId: string; title: string }>;
  alreadyInstalled: Array<{ projectId: string; title: string }>;
  folder: 'plugins' | 'mods';
  loaderContext: { projectType: string; loaders: string[] };
}

export interface SearchResult {
  hits: Array<ModrinthSearchHit & { compatible: boolean; installed: boolean }>;
  total: number;
  offset: number;
  limit: number;
  folder: 'plugins' | 'mods';
  projectType: 'plugin' | 'mod';
  loaders: string[];
  mcVersion: string;
}

export interface AddonView extends AddonRow {
  updateAvailable: boolean;
  latestVersionId: string | null;
  latestVersionNumber: string | null;
  latestVersionDate: string | null;
  filePresent: boolean;
  kind: 'plugin' | 'mod' | null;
}

function safeJarName(name: string): string {
  const base = path.basename(name);
  if (!/^[A-Za-z0-9._ +()[\]-]{1,120}$/.test(base) || base.startsWith('.') || !/\.(jar|zip)$/i.test(base)) {
    throw badRequest(`Unsafe or unsupported add-on file name: ${name}`);
  }
  return base;
}

/** Modrinth browser + installer. No API key is required. */
export class ModrinthService {
  private readonly cache = new Map<string, { expires: number; value: unknown }>();

  constructor(private readonly ctx: AppContext) {}

  private async cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value as T;
    const value = await fn();
    this.cache.set(key, { expires: Date.now() + CACHE_TTL, value });
    if (this.cache.size > 500) {
      const first = this.cache.keys().next().value;
      if (first !== undefined) this.cache.delete(first);
    }
    return value;
  }

  private async api<T>(pathname: string): Promise<T> {
    let res: Response;
    try {
      res = await this.ctx.fetchImpl(`${API}${pathname}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      throw new HttpError(502, `Could not reach Modrinth: ${(err as Error).message}`, 'MODRINTH_UNREACHABLE');
    }
    if (res.status === 404) throw notFound('Not found on Modrinth');
    if (res.status === 429) throw new HttpError(429, 'Modrinth rate limit reached. Please try again in a moment.', 'MODRINTH_RATE_LIMIT');
    if (!res.ok) throw new HttpError(502, `Modrinth returned HTTP ${res.status}`, 'MODRINTH_ERROR');
    return (await res.json()) as T;
  }

  getProject(id: string): Promise<ModrinthProject> {
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(id)) throw badRequest('Invalid Modrinth project id');
    return this.cached(`project:${id}`, () => this.api<ModrinthProject>(`/project/${encodeURIComponent(id)}`));
  }

  getVersion(id: string): Promise<ModrinthVersion> {
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw badRequest('Invalid Modrinth version id');
    return this.cached(`version:${id}`, () => this.api<ModrinthVersion>(`/version/${encodeURIComponent(id)}`));
  }

  private getVersions(projectId: string, ctx: LoaderContext, mcVersion: string): Promise<ModrinthVersion[]> {
    const key = `versions:${projectId}:${ctx.loaders.join(',')}:${mcVersion}`;
    return this.cached(key, () => {
      const loaders = encodeURIComponent(JSON.stringify(ctx.loaders));
      const gameVersions = encodeURIComponent(JSON.stringify([mcVersion]));
      return this.api<ModrinthVersion[]>(`/project/${encodeURIComponent(projectId)}/version?loaders=${loaders}&game_versions=${gameVersions}`);
    });
  }

  private primaryFile(v: ModrinthVersion): ModrinthFile | null {
    return v.files.find((f) => f.primary && /\.(jar|zip)$/i.test(f.filename)) ?? v.files.find((f) => /\.(jar|zip)$/i.test(f.filename)) ?? null;
  }

  private versionCompatible(v: ModrinthVersion, ctx: LoaderContext, mcVersion: string): boolean {
    return v.loaders.some((l) => ctx.loaders.includes(l)) && v.game_versions.includes(mcVersion) && this.primaryFile(v) !== null;
  }

  private async pickVersion(projectId: string, ctx: LoaderContext, mcVersion: string, versionId?: string | null): Promise<ModrinthVersion | null> {
    if (versionId) {
      const v = await this.getVersion(versionId);
      if (v.project_id !== projectId) throw badRequest('The selected version does not belong to this project');
      if (!this.versionCompatible(v, ctx, mcVersion)) throw badRequest('The selected version is not compatible with this server');
      return v;
    }
    const versions = await this.getVersions(projectId, ctx, mcVersion);
    return versions.find((v) => this.versionCompatible(v, ctx, mcVersion)) ?? null;
  }

  private toResolved(project: ModrinthProject, version: ModrinthVersion, role: 'main' | 'required'): ResolvedAddon {
    const file = this.primaryFile(version);
    if (!file) throw badRequest(`Version ${version.version_number} of ${project.title} has no downloadable jar`);
    return {
      projectId: project.id,
      slug: project.slug,
      title: project.title,
      description: project.description,
      iconUrl: project.icon_url,
      versionId: version.id,
      versionNumber: version.version_number,
      versionDate: version.date_published,
      filename: safeJarName(file.filename),
      url: file.url,
      sha512: file.hashes.sha512 ?? null,
      size: file.size,
      role,
    };
  }

  search(server: ServerRow, params: { query?: string; offset?: number; limit?: number; showIncompatible?: boolean }): Promise<SearchResult> {
    const ctx = loaderContextFor(server);
    if (!ctx) throw badRequest('This server type does not support Modrinth plugins or mods. Use Paper, Purpur, Fabric, Forge or NeoForge.', 'NO_ADDON_SUPPORT');
    const query = (params.query ?? '').toString().slice(0, 100).trim();
    const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 50);
    const offset = Math.min(Math.max(Number(params.offset) || 0, 0), 5000);
    const showIncompatible = Boolean(params.showIncompatible);
    const facets: string[][] = [[`project_type:${ctx.projectType}`]];
    if (!showIncompatible) {
      facets.push([`versions:${server.mc_version}`]);
      facets.push(ctx.loaders.map((l) => `categories:${l}`));
    }
    return this.searchInternal(server, ctx, { query, limit, offset, facets, showIncompatible });
  }

  private async searchInternal(
    server: ServerRow,
    ctx: LoaderContext,
    o: { query: string; limit: number; offset: number; facets: string[][]; showIncompatible: boolean },
  ): Promise<SearchResult> {
    const params = new URLSearchParams({
      query: o.query,
      facets: JSON.stringify(o.facets),
      limit: String(o.limit),
      offset: String(o.offset),
      index: o.query ? 'relevance' : 'downloads',
    });
    const data = await this.cached(`search:${params.toString()}`, () =>
      this.api<{ hits: ModrinthSearchHit[]; total_hits: number; offset: number; limit: number }>(`/search?${params.toString()}`),
    );
    const installedRows = this.ctx.db.prepare('SELECT project_id FROM addons WHERE server_id = ? AND project_id IS NOT NULL').all(server.id) as Array<{ project_id: string }>;
    const installed = new Set(installedRows.map((r) => r.project_id));
    const hits = (data.hits ?? []).map((hit) => {
      const compatible =
        projectTypesOf(hit).includes(ctx.projectType) &&
        ctx.loaders.some((l) => (hit.categories ?? []).includes(l)) &&
        (hit.versions ?? []).includes(server.mc_version);
      return { ...hit, compatible: o.showIncompatible ? compatible : true, installed: installed.has(hit.project_id) };
    });
    return {
      hits,
      total: data.total_hits ?? hits.length,
      offset: o.offset,
      limit: o.limit,
      folder: ctx.folder,
      projectType: ctx.projectType,
      loaders: ctx.loaders,
      mcVersion: server.mc_version,
    };
  }

  /** Resolves the main file and all required dependencies (recursively) for a project. */
  async resolveInstall(server: ServerRow, projectId: string, versionId?: string | null): Promise<ResolveResult> {
    const ctx = loaderContextFor(server);
    if (!ctx) throw badRequest('This server type does not support Modrinth plugins or mods.', 'NO_ADDON_SUPPORT');
    const project = await this.getProject(projectId);
    if (!projectSupportsType(project, ctx)) {
      const wanted = ctx.projectType === 'plugin' ? 'plugin' : 'mod';
      const platforms = (project.loaders ?? []).join(', ');
      throw badRequest(
        `${project.title} is not available as a ${wanted} for ${server.type} servers${platforms ? ` (it only supports: ${platforms})` : ''}.`,
        'WRONG_PROJECT_TYPE',
      );
    }
    const mainVersion = await this.pickVersion(project.id, ctx, server.mc_version, versionId);
    if (!mainVersion) {
      throw badRequest(`${project.title} has no compatible version for ${server.type} ${server.mc_version}.`, 'NO_COMPATIBLE_VERSION');
    }
    const main = this.toResolved(project, mainVersion, 'main');

    const installedRows = this.ctx.db
      .prepare('SELECT project_id, project_title FROM addons WHERE server_id = ? AND project_id IS NOT NULL')
      .all(server.id) as Array<{ project_id: string; project_title: string | null }>;
    const installed = new Map(installedRows.map((r) => [r.project_id, r.project_title ?? r.project_id]));

    const dependencies: ResolvedAddon[] = [];
    const missing: Array<{ projectId: string; title: string }> = [];
    const alreadyInstalled: Array<{ projectId: string; title: string }> = [];
    const seen = new Set<string>([project.id]);
    const queue: ModrinthDependency[] = mainVersion.dependencies.filter((d) => d.dependency_type === 'required');

    while (queue.length && dependencies.length < 40) {
      const dep = queue.shift()!;
      let version: ModrinthVersion | null = null;
      let depProjectId = dep.project_id;
      if (dep.version_id) {
        const pinned = await this.getVersion(dep.version_id).catch(() => null);
        if (pinned) {
          if (!depProjectId) depProjectId = pinned.project_id;
          if (depProjectId === pinned.project_id && this.versionCompatible(pinned, ctx, server.mc_version)) version = pinned;
        }
      }
      if (!depProjectId || seen.has(depProjectId)) continue;
      seen.add(depProjectId);
      if (installed.has(depProjectId)) {
        alreadyInstalled.push({ projectId: depProjectId, title: installed.get(depProjectId)! });
        continue;
      }
      let depProject: ModrinthProject;
      try {
        depProject = await this.getProject(depProjectId);
      } catch {
        missing.push({ projectId: depProjectId, title: depProjectId });
        continue;
      }
      const candidate = version ?? (await this.pickVersion(depProjectId, ctx, server.mc_version, null).catch(() => null));
      if (!candidate || !this.versionCompatible(candidate, ctx, server.mc_version)) {
        missing.push({ projectId: depProjectId, title: depProject.title });
        continue;
      }
      dependencies.push(this.toResolved(depProject, candidate, 'required'));
      for (const next of candidate.dependencies) {
        if (next.dependency_type === 'required') queue.push(next);
      }
    }

    return {
      main,
      dependencies,
      missing,
      alreadyInstalled,
      folder: ctx.folder,
      loaderContext: { projectType: ctx.projectType, loaders: ctx.loaders },
    };
  }

  addonsDir(server: ServerRow): string {
    const dir = server.addon_kind === 'mod' ? 'mods' : 'plugins';
    return path.join(this.ctx.servers.serverDir(server.id), dir);
  }

  private addonFilePath(server: ServerRow, row: AddonRow): string {
    return path.join(this.addonsDir(server), row.enabled ? row.filename : `${row.filename}.disabled`);
  }

  /** Keeps the DB in sync with jar files that were added, renamed, disabled or removed by hand. */
  syncFiles(server: ServerRow): AddonRow[] {
    if (!server.addon_kind) return [];
    const dir = this.addonsDir(server);
    const rows = () => this.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ? ORDER BY installed_at DESC, rowid DESC').all(server.id) as AddonRow[];
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => /\.(jar|zip)(\.disabled)?$/i.test(f));
    } catch {
      files = [];
    }
    for (const row of rows()) {
      const enabledName = row.filename;
      const disabledName = `${row.filename}.disabled`;
      const hasEnabled = files.includes(enabledName);
      const hasDisabled = files.includes(disabledName);
      if (!hasEnabled && !hasDisabled) {
        this.ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(row.id);
        continue;
      }
      const enabled = hasEnabled ? 1 : 0;
      if (enabled !== row.enabled) this.ctx.db.prepare('UPDATE addons SET enabled = ? WHERE id = ?').run(enabled, row.id);
    }
    const known = new Set<string>();
    for (const row of rows()) {
      known.add(row.filename);
      known.add(`${row.filename}.disabled`);
    }
    for (const file of files) {
      if (known.has(file)) continue;
      const disabled = file.endsWith('.disabled');
      const base = disabled ? file.slice(0, -'.disabled'.length) : file;
      if (!/\.(jar|zip)$/i.test(base)) continue;
      // Another row may already track this addon under the opposite enabled state.
      const existing = this.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND filename = ?').get(server.id, base) as { id: string } | undefined;
      if (existing) {
        this.ctx.db.prepare('UPDATE addons SET enabled = ? WHERE id = ?').run(disabled ? 0 : 1, existing.id);
        continue;
      }
      this.ctx.db
        .prepare(
          `INSERT INTO addons (id, server_id, filename, source, enabled, installed_at) VALUES (?, ?, ?, 'manual', ?, ?)`,
        )
        .run(newId(), server.id, base, disabled ? 0 : 1, nowIso(this.ctx.now()));
    }
    return rows();
  }

  getAddon(server: ServerRow, addonId: string): AddonRow {
    const row = this.ctx.db.prepare('SELECT * FROM addons WHERE id = ? AND server_id = ?').get(addonId, server.id) as AddonRow | undefined;
    if (!row) throw notFound('Add-on not found');
    return row;
  }

  /** Lists installed add-ons with update information from Modrinth. */
  async listAddons(server: ServerRow, opts: { checkUpdates?: boolean } = {}): Promise<{ kind: 'plugin' | 'mod' | null; folder: string | null; addons: AddonView[]; driveConnected?: boolean }> {
    const ctx = loaderContextFor(server);
    const rows = this.syncFiles(server);
    const canCheck = ctx !== null;
    const views: AddonView[] = [];
    for (const row of rows) {
      const view: AddonView = {
        ...row,
        updateAvailable: false,
        latestVersionId: null,
        latestVersionNumber: null,
        latestVersionDate: null,
        filePresent: fs.existsSync(this.addonFilePath(server, row)) || fs.existsSync(path.join(this.addonsDir(server), row.filename)),
        kind: server.addon_kind,
      };
      if (ctx && row.source === 'modrinth' && row.project_id && opts.checkUpdates !== false && canCheck) {
        try {
          const latest = await this.pickVersion(row.project_id, ctx, server.mc_version, null);
          if (latest && latest.id !== row.version_id) {
            const file = this.primaryFile(latest);
            if (file) {
              view.updateAvailable = true;
              view.latestVersionId = latest.id;
              view.latestVersionNumber = latest.version_number;
              view.latestVersionDate = latest.date_published;
            }
          }
        } catch {
          // Update check failures (offline, rate limited) must not break the list.
        }
      }
      views.push(view);
    }
    return { kind: server.addon_kind, folder: ctx?.folder ?? null, addons: views };
  }

  private async downloadToFile(url: string, dest: string, expectedSha512: string | null, onProgress?: (received: number) => void): Promise<{ size: number; sha512: string }> {
    let res: Response;
    try {
      res = await this.ctx.fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10 * 60 * 1000) });
    } catch (err) {
      throw new HttpError(502, `Download failed: ${(err as Error).message}`, 'MODRINTH_UNREACHABLE');
    }
    if (!res.ok || !res.body) throw new HttpError(502, `Download failed with HTTP ${res.status}`, 'MODRINTH_ERROR');
    const hash = crypto.createHash('sha512');
    let received = 0;
    const meter = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        hash.update(chunk);
        received += chunk.length;
        onProgress?.(received);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, fs.createWriteStream(dest));
    const sha512 = hash.digest('hex');
    if (expectedSha512 && sha512.toLowerCase() !== expectedSha512.toLowerCase()) {
      await fs.promises.rm(dest, { force: true });
      throw badRequest('Checksum verification failed for the downloaded add-on', 'CHECKSUM_MISMATCH');
    }
    return { size: received, sha512 };
  }

  /** Downloads and installs a resolved add-on list (main + required dependencies). */
  async installResolved(server: ServerRow, resolved: ResolveResult, actor?: BackupActor): Promise<AddonRow[]> {
    const ctx = loaderContextFor(server);
    if (!ctx) throw badRequest('This server type does not support plugins or mods.', 'NO_ADDON_SUPPORT');
    const dir = this.addonsDir(server);
    await fs.promises.mkdir(dir, { recursive: true });
    const installed: AddonRow[] = [];

    for (const item of [resolved.main, ...resolved.dependencies]) {
      const filename = safeJarName(item.filename);
      const finalPath = path.join(dir, filename);
      const partPath = path.join(dir, `.${filename}.${newId().slice(0, 8)}.part`);
      try {
        await this.downloadToFile(item.url, partPath, item.sha512);
        // Remove a previous version of the same project (possibly under a different filename).
        if (item.projectId) {
          const existing = this.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ? AND project_id = ?').all(server.id, item.projectId) as AddonRow[];
          for (const old of existing) {
            await fs.promises.rm(path.join(dir, old.filename), { force: true });
            await fs.promises.rm(path.join(dir, `${old.filename}.disabled`), { force: true });
            this.ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(old.id);
          }
        }
        // Replace a manual file with the same name if present.
        await fs.promises.rm(finalPath, { force: true });
        await fs.promises.rm(`${finalPath}.disabled`, { force: true });
        const clash = this.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND filename = ?').get(server.id, filename) as { id: string } | undefined;
        if (clash) this.ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(clash.id);
        await fs.promises.rename(partPath, finalPath);
        const id = newId();
        const now = nowIso(this.ctx.now());
        this.ctx.db
          .prepare(
            `INSERT INTO addons (id, server_id, project_id, project_title, project_icon, project_slug, version_id, version_number, filename, source, sha512, enabled, installed_at, version_date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'modrinth', ?, 1, ?, ?)`,
          )
          .run(id, server.id, item.projectId, item.title, item.iconUrl, item.slug, item.versionId, item.versionNumber, filename, item.sha512, now, item.versionDate);
        const row = this.getAddon(server, id);
        installed.push(row);
        this.ctx.audit.log({
          user: actor?.user ?? null,
          action: 'addon.install',
          server,
          details: `${item.title} ${item.versionNumber} (${item.role === 'main' ? 'main' : 'required dependency'}) -> ${ctx.folder}/${filename}`,
          ip: actor?.ip ?? null,
        });
        this.ctx.tools.recordPluginHistory(server, {
          addonId: id,
          filename,
          projectTitle: item.title,
          projectId: item.projectId,
          versionNumber: item.versionNumber,
          sha512: item.sha512,
          verified: 1,
          action: 'install',
          actor,
        });
      } catch (err) {
        await fs.promises.rm(partPath, { force: true });
        throw err;
      }
    }
    return installed;
  }

  enableName(row: AddonRow): string {
    return row.filename;
  }

  disabledName(row: AddonRow): string {
    return `${row.filename}.disabled`;
  }

  async toggleAddon(server: ServerRow, addonId: string, enabled?: boolean, actor?: BackupActor): Promise<AddonRow> {
    this.syncFiles(server);
    const row = this.getAddon(server, addonId);
    const dir = this.addonsDir(server);
    const target = enabled === undefined ? row.enabled !== 1 : enabled;
    // Already in the requested state: nothing to rename, report success.
    if ((row.enabled === 1) === target) return row;
    const from = path.join(dir, row.enabled ? this.enableName(row) : this.disabledName(row));
    const toName = target ? this.enableName(row) : this.disabledName(row);
    const to = path.join(dir, toName);
    if (!fs.existsSync(from)) throw badRequest('The add-on file is missing on disk');
    if (fs.existsSync(to)) throw conflict(`Cannot rename: ${toName} already exists`);
    await fs.promises.rename(from, to);
    this.ctx.db.prepare('UPDATE addons SET enabled = ? WHERE id = ?').run(target ? 1 : 0, row.id);
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'addon.toggle',
      server,
      details: `${target ? 'Enabled' : 'Disabled'} ${row.filename}`,
      ip: actor?.ip ?? null,
    });
    this.ctx.tools.recordPluginHistory(server, {
      addonId: row.id,
      filename: row.filename,
      projectTitle: row.project_title,
      projectId: row.project_id,
      versionNumber: row.version_number,
      sha512: row.sha512,
      verified: row.sha512 ? 1 : null,
      action: target ? 'enable' : 'disable',
      actor,
    });
    return this.getAddon(server, row.id);
  }

  async deleteAddon(server: ServerRow, addonId: string, actor?: BackupActor): Promise<void> {
    this.syncFiles(server);
    const row = this.getAddon(server, addonId);
    const dir = this.addonsDir(server);
    await fs.promises.rm(path.join(dir, `${row.filename}.disabled`), { force: true });
    await fs.promises.rm(path.join(dir, row.filename), { force: true });
    this.ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(row.id);
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'addon.delete',
      server,
      details: `Deleted ${row.project_title ?? row.filename} (${row.filename})`,
      ip: actor?.ip ?? null,
    });
    this.ctx.tools.recordPluginHistory(server, {
      addonId: row.id,
      filename: row.filename,
      projectTitle: row.project_title,
      projectId: row.project_id,
      versionNumber: row.version_number,
      sha512: row.sha512,
      verified: row.sha512 ? 1 : null,
      action: 'delete',
      actor,
    });
  }

  /** Updates a Modrinth-sourced add-on to the newest compatible version. */
  async updateAddon(server: ServerRow, addonId: string, actor?: BackupActor): Promise<AddonRow> {
    const ctx = loaderContextFor(server);
    if (!ctx) throw badRequest('This server type does not support plugins or mods.');
    this.syncFiles(server);
    const row = this.getAddon(server, addonId);
    if (row.source !== 'modrinth' || !row.project_id) throw badRequest('Only add-ons installed from Modrinth can be updated automatically');
    const project = await this.getProject(row.project_id);
    const latest = await this.pickVersion(row.project_id, ctx, server.mc_version, null);
    if (!latest) throw badRequest(`${project.title} has no compatible version for ${server.type} ${server.mc_version}.`);
    const item = this.toResolved(project, latest, 'main');
    const dir = this.addonsDir(server);
    await fs.promises.mkdir(dir, { recursive: true });
    const finalPath = path.join(dir, item.filename);
    const partPath = path.join(dir, `.${item.filename}.${newId().slice(0, 8)}.part`);
    try {
      await this.downloadToFile(item.url, partPath, item.sha512);
      // Remove the old file(s) and any other file using the new name.
      await fs.promises.rm(path.join(dir, row.filename), { force: true });
      await fs.promises.rm(path.join(dir, `${row.filename}.disabled`), { force: true });
      await fs.promises.rm(finalPath, { force: true });
      await fs.promises.rm(`${finalPath}.disabled`, { force: true });
      const clash = this.ctx.db.prepare('SELECT id FROM addons WHERE server_id = ? AND filename = ? AND id != ?').get(server.id, item.filename, row.id) as { id: string } | undefined;
      if (clash) this.ctx.db.prepare('DELETE FROM addons WHERE id = ?').run(clash.id);
      const keepDisabled = row.enabled === 0;
      await fs.promises.rename(partPath, keepDisabled ? `${finalPath}.disabled` : finalPath);
      this.ctx.db
        .prepare('UPDATE addons SET version_id = ?, version_number = ?, filename = ?, project_title = ?, project_icon = ?, sha512 = ?, version_date = ? WHERE id = ?')
        .run(item.versionId, item.versionNumber, item.filename, item.title, item.iconUrl, item.sha512, item.versionDate, row.id);
      this.ctx.audit.log({
        user: actor?.user ?? null,
        action: 'addon.update',
        server,
        details: `Updated ${item.title} ${row.version_number ?? '?'} -> ${item.versionNumber}`,
        ip: actor?.ip ?? null,
      });
      this.ctx.tools.recordPluginHistory(server, {
        addonId: row.id,
        filename: item.filename,
        projectTitle: item.title,
        projectId: row.project_id,
        versionNumber: item.versionNumber,
        sha512: item.sha512,
        verified: 1,
        action: 'update',
        actor,
      });
      return this.getAddon(server, row.id);
    } catch (err) {
      await fs.promises.rm(partPath, { force: true });
      throw err;
    }
  }
}
