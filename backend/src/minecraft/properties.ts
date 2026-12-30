import { badRequest } from '../errors.js';
import { parseMcVersion } from './java.js';

export interface ParsedProperties {
  entries: Array<[string, string]>;
  map: Record<string, string>;
  raw: string;
}

const KEY_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseProperties(raw: string): ParsedProperties {
  const entries: Array<[string, string]> = [];
  const map: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const sep = line.search(/[=:]/);
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    let value = line.slice(sep + 1).trim();
    // Unescape the common \: and \= forms written by vanilla's Properties.store
    value = value.replace(/\\([:=])/g, '$1');
    if (!key) continue;
    entries.push([key, value]);
    map[key] = value;
  }
  return { entries, map, raw };
}

function cleanValue(value: string): string {
  if (typeof value !== 'string') throw badRequest('Property values must be strings');
  if (value.length > 4000) throw badRequest('Property value is too long (max 4000 characters)');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw badRequest('Property value contains invalid characters');
  return value.replace(/[\r\n]+/g, ' ');
}

/** Merge key/value updates into existing raw text, preserving comments and ordering. */
export function applyPropertyUpdates(raw: string, updates: Record<string, string | null>): string {
  const lines = raw.length ? raw.replace(/\r\n/g, '\n').split('\n') : [];
  const handled = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const sep = trimmed.search(/[=:]/);
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim();
    if (!(key in updates) || handled.has(key)) continue;
    handled.add(key);
    const value = updates[key];
    if (value === null) {
      lines[i] = '';
    } else {
      lines[i] = `${key}=${cleanValue(value)}`;
    }
  }
  for (const [key, value] of Object.entries(updates)) {
    if (handled.has(key) || value === null) continue;
    if (!KEY_RE.test(key)) throw badRequest(`Invalid property key: ${key}`);
    lines.push(`${key}=${cleanValue(value)}`);
  }
  // Drop trailing empty lines but keep one final newline.
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

/** Validates raw server.properties text edited in raw mode. */
export function validateRawProperties(raw: string): void {
  if (typeof raw !== 'string') throw badRequest('Properties content must be text');
  if (raw.length > 512 * 1024) throw badRequest('server.properties is too large');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const sep = line.search(/[=:]/);
    if (sep <= 0) throw badRequest(`Invalid line ${i + 1}: expected key=value`);
    const key = line.slice(0, sep).trim();
    if (!KEY_RE.test(key)) throw badRequest(`Invalid property key on line ${i + 1}: "${key}"`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(line)) throw badRequest(`Invalid control character on line ${i + 1}`);
  }
}

export type WorldTypeOption = 'normal' | 'flat' | 'superflat';

export interface ServerPropertyDefaults {
  port: number;
  motd: string;
  maxPlayers: number;
  difficulty: string;
  gamemode: string;
  worldType: WorldTypeOption;
  flatLayers?: string | null;
  onlineMode: boolean;
  mcVersion: string;
  type: string;
}

export interface FlatLayer {
  block: string;
  height: number;
}

const DEFAULT_FLAT_LAYERS = 'bedrock:1, dirt:2, grass_block:1';

const LEGACY_BLOCK_IDS: Record<string, number> = {
  bedrock: 7,
  stone: 1,
  dirt: 3,
  grass_block: 2,
  grass: 2,
  sand: 12,
  sandstone: 24,
  gravel: 13,
  cobblestone: 4,
  planks: 5,
  oak_planks: 5,
  glass: 20,
  water: 9,
  lava: 11,
  bedrock_layer: 7,
};

export function parseFlatLayers(input: string | null | undefined): FlatLayer[] {
  const text = (input ?? '').trim() || DEFAULT_FLAT_LAYERS;
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 12) throw badRequest('Superflat layers must contain 1-12 layers');
  const layers: FlatLayer[] = [];
  for (const part of parts) {
    const m = /^([a-z0-9_]+)\s*[:*x]\s*(\d{1,2})$/i.exec(part);
    if (!m) throw badRequest(`Invalid superflat layer "${part}". Use block:height, e.g. bedrock:1, dirt:2, grass_block:1`);
    const block = m[1]!.toLowerCase();
    const height = Number(m[2]);
    if (height < 1 || height > 64) throw badRequest(`Layer height for ${block} must be between 1 and 64`);
    layers.push({ block, height });
  }
  return layers;
}

/** Converts user layers into the generator-settings value understood by the target MC version. */
export function buildGeneratorSettings(flatLayers: string | null | undefined, mcVersion: string): string {
  const layers = parseFlatLayers(flatLayers);
  const v = parseMcVersion(mcVersion);
  const legacy = v !== null && v.major === 1 && v.minor < 13;
  if (legacy) {
    // Pre-1.13 format: "1;<layers using numeric ids>;1;" (biome 1 = plains)
    const encoded = layers
      .map((l) => {
        const id = LEGACY_BLOCK_IDS[l.block];
        if (id === undefined) {
          throw badRequest(`Block "${l.block}" is not supported for legacy superflat worlds (Minecraft < 1.13). Use bedrock, dirt, grass_block, stone, sand, sandstone, gravel, cobblestone, planks, glass or water.`);
        }
        return l.height > 1 ? `${l.height}x${id}` : String(id);
      })
      .join(',');
    const top = layers[layers.length - 1]!;
    // Biome index: 1 = plains
    return `1;${encoded};1;${top.block === 'grass_block' || top.block === 'grass' ? '' : '1'}`;
  }
  return JSON.stringify({
    layers: layers.map((l) => ({ block: `minecraft:${l.block}`, height: l.height })),
    biome: 'minecraft:plains',
  });
}

export function levelTypeFor(worldType: WorldTypeOption, mcVersion: string): string {
  const v = parseMcVersion(mcVersion);
  const modernNames = v !== null && (v.major > 1 || v.minor >= 16);
  if (worldType === 'normal') return modernNames ? 'minecraft:normal' : 'DEFAULT';
  return modernNames ? 'minecraft:flat' : 'FLAT';
}

/** Builds a fresh server.properties for a new server. */
export function buildServerProperties(o: ServerPropertyDefaults): string {
  const lines: string[] = ['#Minecraft server properties', `#${new Date().toISOString()}`];
  const put = (k: string, v: string | number | boolean) => lines.push(`${k}=${typeof v === 'boolean' ? (v ? 'true' : 'false') : cleanValue(String(v))}`);
  const isModded = ['fabric', 'forge', 'neoforge'].includes(o.type);
  put('motd', o.motd || 'A RealmPanel Minecraft Server');
  put('server-port', o.port);
  put('max-players', o.maxPlayers);
  put('difficulty', o.difficulty);
  put('gamemode', o.gamemode);
  put('force-gamemode', false);
  put('hardcore', false);
  put('pvp', true);
  put('level-name', 'world');
  put('level-type', levelTypeFor(o.worldType, o.mcVersion));
  if (o.worldType === 'superflat') put('generator-settings', buildGeneratorSettings(o.flatLayers, o.mcVersion));
  put('online-mode', o.onlineMode);
  put('white-list', false);
  put('enforce-whitelist', false);
  put('allow-flight', isModded);
  put('allow-nether', true);
  put('spawn-protection', 16);
  put('view-distance', 10);
  put('simulation-distance', 10);
  put('enable-command-block', true);
  put('enable-status', true);
  put('hide-online-players', false);
  put('enable-rcon', false);
  put('enable-query', false);
  put('require-resource-pack', false);
  put('max-world-size', 29999984);
  put('network-compression-threshold', 256);
  put('op-permission-level', 4);
  put('function-permission-level', 2);
  put('player-idle-timeout', 0);
  put('rate-limit', 0);
  put('spawn-monsters', true);
  put('spawn-animals', true);
  put('spawn-npcs', true);
  put('generate-structures', true);
  put('max-tick-time', 60000);
  put('sync-chunk-writes', true);
  put('use-native-transport', true);
  put('prevent-proxy-connections', false);
  put('broadcast-console-to-ops', true);
  put('log-ips', true);
  return lines.join('\n') + '\n';
}
