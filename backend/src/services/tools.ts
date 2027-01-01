import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { badRequest, conflict, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import { buildGeneratorSettings, levelTypeFor, applyPropertyUpdates, parseProperties, type WorldTypeOption } from '../minecraft/properties.js';
import type { AddonRow, ServerRow, WorldTemplateRow } from '../types.js';
import { newId, nowIso, rmrf, timestampForFile } from '../util.js';
import type { BackupActor } from './backups.js';
import { INTERNAL_DIR } from './files.js';
import { createZipArchive, extractZipSafely } from './zip.js';

export interface BuiltinWorldTemplate {
  id: string;
  name: string;
  description: string;
  worldType: WorldTypeOption;
  flatLayers: string | null;
  seed: string | null;
  builtin: true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export interface WorldConfigInput {
  templateId?: string | null;
  worldType?: string | null;
  flatLayers?: string | null;
  seed?: string | null;
}

export const BUILTIN_WORLD_TEMPLATES: BuiltinWorldTemplate[] = [
  { id: 'normal', name: 'Normal world', description: 'Standard survival overworld with every biome, the Nether and The End.', worldType: 'normal', flatLayers: null, seed: null, builtin: true },
  { id: 'superflat_plains', name: 'Superflat (classic)', description: 'The classic flat world: bedrock, two dirt layers and grass on top.', worldType: 'superflat', flatLayers: 'bedrock:1, dirt:2, grass_block:1', seed: null, builtin: true },
  { id: 'superflat_desert', name: 'Superflat desert', description: 'A flat sand world for desert builds and PvP arenas.', worldType: 'superflat', flatLayers: 'bedrock:1, sandstone:3, sand:4', seed: null, builtin: true },
  { id: 'superflat_snow', name: 'Superflat snowy', description: 'A flat snowy world for winter events and minigames.', worldType: 'superflat', flatLayers: 'bedrock:1, dirt:2, grass_block:1, snow_block:1', seed: null, builtin: true },
  { id: 'superflat_stone', name: 'Superflat stone arena', description: 'A tall stone platform for PvP arenas, skywars lobbies and testing.', worldType: 'superflat', flatLayers: 'bedrock:1, stone:10', seed: null, builtin: true },
  { id: 'superflat_water', name: 'Superflat ocean', description: 'A deep water layer on top of stone for ocean-style minigames.', worldType: 'superflat', flatLayers: 'bedrock:1, stone:4, water:8', seed: null, builtin: true },
];

const SEED_RE = /^[A-Za-z0-9_-]{1,32}$|^-?\d{1,19}$/;

export function validateSeed(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const seed = String(input).trim();
  if (!seed) return null;
  if (!SEED_RE.test(seed)) throw badRequest('Seed must be up to 32 letters, numbers, dashes or underscores (or a number)', 'INVALID_SEED');
  return seed;
}

/** One-click add-on bundles: each entry lists Modrinth projects to install together. */
export interface AddonBundle {
  id: 'geyser' | 'viaversion' | 'voicechat' | 'bluemap';
  name: string;
  description: string;
  projects: Array<{ projectId: string; title: string }>;
  ports: Array<{ port: number; protocol: 'tcp' | 'udp'; note: string }>;
  types: string[];
}

export const ADDON_BUNDLES: AddonBundle[] = [
  {
    id: 'geyser',
    name: 'Geyser + Floodgate (Bedrock players)',
    description: 'Lets Minecraft Bedrock (phone, console, Windows) players join your Java server. Opens UDP port 19132.',
    projects: [
      { projectId: 'geyser', title: 'Geyser' },
      { projectId: 'floodgate', title: 'Floodgate' },
    ],
    ports: [{ port: 19132, protocol: 'udp', note: 'Geyser Bedrock port' }],
    types: ['paper', 'purpur', 'spigot', 'fabric', 'neoforge', 'velocity'],
  },
  {
    id: 'viaversion',
    name: 'ViaVersion (play across versions)',
    description: 'Allows players on newer Minecraft versions to join your server version.',
    projects: [{ projectId: 'viaversion', title: 'ViaVersion' }],
    ports: [],
    types: ['paper', 'purpur', 'spigot', 'fabric', 'forge', 'neoforge', 'velocity'],
  },
  {
    id: 'voicechat',
    name: 'Simple Voice Chat (proximity voice)',
    description: 'Adds in-game proximity voice chat. Opens UDP port 24454.',
    projects: [{ projectId: 'simple-voice-chat', title: 'Simple Voice Chat' }],
    ports: [{ port: 24454, protocol: 'udp', note: 'Simple Voice Chat' }],
    types: ['paper', 'purpur', 'fabric', 'forge', 'neoforge', 'velocity'],
  },
  {
    id: 'bluemap',
    name: 'BlueMap (3D web map)',
    description: 'Creates a live 3D map of your world in a web browser. Opens TCP port 8100.',
    projects: [{ projectId: 'bluemap', title: 'BlueMap' }],
    ports: [{ port: 8100, protocol: 'tcp', note: 'BlueMap web map' }],
    types: ['paper', 'purpur', 'spigot', 'fabric', 'forge', 'neoforge', 'velocity'],
  },
];

export interface BundleAddonRow {
  enabled: number;
  project_id?: string | null;
  project_slug?: string | null;
  project_title?: string | null;
  filename?: string | null;
}

/** Extra filename/title aliases for bundle projects (Modrinth ids are hashes, not slugs). */
const BUNDLE_PROJECT_ALIASES: Record<string, string[]> = {
  geyser: ['geyser'],
  floodgate: ['floodgate'],
  viaversion: ['viaversion'],
  'simple-voice-chat': ['simplevoicechat', 'voicechat'],
  bluemap: ['bluemap'],
};

function normalizeAddonToken(value: string | null | undefined): string {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Matches an installed add-on row against a one-click bundle project. Real Modrinth installs store
 * the hashed project id in `project_id`, with the human slug in `project_slug`; older/manual rows
 * may only have a title or filename. All of those identify the same add-on for port derivation.
 */
export function addonMatchesBundleProject(row: BundleAddonRow, projectId: string): boolean {
  const wanted = new Set([projectId, ...(BUNDLE_PROJECT_ALIASES[projectId] ?? [])].map((v) => normalizeAddonToken(v)).filter(Boolean));
  const identifiers = [row.project_id, row.project_slug, row.project_title].map((v) => normalizeAddonToken(v)).filter(Boolean);
  if (identifiers.some((v) => wanted.has(v))) return true;
  const base = String(row.filename ?? '').replace(/\.(jar|zip)(\.disabled)?$/i, '');
  const filename = normalizeAddonToken(base);
  if (!filename) return false;
  return [...wanted].some((id) => id.length >= 4 && (filename === id || filename.startsWith(id) || filename.includes(id)));
}

export function bundlePortsFor(server: ServerRow, addonRows: BundleAddonRow[]): Array<{ hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' }> {
  const enabledRows = addonRows.filter((r) => r.enabled === 1);
  const ports: Array<{ hostPort: number; containerPort: number; protocol: 'tcp' | 'udp' }> = [];
  for (const bundle of ADDON_BUNDLES) {
    if (!bundle.ports.length) continue;
    const wanted = bundle.projects.some((p) => enabledRows.some((row) => addonMatchesBundleProject(row, p.projectId)));
    if (!wanted) continue;
    for (const p of bundle.ports) {
      if (!ports.some((x) => x.hostPort === p.port && x.protocol === p.protocol)) ports.push({ hostPort: p.port, containerPort: p.port, protocol: p.protocol });
    }
  }
  void server;
  return ports;
}

export class ToolsService {
  constructor(private readonly ctx: AppContext) {}

  // ---------------------------------------------------------------- world templates

  listTemplates(userId: string): Array<BuiltinWorldTemplate | (WorldTemplateRow & { builtin: false })> {
    const rows = this.ctx.db.prepare('SELECT * FROM world_templates WHERE user_id = ? ORDER BY updated_at DESC').all(userId) as WorldTemplateRow[];
    return [...BUILTIN_WORLD_TEMPLATES, ...rows.map((r) => ({ ...r, builtin: false as const }))];
  }

  private normalizeTemplateInput(input: { worldType?: string | null; flatLayers?: string | null; seed?: string | null }) {
    const worldType = (input.worldType ?? 'normal') as string;
    if (worldType !== 'normal' && worldType !== 'flat' && worldType !== 'superflat') throw badRequest('World type must be normal, flat or superflat');
    const normalized = this.ctx.servers.normalizeWorld(worldType, input.flatLayers);
    return { worldType: normalized.worldType, flatLayers: normalized.flatLayers, seed: validateSeed(input.seed) };
  }

  createTemplate(userId: string, input: { name: string; description?: string | null; worldType?: string | null; flatLayers?: string | null; seed?: string | null }) {
    const name = String(input.name ?? '').trim();
    if (name.length < 2 || name.length > 50) throw badRequest('Template name must be 2-50 characters');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) throw badRequest('Template name contains invalid characters');
    const dup = this.ctx.db.prepare('SELECT id FROM world_templates WHERE user_id = ? AND name = ? COLLATE NOCASE').get(userId, name);
    if (dup) throw conflict('You already have a world template with that name', 'TEMPLATE_NAME_TAKEN');
    const norm = this.normalizeTemplateInput(input);
    const id = newId();
    const now = nowIso(this.ctx.now());
    this.ctx.db
      .prepare('INSERT INTO world_templates (id, user_id, name, description, world_type, flat_layers, seed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, name, input.description?.trim().slice(0, 300) || null, norm.worldType, norm.flatLayers, norm.seed, now, now);
    return this.ctx.db.prepare('SELECT * FROM world_templates WHERE id = ?').get(id) as WorldTemplateRow;
  }

  updateTemplate(userId: string, id: string, input: { name?: string; description?: string | null; worldType?: string | null; flatLayers?: string | null; seed?: string | null }) {
    const row = this.ctx.db.prepare('SELECT * FROM world_templates WHERE id = ? AND user_id = ?').get(id, userId) as WorldTemplateRow | undefined;
    if (!row) throw notFound('World template not found');
    const name = input.name !== undefined ? String(input.name).trim() : row.name;
    if (name.length < 2 || name.length > 50) throw badRequest('Template name must be 2-50 characters');
    const dup = this.ctx.db.prepare('SELECT id FROM world_templates WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?').get(userId, name, id);
    if (dup) throw conflict('You already have a world template with that name', 'TEMPLATE_NAME_TAKEN');
    const norm = this.normalizeTemplateInput({
      worldType: input.worldType !== undefined ? input.worldType : row.world_type,
      flatLayers: input.flatLayers !== undefined ? input.flatLayers : row.flat_layers,
      seed: input.seed !== undefined ? input.seed : row.seed,
    });
    const description = input.description === undefined ? row.description : input.description?.trim().slice(0, 300) || null;
    this.ctx.db
      .prepare('UPDATE world_templates SET name = ?, description = ?, world_type = ?, flat_layers = ?, seed = ?, updated_at = ? WHERE id = ?')
      .run(name, description, norm.worldType, norm.flatLayers, norm.seed, nowIso(this.ctx.now()), id);
    return this.ctx.db.prepare('SELECT * FROM world_templates WHERE id = ?').get(id) as WorldTemplateRow;
  }

  deleteTemplate(userId: string, id: string): void {
    const res = this.ctx.db.prepare('DELETE FROM world_templates WHERE id = ? AND user_id = ?').run(id, userId);
    if (!res.changes) throw notFound('World template not found');
  }

  worldConfig(server: ServerRow) {
    return {
      worldType: server.world_type,
      flatLayers: server.flat_layers,
      seed: server.world_seed,
      template: server.world_template,
      levelName: this.levelName(server),
    };
  }

  private async assertStopped(server: ServerRow, action: string): Promise<void> {
    const status = await this.ctx.servers.getStatus(server, { sample: false });
    if (status.containerState === 'running' || status.containerState === 'starting' || status.containerState === 'restarting' || status.state === 'online') {
      throw conflict(`Stop the server before you ${action}.`, 'SERVER_RUNNING');
    }
  }

  /** Applies a template or custom world settings to the server and its server.properties. */
  async applyWorldConfig(server: ServerRow, input: WorldConfigInput, actor?: BackupActor): Promise<ReturnType<ToolsService['worldConfig']>> {
    let worldType: string | null = input.worldType ?? null;
    let flatLayers: string | null | undefined = input.flatLayers;
    let seed: string | null | undefined = input.seed;
    let templateKey: string | null = input.templateId ?? null;

    if (input.templateId) {
      const builtin = BUILTIN_WORLD_TEMPLATES.find((t) => t.id === input.templateId);
      if (builtin) {
        worldType = builtin.worldType;
        flatLayers = builtin.flatLayers;
        if (seed === undefined) seed = builtin.seed;
        templateKey = builtin.id;
      } else {
        const custom = this.ctx.db.prepare('SELECT * FROM world_templates WHERE id = ? AND user_id = ?').get(input.templateId, server.user_id) as WorldTemplateRow | undefined;
        if (!custom) throw notFound('World template not found');
        worldType = custom.world_type;
        flatLayers = custom.flat_layers;
        if (seed === undefined) seed = custom.seed;
        templateKey = custom.id;
      }
    }
    const normalized = this.ctx.servers.normalizeWorld(worldType ?? server.world_type, flatLayers === undefined ? server.flat_layers : flatLayers);
    const nextSeed = seed === undefined ? server.world_seed : validateSeed(seed);
    const now = nowIso(this.ctx.now());
    this.ctx.db
      .prepare('UPDATE servers SET world_type = ?, flat_layers = ?, world_seed = ?, world_template = ?, updated_at = ? WHERE id = ?')
      .run(normalized.worldType, normalized.flatLayers, nextSeed, templateKey, now, server.id);

    // Rewrite the relevant server.properties keys so the change applies the next time the world is generated.
    const propsPath = path.join(this.ctx.servers.serverDir(server.id), 'server.properties');
    const fresh = this.ctx.servers.getServerRow(server.id) ?? server;
    const current = fs.existsSync(propsPath) ? await fs.promises.readFile(propsPath, 'utf8') : (await this.ctx.servers.readProperties(fresh)).raw;
    const updates: Record<string, string | null> = {
      'level-type': levelTypeFor(normalized.worldType as WorldTypeOption, fresh.mc_version),
      'generator-settings': normalized.worldType === 'superflat' ? buildGeneratorSettings(normalized.flatLayers, fresh.mc_version) : null,
      'level-seed': nextSeed,
    };
    await fs.promises.writeFile(propsPath, applyPropertyUpdates(current, updates), 'utf8');
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'server.world_config',
      server: fresh,
      details: `World settings: type=${normalized.worldType}${normalized.flatLayers ? ` layers=${normalized.flatLayers}` : ''}${nextSeed ? ` seed=${nextSeed}` : ''}`,
      ip: actor?.ip ?? null,
    });
    return this.worldConfig(this.ctx.servers.getServerRow(server.id) ?? fresh);
  }

  levelName(server: ServerRow): string {
    try {
      const raw = fs.readFileSync(path.join(this.ctx.servers.serverDir(server.id), 'server.properties'), 'utf8');
      const value = parseProperties(raw).map['level-name'];
      if (value && /^[A-Za-z0-9_.-]{1,64}$/.test(value) && value !== '.' && value !== '..') return value;
    } catch {
      /* default */
    }
    return 'world';
  }

  worldFolders(server: ServerRow): string[] {
    const level = this.levelName(server);
    const dir = this.ctx.servers.serverDir(server.id);
    return [...new Set([level, `${level}_nether`, `${level}_the_end`])].filter((name) => fs.existsSync(path.join(dir, name)));
  }

  /** Deletes the world folders (after a safety backup) so Minecraft generates a fresh world on next start. */
  async regenerateWorld(server: ServerRow, actor?: BackupActor, config?: WorldConfigInput): Promise<{ ok: true; backupId: string | null; deleted: string[]; config: ReturnType<ToolsService['worldConfig']> }> {
    await this.assertStopped(server, 'regenerate the world');
    let backupId: string | null = null;
    try {
      const backup = await this.ctx.backups.create(server, 'pre_change', { actor, note: 'Automatic backup before regenerating the world', skipDrive: true });
      backupId = backup.id;
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Pre-regeneration backup failed');
    }
    const deleted = this.worldFolders(server);
    const dir = this.ctx.servers.serverDir(server.id);
    for (const folder of deleted) await fs.promises.rm(path.join(dir, folder), { recursive: true, force: true });
    const nextConfig = config ? await this.applyWorldConfig(this.ctx.servers.getServerRow(server.id) ?? server, config, actor) : this.worldConfig(server);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.world_regenerate', server, details: `Regenerated the world (deleted ${deleted.join(', ') || 'nothing'}; backup ${backupId ?? 'none'})`, ip: actor?.ip ?? null });
    this.ctx.players.recordHistory(server.id, 'world', 'regenerate', `World regenerated by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    return { ok: true, backupId, deleted, config: nextConfig };
  }

  // ---------------------------------------------------------------- world export / import

  exportsDir(serverId: string): string {
    return path.join(this.ctx.config.dataDir, 'exports', serverId);
  }

  async exportWorld(server: ServerRow, actor?: BackupActor): Promise<{ file: string; size: number; createdAt: string; downloadUrl: string }> {
    const targets = this.worldFolders(server);
    if (!targets.length) throw badRequest('No world folder exists yet. Start the server once so the world is generated, then export it.');
    const dir = this.exportsDir(server.id);
    await fs.promises.mkdir(dir, { recursive: true });
    const file = `world-export-${timestampForFile(this.ctx.now())}.zip`;
    const outPath = path.join(dir, file);
    await createZipArchive(this.ctx.servers.serverDir(server.id), targets, outPath);
    const size = (await fs.promises.stat(outPath)).size;
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.world_export', server, details: `Exported world to ${file} (${size} bytes)`, ip: actor?.ip ?? null });
    return { file, size, createdAt: nowIso(this.ctx.now()), downloadUrl: `/api/servers/${server.id}/world/exports/${encodeURIComponent(file)}` };
  }

  listExports(server: ServerRow): Array<{ file: string; size: number; createdAt: string; downloadUrl: string }> {
    const dir = this.exportsDir(server.id);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => /^world-export-[0-9-]+\.zip$/.test(n));
    } catch {
      names = [];
    }
    return names
      .map((file) => {
        const st = fs.statSync(path.join(dir, file));
        return { file, size: st.size, createdAt: st.mtime.toISOString(), downloadUrl: `/api/servers/${server.id}/world/exports/${encodeURIComponent(file)}` };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  exportPath(server: ServerRow, file: string): string {
    if (!/^world-export-[0-9-]+\.zip$/.test(file)) throw badRequest('Invalid export file name');
    const abs = path.join(this.exportsDir(server.id), file);
    if (!fs.existsSync(abs)) throw notFound('World export not found');
    return abs;
  }

  /** Imports a world zip (world/, world_nether/, world_the_end/ folders or a single world folder with level.dat). */
  async importWorld(server: ServerRow, zipPath: string, actor?: BackupActor, opts: { skipBackup?: boolean } = {}): Promise<{ ok: true; folders: string[]; backupId: string | null }> {
    await this.assertStopped(server, 'import a world');
    const serverDir = this.ctx.servers.serverDir(server.id);
    const tmpDir = path.join(serverDir, INTERNAL_DIR, `world-import-${newId()}`);
    await fs.promises.mkdir(tmpDir, { recursive: true });
    const folders: string[] = [];
    try {
      await extractZipSafely(zipPath, tmpDir);
      const level = this.levelName(server);
      const top = (await fs.promises.readdir(tmpDir, { withFileTypes: true })).filter((e) => e.name !== '__MACOSX');
      // Case 1: zip contains world folders at the top level (e.g. world/level.dat, world_nether/...).
      const hasWorldFolder = top.some((e) => e.isDirectory() && (e.name === 'world' || e.name === level) && fs.existsSync(path.join(tmpDir, e.name, 'level.dat')));
      if (hasWorldFolder) {
        const mapping: Array<{ src: string; target: string }> = [];
        for (const e of top) {
          if (!e.isDirectory()) continue;
          const src = path.join(tmpDir, e.name);
          if (e.name === 'world' || e.name === level) mapping.push({ src, target: level });
          else if (e.name === 'world_nether' || e.name === `${level}_nether`) mapping.push({ src, target: `${level}_nether` });
          else if (e.name === 'world_the_end' || e.name === `${level}_the_end`) mapping.push({ src, target: `${level}_the_end` });
        }
        // Remove old world folders, then move the new ones in.
        for (const folder of this.worldFolders(server)) await fs.promises.rm(path.join(serverDir, folder), { recursive: true, force: true });
        for (const m of mapping) {
          const dest = path.join(serverDir, m.target);
          await fs.promises.rm(dest, { recursive: true, force: true });
          await fs.promises.rename(m.src, dest);
          folders.push(m.target);
        }
      } else if (fs.existsSync(path.join(tmpDir, 'level.dat'))) {
        // Case 2: the zip is the contents of a single world folder.
        const dest = path.join(serverDir, level);
        for (const folder of this.worldFolders(server)) await fs.promises.rm(path.join(serverDir, folder), { recursive: true, force: true });
        await fs.promises.mkdir(dest, { recursive: true });
        for (const e of top) {
          if (e.name === INTERNAL_DIR) continue;
          await fs.promises.rename(path.join(tmpDir, e.name), path.join(dest, e.name));
        }
        folders.push(level);
      } else {
        throw badRequest('That zip does not look like a Minecraft world. It must contain a world folder with level.dat (or level.dat at the top level).', 'INVALID_WORLD_ZIP');
      }
      if (!folders.length) throw badRequest('No world folders were found in the zip', 'INVALID_WORLD_ZIP');
    } finally {
      rmrf(tmpDir);
    }
    let backupId: string | null = null;
    if (!opts.skipBackup) {
      try {
        const backup = await this.ctx.backups.create(this.ctx.servers.getServerRow(server.id) ?? server, 'pre_change', { actor, note: 'Automatic backup before importing a world', skipDrive: true }).catch(() => null);
        backupId = backup?.id ?? null;
      } catch {
        backupId = null;
      }
    }
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.world_import', server, details: `Imported world folders: ${folders.join(', ')}`, ip: actor?.ip ?? null });
    this.ctx.players.recordHistory(server.id, 'world', 'import', `World imported by ${actor?.user?.username ?? 'panel'} (${folders.join(', ')})`, actor?.ip ?? null);
    return { ok: true, folders, backupId };
  }

  // ---------------------------------------------------------------- datapacks

  datapacksDir(server: ServerRow): string {
    return path.join(this.ctx.servers.serverDir(server.id), this.levelName(server), 'datapacks');
  }

  listDatapacks(server: ServerRow) {
    const dir = this.datapacksDir(server);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      names = [];
    }
    const packs = names
      .filter((n) => !n.startsWith('.'))
      .map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) return { name, enabled: true, size: 0, modifiedAt: st.mtime.toISOString(), isDir: true };
        if (name.endsWith('.disabled')) return { name: name.slice(0, -'.disabled'.length), enabled: false, size: st.size, modifiedAt: st.mtime.toISOString(), isDir: false };
        return { name, enabled: true, size: st.size, modifiedAt: st.mtime.toISOString(), isDir: false };
      })
      .filter((p) => p.isDir || /\.zip$/i.test(p.name));
    return { folder: `${this.levelName(server)}/datapacks`, packs };
  }

  private datapackName(input: string): string {
    const base = String(input ?? '').trim();
    if (!/^[A-Za-z0-9._ -]{1,120}\.zip$/i.test(base) || base.startsWith('.')) throw badRequest('Datapack name must be a simple .zip file name');
    return base;
  }

  /** Saves an uploaded datapack zip. The caller is responsible for validating the zip archive. */
  async addDatapack(server: ServerRow, filenameInput: string, tmpPath: string, actor?: BackupActor) {
    const name = this.datapackName(filenameInput);
    const dir = this.datapacksDir(server);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.rm(path.join(dir, `${name}.disabled`), { force: true });
    await fs.promises.rename(tmpPath, path.join(dir, name));
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.datapack_add', server, details: `Uploaded datapack ${name}`, ip: actor?.ip ?? null });
    return { name, enabled: true };
  }

  async toggleDatapack(server: ServerRow, nameInput: string, enabled?: boolean, actor?: BackupActor) {
    const name = this.datapackName(nameInput);
    const dir = this.datapacksDir(server);
    const enabledPath = path.join(dir, name);
    const disabledPath = path.join(dir, `${name}.disabled`);
    const isEnabled = fs.existsSync(enabledPath);
    const target = enabled === undefined ? !isEnabled : enabled;
    if (target === isEnabled) return { name, enabled: target };
    const from = target ? disabledPath : enabledPath;
    const to = target ? enabledPath : disabledPath;
    if (!fs.existsSync(from)) throw notFound(`Datapack "${name}" was not found`);
    await fs.promises.rename(from, to);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.datapack_toggle', server, details: `${target ? 'Enabled' : 'Disabled'} datapack ${name}`, ip: actor?.ip ?? null });
    return { name, enabled: target };
  }

  async deleteDatapack(server: ServerRow, nameInput: string, actor?: BackupActor): Promise<void> {
    const name = this.datapackName(nameInput);
    const dir = this.datapacksDir(server);
    const a = path.join(dir, name);
    const b = path.join(dir, `${name}.disabled`);
    if (!fs.existsSync(a) && !fs.existsSync(b)) throw notFound(`Datapack "${name}" was not found`);
    await fs.promises.rm(a, { force: true });
    await fs.promises.rm(b, { force: true });
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.datapack_delete', server, details: `Deleted datapack ${name}`, ip: actor?.ip ?? null });
  }

  // ---------------------------------------------------------------- one-click add-on bundles

  async bundleStatus(server: ServerRow) {
    this.ctx.modrinth.syncFiles(server);
    const rows = this.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ?').all(server.id) as AddonRow[];
    return ADDON_BUNDLES.map((b) => {
      const projects = b.projects.map((p) => {
        const row = rows.find((r) => addonMatchesBundleProject(r, p.projectId));
        return { projectId: p.projectId, title: p.title, installed: Boolean(row), versionNumber: row?.version_number ?? null, enabled: row ? row.enabled === 1 : false };
      });
      return {
        id: b.id,
        name: b.name,
        description: b.description,
        ports: b.ports,
        supported: b.types.includes(server.type),
        installedAll: projects.every((p) => p.installed),
        projects,
      };
    });
  }

  async installBundle(server: ServerRow, bundleId: string, actor?: BackupActor) {
    const bundle = ADDON_BUNDLES.find((b) => b.id === bundleId);
    if (!bundle) throw notFound('Unknown add-on bundle');
    if (!bundle.types.includes(server.type)) throw badRequest(`${bundle.name} is not available for ${server.type} servers.`, 'BUNDLE_UNSUPPORTED');
    if (!server.addon_kind) throw badRequest('This server type does not load plugins or mods.', 'NO_ADDON_SUPPORT');
    this.ctx.modrinth.syncFiles(server);
    const installed: Array<{ projectId: string; title: string; version: string; status: 'installed' | 'already_installed' }> = [];
    const existingRows = this.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ?').all(server.id) as AddonRow[];
    for (const project of bundle.projects) {
      const existing = existingRows.find((r) => addonMatchesBundleProject(r, project.projectId));
      if (existing) {
        installed.push({ projectId: project.projectId, title: project.title, version: existing.version_number ?? '', status: 'already_installed' });
        continue;
      }
      const resolved = await this.ctx.modrinth.resolveInstall(server, project.projectId, null);
      const rows = await this.ctx.modrinth.installResolved(server, resolved, actor);
      installed.push({ projectId: project.projectId, title: project.title, version: rows[0]?.version_number ?? resolved.main.versionNumber, status: 'installed' });
    }
    // Publish the bundle's ports immediately on a running container (restart), or refresh the
    // stopped container so the next start picks up the new bindings without recreating the server.
    const sync = await this.ctx.servers.syncAddonPorts(server.id);
    const restartRequired = sync.wasRunning && !sync.restarted;
    const newCount = installed.filter((i) => i.status === 'installed').length;
    const portList = bundle.ports.map((p) => `${p.protocol.toUpperCase()} ${p.port}`).join(', ');
    let notice: string;
    if (sync.restarted) {
      notice = `${bundle.name} installed — the running server was restarted${portList ? ` and ${portList} ${bundle.ports.length === 1 ? 'is' : 'are'} now published` : ''}.`;
    } else if (bundle.ports.length && sync.changed) {
      notice = `${bundle.name} installed. ${portList} will be published automatically the next time the server starts.`;
    } else if (bundle.ports.length && restartRequired) {
      notice = `${bundle.name} installed. Restart the server to load it and publish ${portList}.`;
    } else if (newCount === 0) {
      notice = `${bundle.name} is already installed.${restartRequired ? ' Restart the server to load its files.' : ''}`;
    } else {
      notice = `${bundle.name} installed.${restartRequired ? ' Restart the server to load the new files.' : ''}`;
    }
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.bundle_install', server, details: `One-click add-on "${bundle.name}": ${installed.map((i) => `${i.title} (${i.status})`).join(', ')}`, ip: actor?.ip ?? null });
    return {
      bundle: bundle.id,
      projects: installed,
      ports: bundle.ports,
      restartRequired,
      restarted: sync.restarted,
      containerRefreshed: sync.changed,
      portsPublished: sync.restarted && bundle.ports.length > 0,
      notice,
    };
  }

  // ---------------------------------------------------------------- performance (TPS / MSPT)

  performance(server: ServerRow, limit = 240) {
    const n = Math.min(Math.max(Number(limit) || 240, 10), 600);
    const samples = (this.ctx.db.prepare('SELECT * FROM tps_samples WHERE server_id = ? ORDER BY id DESC LIMIT ?').all(server.id, n) as Array<{ id: number; tps: number | null; mspt: number | null; players: number | null; created_at: string }>).reverse();
    const tpsValues = samples.map((s) => s.tps).filter((v): v is number => typeof v === 'number');
    const msptValues = samples.map((s) => s.mspt).filter((v): v is number => typeof v === 'number');
    const avg = (arr: number[]) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : null);
    const rt = this.ctx.servers.getRuntime(server.id);
    return {
      samples: samples.map((s) => ({ t: Date.parse(s.created_at), tps: s.tps, mspt: s.mspt, players: s.players })),
      latestTps: rt.tps,
      latestMspt: rt.mspt,
      avgTps: avg(tpsValues),
      minTps: tpsValues.length ? Math.min(...tpsValues) : null,
      avgMspt: avg(msptValues),
      maxMspt: msptValues.length ? Math.max(...msptValues) : null,
      crashRestartEnabled: server.crash_restart_enabled === 1,
      crashRestartMax: server.crash_restart_max,
      crashRestartWindowMin: server.crash_restart_window_min,
      crashRestarts: rt.crashRestarts.length,
    };
  }

  recordTpsSample(serverId: string, tps: number | null, mspt: number | null, players: number | null): void {
    const rt = this.ctx.servers.getRuntime(serverId);
    const now = this.ctx.now().getTime();
    if (tps !== null) rt.tps = tps;
    if (mspt !== null) rt.mspt = mspt;
    if (now - rt.lastTpsSampleAt < 1000) {
      // TPS and MSPT replies arrive back-to-back from the same probe: merge them into one sample.
      const last = this.ctx.db.prepare('SELECT id FROM tps_samples WHERE server_id = ? ORDER BY id DESC LIMIT 1').get(serverId) as { id: number } | undefined;
      if (last) {
        this.ctx.db
          .prepare('UPDATE tps_samples SET tps = COALESCE(?, tps), mspt = COALESCE(?, mspt), players = COALESCE(?, players) WHERE id = ?')
          .run(tps, mspt, players, last.id);
      }
      return;
    }
    rt.lastTpsSampleAt = now;
    this.ctx.db.prepare('INSERT INTO tps_samples (server_id, tps, mspt, players, created_at) VALUES (?, ?, ?, ?, ?)').run(serverId, rt.tps, rt.mspt, players, nowIso(this.ctx.now()));
  }

  /** Keeps only the newest ~1500 samples per server. */
  pruneMetrics(): void {
    this.ctx.db
      .prepare('DELETE FROM tps_samples WHERE id NOT IN (SELECT id FROM tps_samples s2 WHERE s2.server_id = tps_samples.server_id ORDER BY id DESC LIMIT 1500)')
      .run();
  }

  // ---------------------------------------------------------------- plugin safety (checksum + permission warnings + history)

  /** Reads plugin.yml / paper-plugin.yml from a jar (best effort) to describe declared permissions. */
  private readPluginMeta(jarPath: string): Promise<{ name: string | null; version: string | null; permissions: Array<{ node: string; default: string }>; readable: boolean }> {
    return new Promise((resolve) => {
      const done = (value: { name: string | null; version: string | null; permissions: Array<{ node: string; default: string }>; readable: boolean }) => resolve(value);
      yauzl.open(jarPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
        if (err || !zipfile) return done({ name: null, version: null, permissions: [], readable: false });
        let found = false;
        const timer = setTimeout(() => {
          try {
            zipfile.close();
          } catch {
            /* ignore */
          }
          if (!found) done({ name: null, version: null, permissions: [], readable: false });
        }, 1500);
        timer.unref?.();
        zipfile.on('error', () => {
          clearTimeout(timer);
          if (!found) done({ name: null, version: null, permissions: [], readable: false });
        });
        zipfile.on('end', () => {
          if (!found) done({ name: null, version: null, permissions: [], readable: false });
        });
        zipfile.on('entry', (entry: yauzl.Entry) => {
          if (found || !/^(?:paper-)?plugin\.yml$/i.test(entry.fileName)) {
            zipfile.readEntry();
            return;
          }
          found = true;
          zipfile.openReadStream(entry, (streamErr, stream) => {
            if (streamErr || !stream) {
              clearTimeout(timer);
              return done({ name: null, version: null, permissions: [], readable: false });
            }
            const chunks: Buffer[] = [];
            stream.on('data', (c: Buffer) => {
              if (Buffer.concat(chunks).length < 512 * 1024) chunks.push(c);
            });
            stream.on('end', () => {
              clearTimeout(timer);
              const text = Buffer.concat(chunks).toString('utf8');
              const name = /^name:\s*['"]?([^'"\r\n#]+)/m.exec(text)?.[1]?.trim() ?? null;
              const version = /^version:\s*['"]?([^'"\r\n#]+)/m.exec(text)?.[1]?.trim() ?? null;
              const permissions: Array<{ node: string; default: string }> = [];
              let inPerms = false;
              let current: string | null = null;
              for (const rawLine of text.split(/\r?\n/)) {
                if (/^permissions:\s*$/.test(rawLine)) {
                  inPerms = true;
                  continue;
                }
                if (!inPerms) continue;
                if (/^\S/.test(rawLine) && !/^permissions:/.test(rawLine)) {
                  inPerms = false;
                  continue;
                }
                const nodeMatch = /^\s{2}([A-Za-z0-9_.*-]+):\s*$/.exec(rawLine);
                if (nodeMatch) {
                  current = nodeMatch[1]!;
                  permissions.push({ node: current, default: 'op' });
                  continue;
                }
                const defMatch = /^\s+default:\s*['"]?([A-Za-z]+)/.exec(rawLine);
                if (defMatch && current) {
                  const last = permissions[permissions.length - 1];
                  if (last && last.node === current) last.default = defMatch[1]!.toLowerCase();
                }
                if (permissions.length >= 100) break;
              }
              done({ name, version, permissions, readable: true });
            });
            stream.on('error', () => {
              clearTimeout(timer);
              done({ name: null, version: null, permissions: [], readable: false });
            });
          });
        });
        zipfile.readEntry();
      });
    });
  }

  async addonSafety(server: ServerRow) {
    this.ctx.modrinth.syncFiles(server);
    const rows = this.ctx.db.prepare('SELECT * FROM addons WHERE server_id = ? ORDER BY installed_at DESC').all(server.id) as AddonRow[];
    const dir = this.ctx.modrinth.addonsDir(server);
    const addons = [];
    for (const row of rows) {
      const file = path.join(dir, row.enabled ? row.filename : `${row.filename}.disabled`);
      let actualSha512: string | null = null;
      let size = 0;
      let exists = false;
      try {
        const buf = await fs.promises.readFile(file);
        exists = true;
        size = buf.length;
        actualSha512 = crypto.createHash('sha512').update(buf).digest('hex');
      } catch {
        exists = false;
      }
      const verified = row.sha512 && actualSha512 ? row.sha512.toLowerCase() === actualSha512.toLowerCase() : null;
      const meta = exists ? await this.readPluginMeta(file) : { name: null, version: null, permissions: [], readable: false };
      const warnings: Array<{ level: 'high' | 'medium' | 'info'; message: string }> = [];
      if (!exists) warnings.push({ level: 'high', message: 'The add-on file is missing on disk.' });
      if (verified === false) warnings.push({ level: 'high', message: 'The file checksum does not match the checksum recorded at install time. Replace the file from a trusted source.' });
      if (row.source === 'manual') warnings.push({ level: 'medium', message: 'Manually uploaded file: it was not verified against Modrinth. Only upload plug-ins you trust.' });
      for (const perm of meta.permissions) {
        if (perm.default === 'true') warnings.push({ level: 'medium', message: `Permission "${perm.node}" is granted to every player by default (default: true).` });
        else if (perm.default === 'op') warnings.push({ level: 'info', message: `Permission "${perm.node}" is granted to operators by default (default: op).` });
      }
      addons.push({
        id: row.id,
        filename: row.filename,
        enabled: row.enabled === 1,
        projectTitle: row.project_title,
        versionNumber: row.version_number,
        source: row.source,
        size,
        exists,
        storedSha512: row.sha512,
        actualSha512,
        verified,
        metaLoaded: meta.readable,
        declaredName: meta.name,
        declaredVersion: meta.version,
        permissionCount: meta.permissions.length,
        defaultTruePermissions: meta.permissions.filter((p) => p.default === 'true').map((p) => p.node),
        warnings,
      });
    }
    return { kind: server.addon_kind, addons };
  }

  pluginHistory(server: ServerRow, limit = 200) {
    const n = Math.min(Math.max(Number(limit) || 200, 1), 500);
    return this.ctx.db.prepare('SELECT * FROM plugin_history WHERE server_id = ? ORDER BY id DESC LIMIT ?').all(server.id, n) as Array<Record<string, unknown>>;
  }

  recordPluginHistory(server: ServerRow, entry: { addonId?: string | null; filename: string; projectTitle?: string | null; projectId?: string | null; versionNumber?: string | null; sha512?: string | null; verified?: number | null; action: string; actor?: BackupActor }) {
    try {
      this.ctx.db
        .prepare(
          `INSERT INTO plugin_history (server_id, addon_id, filename, project_title, project_id, version_number, sha512, verified, action, actor, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          server.id,
          entry.addonId ?? null,
          entry.filename,
          entry.projectTitle ?? null,
          entry.projectId ?? null,
          entry.versionNumber ?? null,
          entry.sha512 ?? null,
          entry.verified ?? null,
          entry.action,
          entry.actor?.user?.username ?? 'panel',
          nowIso(this.ctx.now()),
        );
    } catch (err) {
      this.ctx.log?.warn?.({ err }, 'Failed to record plugin history');
    }
  }
}
