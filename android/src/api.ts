// ---------------------------------------------------------------------------
// RealmPanel API types + fetch client for the Android app.
// The token is kept in memory here and stored encrypted by expo-secure-store.
// ---------------------------------------------------------------------------

/** Built-in roles ("owner", "admin", "moderator", "helper", "viewer", legacy "user") or a custom role key ("custom:<id>"). */
export type Role = string;

export interface User {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  /** Permission keys granted to the signed-in user's role (checked by the backend on every request). */
  permissions?: string[];
  twoFactorEnabled?: boolean;
}

export interface Health {
  ok: boolean;
  version: string;
  runtime: string;
  docker: boolean;
  needsSetup: boolean;
}

export type ServerPhase = 'installing' | 'install_failed' | 'offline' | 'starting' | 'online' | 'stopping';

export interface ServerStatus {
  state: ServerPhase;
  players: string[];
  playerCount: number;
  maxPlayers: number;
  cpuPercent: number;
  ramMb: number;
  ramLimitMb: number;
  uptimeSeconds: number;
  containerState: string | null;
  exitCode: number | null;
  installProgress: string | null;
  installError: string | null;
  lastCrash: { at: string; exitCode: number | null } | null;
  history: Array<{ t: number; cpu: number; ram: number }>;
  /** Latest TPS / MSPT reported by the server log, or null while unknown. */
  tps?: number | null;
  mspt?: number | null;
  crashRestarts?: number;
}

export type ServerType = 'paper' | 'vanilla' | 'purpur' | 'fabric' | 'forge' | 'neoforge' | 'custom';

export interface Server {
  id: string;
  name: string;
  type: ServerType;
  typeLabel: string;
  mcVersion: string;
  loaderVersion: string | null;
  versionLabel: string;
  javaVersion: number;
  ramMb: number;
  port: number;
  maxPlayers: number;
  motd: string;
  onlineMode: boolean;
  difficulty: string;
  gamemode: string;
  worldType: string;
  flatLayers: string | null;
  launchMode: 'jar' | 'args';
  addonKind: 'plugin' | 'mod' | null;
  installState: 'installing' | 'ready' | 'failed';
  installProgress: string | null;
  installError: string | null;
  autoBackupEnabled: boolean;
  autoBackupTime: string;
  autoBackupRetention: number;
  nextAutoBackupAt: string | null;
  driveBackupEnabled: boolean;
  driveRetention: number;
  previousVersion: string | null;
  createdAt: string;
  updatedAt: string;
  status: ServerStatus;
  // ---- phase 2 (secrets are never sent to the app, only whether they are configured) ----
  worldSeed?: string | null;
  worldTemplate?: string | null;
  aikarFlags?: boolean;
  customJvmArgs?: string | null;
  motdIcon?: string | null;
  discordWebhookConfigured?: boolean;
  alertCrash?: boolean;
  alertJoin?: boolean;
  alertSecurity?: boolean;
  crashRestartEnabled?: boolean;
  crashRestartMax?: number;
  crashRestartWindowMin?: number;
  antiBotEnabled?: boolean;
  proxyMode?: string;
  proxySecretConfigured?: boolean;
  lockdownMode?: boolean;
  whitelistEnforced?: boolean;
  encryptBackups?: boolean;
  /** Effective role and permissions on this server (includes per-server sharing grants). */
  role?: string;
  roleLabel?: string;
  isOwner?: boolean;
  shared?: boolean;
  permissions?: string[];
}

export interface Backup {
  id: string;
  server_id: string;
  filename: string;
  kind: 'world' | 'full' | 'pre_change' | 'auto';
  size: number;
  created_at: string;
  note: string | null;
  local_present: number;
  drive_file_id: string | null;
  drive_uploaded_at: string | null;
  drive_size: number | null;
  hasLocal: boolean;
  hasDrive: boolean;
  isEncrypted?: boolean;
}

export interface BackupList {
  backups: Backup[];
  driveConnected: boolean;
  driveBackupEnabled: boolean;
  serverRunning: boolean;
}

export type PlayerAction = 'kick' | 'ban' | 'pardon' | 'op' | 'deop' | 'whitelist_add' | 'whitelist_remove';

export interface PlayersResponse {
  online: string[];
  serverState: ServerPhase;
  maxPlayers: number;
  whitelist: Array<Record<string, unknown>>;
  ops: Array<Record<string, unknown>>;
  banned: Array<Record<string, unknown>>;
}

export interface Addon {
  id: string;
  server_id: string;
  project_id: string | null;
  project_title: string | null;
  project_icon: string | null;
  project_slug: string | null;
  version_id: string | null;
  version_number: string | null;
  filename: string;
  source: 'modrinth' | 'manual';
  sha512: string | null;
  enabled: number;
  installed_at: string;
  version_date: string | null;
  updateAvailable: boolean;
  latestVersionId: string | null;
  latestVersionNumber: string | null;
  latestVersionDate: string | null;
  filePresent: boolean;
  kind: 'plugin' | 'mod' | null;
}

export interface AddonList {
  kind: 'plugin' | 'mod' | null;
  folder: string | null;
  addons: Addon[];
  supportsModrinth: boolean;
}

export interface SearchHit {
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
  /** Every kind of add-on the project is published as ("plugin", "mod", ...). Modrinth sets project_type to "mod" for all projects. */
  all_project_types?: string[];
  date_modified?: string;
  author?: string;
  compatible: boolean;
  installed: boolean;
}

export interface SearchResult {
  hits: SearchHit[];
  total: number;
  offset: number;
  limit: number;
  folder: 'plugins' | 'mods';
  projectType: 'plugin' | 'mod';
  loaders: string[];
  mcVersion: string;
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

export interface InstallResult {
  installed: Addon[];
  resolved: ResolveResult;
  addons: Addon[];
  restarted?: boolean;
  containerRefreshed?: boolean;
  restartRequired?: boolean;
  notice?: string;
}

export interface AddonActionResult {
  addon: Addon;
  notice?: string;
  restarted?: boolean;
  containerRefreshed?: boolean;
  restartRequired?: boolean;
}

export type PowerAction = 'start' | 'stop' | 'restart' | 'kill';

// ---------------------------------------------------------------------------
// Session + fetch
// ---------------------------------------------------------------------------

let currentBaseUrl = '';
let currentToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function configureApi(baseUrl: string, token: string | null): void {
  currentBaseUrl = baseUrl.replace(/\/+$/, '');
  currentToken = token;
}

export function getApiBaseUrl(): string {
  return currentBaseUrl;
}

/** Called when an authenticated request gets HTTP 401 (expired or revoked session). */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

/**
 * Turns whatever the user typed ("192.168.1.50:3001", "panel.example.com", "https://panel.example.com/")
 * into a clean origin such as "http://192.168.1.50:3001". Throws a friendly Error when invalid.
 */
export function normalizeBaseUrl(input: string): string {
  let value = input.trim();
  if (!value) throw new Error('Enter the address of your RealmPanel server');
  if (/\s/.test(value)) throw new Error('The address cannot contain spaces');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('That address does not look right. Example: http://192.168.1.50:3001 or https://panel.example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The address must start with http:// or https://');
  }
  if (!url.hostname) throw new Error('The address is missing a host name or IP');
  return `${url.protocol}//${url.host}`;
}

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  body?: unknown;
  query?: Query;
  timeoutMs?: number;
  /** Login and health requests should not trigger the "session expired" flow. */
  skipAuthHandler?: boolean;
}

function buildQuery(query?: Query): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  if (!currentBaseUrl) throw new ApiError(0, 'No panel address is set. Please sign in again.', 'NO_SERVER');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${currentBaseUrl}${path}${buildQuery(opts.query)}`, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message));
    if (aborted) {
      throw new ApiError(0, 'The server took too long to answer. Check your connection and try again.', 'TIMEOUT');
    }
    throw new ApiError(0, 'Cannot reach the RealmPanel server. Check the address and your internet connection.', 'NETWORK_ERROR');
  }
  clearTimeout(timer);

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const payload = (data ?? {}) as { error?: string; code?: string };
    const message = payload.error || `Request failed (HTTP ${res.status})`;
    if (res.status === 401 && !opts.skipAuthHandler && !path.startsWith('/api/auth/login')) {
      unauthorizedHandler?.();
    }
    throw new ApiError(res.status, message, payload.code);
  }
  return data as T;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/** Checks that an address really is a RealmPanel server (public endpoint, no login needed). */
export async function checkHealth(baseUrl: string): Promise<Health> {
  const clean = normalizeBaseUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${clean}/api/health`, { headers: { Accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) throw new ApiError(res.status, `That address answered with HTTP ${res.status}, but it is not a working RealmPanel server.`);
    const data = (await res.json()) as Partial<Health>;
    if (!data || data.ok !== true || typeof data.version !== 'string') {
      throw new ApiError(0, 'That address is not a RealmPanel server.');
    }
    return {
      ok: true,
      version: data.version,
      runtime: data.runtime ?? 'docker',
      docker: Boolean(data.docker),
      needsSetup: Boolean(data.needsSetup),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(0, 'Cannot reach a RealmPanel server at that address. Check the address, port and that the server is running.', 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
  }
}

export async function login(baseUrl: string, username: string, password: string, code?: string): Promise<{ token: string; user: User }> {
  const clean = normalizeBaseUrl(baseUrl);
  configureApi(clean, null);
  const body: { username: string; password: string; code?: string } = { username: username.trim(), password };
  if (code && code.trim()) body.code = code.trim();
  return request<{ token: string; user: User }>('POST', '/api/auth/login', {
    body,
    skipAuthHandler: true,
  });
}

export async function logout(): Promise<void> {
  try {
    await request('POST', '/api/auth/logout', { body: {}, skipAuthHandler: true, timeoutMs: 6000 });
  } catch {
    /* the local session is cleared either way */
  }
}

export async function fetchMe(): Promise<{ user: User; panelVersion: string }> {
  return request('GET', '/api/auth/me', { skipAuthHandler: true });
}

export async function listServers(): Promise<Server[]> {
  const r = await request<{ servers: Server[] }>('GET', '/api/servers');
  return r.servers ?? [];
}

export async function getServer(id: string): Promise<Server> {
  const r = await request<{ server: Server }>('GET', `/api/servers/${encodeURIComponent(id)}`);
  return r.server;
}

export async function powerServer(id: string, action: PowerAction): Promise<Server> {
  const r = await request<{ server: Server }>('POST', `/api/servers/${encodeURIComponent(id)}/power`, { body: { action } });
  return r.server;
}

export async function sendConsoleCommand(id: string, command: string): Promise<void> {
  await request('POST', `/api/servers/${encodeURIComponent(id)}/console`, { body: { command } });
}

export async function getPlayers(id: string): Promise<PlayersResponse> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/players`);
}

export async function runPlayerAction(id: string, action: PlayerAction, player: string, reason?: string): Promise<{ ok: boolean; command: string }> {
  return request('POST', `/api/servers/${encodeURIComponent(id)}/players/action`, {
    body: { action, player, reason: reason?.trim() ? reason.trim() : undefined },
  });
}

export async function listBackups(id: string): Promise<BackupList> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/backups`);
}

export async function createBackup(id: string, kind: 'world' | 'full', note?: string): Promise<Backup> {
  const r = await request<{ backup: Backup }>('POST', `/api/servers/${encodeURIComponent(id)}/backups`, {
    body: { kind, note: note?.trim() ? note.trim() : null },
    timeoutMs: 10 * 60 * 1000,
  });
  return r.backup;
}

export async function restoreBackup(id: string, backupId: string): Promise<void> {
  await request('POST', `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/restore`, {
    body: {},
    timeoutMs: 10 * 60 * 1000,
  });
}

export async function restoreBackupFromDrive(id: string, backupId: string): Promise<void> {
  await request('POST', `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/restore-drive`, {
    body: {},
    timeoutMs: 15 * 60 * 1000,
  });
}

export async function deleteBackup(id: string, backupId: string, target: 'local' | 'drive' | 'both'): Promise<void> {
  await request('DELETE', `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}`, { query: { target } });
}

export async function listAddons(id: string): Promise<AddonList> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/addons`);
}

export async function deleteAddon(id: string, addonId: string): Promise<{ ok: boolean; notice?: string; restarted?: boolean }> {
  return request('DELETE', `/api/servers/${encodeURIComponent(id)}/addons/${encodeURIComponent(addonId)}`);
}

export async function modrinthSearch(id: string, query: string, offset: number, showIncompatible: boolean): Promise<SearchResult> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/modrinth/search`, {
    query: { query: query.trim(), offset, limit: 20, showIncompatible: showIncompatible ? 1 : 0 },
    timeoutMs: 35_000,
  });
}

export async function modrinthResolve(id: string, projectId: string): Promise<ResolveResult> {
  const r = await request<{ resolved: ResolveResult }>('POST', `/api/servers/${encodeURIComponent(id)}/modrinth/resolve`, {
    body: { projectId },
    timeoutMs: 60_000,
  });
  return r.resolved;
}

export async function modrinthInstall(id: string, projectId: string): Promise<InstallResult> {
  return request('POST', `/api/servers/${encodeURIComponent(id)}/modrinth/install`, {
    body: { projectId },
    timeoutMs: 5 * 60 * 1000,
  });
}

/** WebSocket URL for the live console (auth token travels in the query string, like the web panel). */
export function consoleSocketUrl(serverId: string): string {
  const wsBase = currentBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsBase}/api/ws/servers/${encodeURIComponent(serverId)}?token=${encodeURIComponent(currentToken ?? '')}`;
}

// ---------------------------------------------------------------------------
// Phase 2: add-on bundles, safety, player management, performance, alerts
// ---------------------------------------------------------------------------

export interface AddonBundleProject {
  projectId: string;
  title: string;
  installed: boolean;
  versionNumber: string | null;
  enabled: boolean;
}

export interface AddonBundle {
  id: string;
  name: string;
  description: string;
  ports: Array<{ port: number; protocol: string; note: string }>;
  supported: boolean;
  installedAll: boolean;
  projects: AddonBundleProject[];
}

export interface AddonBundleInstallResult {
  ok: boolean;
  bundle: string;
  projects: Array<{ projectId: string; title: string; version: string; status: 'installed' | 'already_installed' }>;
  ports: Array<{ port: number; protocol: string; note: string }>;
  restartRequired: boolean;
  restarted?: boolean;
  containerRefreshed?: boolean;
  portsPublished?: boolean;
  notice?: string;
}

export interface AddonSafetyEntry {
  id: string;
  filename: string;
  enabled: boolean;
  projectTitle: string | null;
  versionNumber: string | null;
  source: string;
  size: number;
  exists: boolean;
  storedSha512: string | null;
  actualSha512: string | null;
  verified: boolean | null;
  metaLoaded: boolean;
  declaredName: string | null;
  declaredVersion: string | null;
  permissionCount: number;
  defaultTruePermissions: string[];
  warnings: Array<{ level: 'high' | 'medium' | 'info'; message: string }>;
}

export interface AddonSafetyResponse {
  kind: 'plugin' | 'mod' | null;
  addons: AddonSafetyEntry[];
}

export interface WhitelistEntry {
  uuid: string;
  name: string;
}

export interface OpEntry {
  uuid: string;
  name: string;
  level: number;
  bypassesPlayerLimit: boolean;
}

export interface BannedPlayerEntry {
  uuid: string;
  name: string;
  created: string;
  source: string;
  expires: string;
  reason: string;
}

export interface BannedIpEntry {
  ip: string;
  created: string;
  source: string;
  expires: string;
  reason: string;
}

export interface PlayerMute {
  id: string;
  server_id: string;
  player: string;
  reason: string | null;
  until: string | null;
  created_by: string | null;
  created_at: string;
  active: boolean;
}

export interface BlacklistEntry {
  id: string;
  value: string;
  kind: 'player' | 'ip';
  reason: string | null;
  created_by: string | null;
  created_at: string;
}

export interface PlayersManageResponse {
  online: string[];
  serverState: ServerPhase;
  maxPlayers: number;
  whitelist: WhitelistEntry[];
  ops: OpEntry[];
  banned: BannedPlayerEntry[];
  bannedIps: BannedIpEntry[];
  mutes: PlayerMute[];
  blacklist: BlacklistEntry[];
  whitelistEnforced: boolean;
  lockdownMode: boolean;
}

export interface TpsSample {
  t: number;
  tps: number | null;
  mspt: number | null;
  players: number | null;
}

export interface PerformanceResponse {
  samples: TpsSample[];
  latestTps: number | null;
  latestMspt: number | null;
  avgTps: number | null;
  minTps: number | null;
  avgMspt: number | null;
  maxMspt: number | null;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
  crashRestartWindowMin: number;
  crashRestarts: number;
  running: boolean;
}

export interface ServerAlerts {
  configured: boolean;
  alertCrash: boolean;
  alertJoin: boolean;
  alertSecurity: boolean;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
  crashRestartWindowMin: number;
}

export interface JvmSettings {
  aikarFlags: boolean;
  customJvmArgs: string | null;
}

export async function listAddonBundles(id: string): Promise<AddonBundle[]> {
  const r = await request<{ bundles: AddonBundle[] }>('GET', `/api/servers/${encodeURIComponent(id)}/addons/bundles`);
  return r.bundles ?? [];
}

export async function installAddonBundle(id: string, bundleId: string): Promise<AddonBundleInstallResult> {
  return request('POST', `/api/servers/${encodeURIComponent(id)}/addons/bundles/${encodeURIComponent(bundleId)}/install`, {
    body: {},
    timeoutMs: 5 * 60 * 1000,
  });
}

export async function getAddonSafety(id: string): Promise<AddonSafetyResponse> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/addons/safety`);
}

export async function toggleAddon(id: string, addonId: string, enabled: boolean): Promise<AddonActionResult> {
  return request<AddonActionResult>('POST', `/api/servers/${encodeURIComponent(id)}/addons/${encodeURIComponent(addonId)}/toggle`, { body: { enabled } });
}

export async function updateAddonById(id: string, addonId: string): Promise<AddonActionResult> {
  return request<AddonActionResult>('POST', `/api/servers/${encodeURIComponent(id)}/addons/${encodeURIComponent(addonId)}/update`, {
    body: {},
    timeoutMs: 5 * 60 * 1000,
  });
}

export async function getPlayersManage(id: string): Promise<PlayersManageResponse> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/players/manage`);
}

type PlayerPost =
  | { kind: 'whitelist'; player: string }
  | { kind: 'op'; player: string; level?: number }
  | { kind: 'deop'; player: string }
  | { kind: 'ban'; player: string; reason?: string | null; durationMinutes?: number | null }
  | { kind: 'unban'; player: string }
  | { kind: 'ban-ip'; ip: string; reason?: string | null; durationMinutes?: number | null }
  | { kind: 'unban-ip'; ip: string }
  | { kind: 'kick'; player: string; reason?: string | null }
  | { kind: 'mute'; player: string; reason?: string | null; durationMinutes?: number | null }
  | { kind: 'unmute'; player: string };

export async function playerManage(id: string, action: PlayerPost): Promise<void> {
  const { kind, ...body } = action;
  await request('POST', `/api/servers/${encodeURIComponent(id)}/players/${kind}`, { body });
}

export async function whitelistRemove(id: string, player: string): Promise<void> {
  await request('DELETE', `/api/servers/${encodeURIComponent(id)}/players/whitelist/${encodeURIComponent(player)}`);
}

export async function listBlacklist(): Promise<BlacklistEntry[]> {
  const r = await request<{ entries: BlacklistEntry[] }>('GET', '/api/blacklist');
  return r.entries ?? [];
}

export async function addBlacklist(kind: 'player' | 'ip', value: string, reason?: string): Promise<BlacklistEntry> {
  const r = await request<{ entry: BlacklistEntry }>('POST', '/api/blacklist', {
    body: { kind, value, reason: reason?.trim() ? reason.trim() : null },
  });
  return r.entry;
}

export async function removeBlacklist(id: string): Promise<void> {
  await request('DELETE', `/api/blacklist/${encodeURIComponent(id)}`);
}

export async function getPerformance(id: string, limit = 120): Promise<PerformanceResponse> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/performance`, { query: { limit } });
}

export async function getAlerts(id: string): Promise<ServerAlerts> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/alerts`);
}

export interface AlertsUpdate {
  discordWebhook?: string | null;
  alertCrash?: boolean;
  alertJoin?: boolean;
  alertSecurity?: boolean;
  crashRestartEnabled?: boolean;
  crashRestartMax?: number;
  crashRestartWindowMin?: number;
}

export async function saveAlerts(id: string, update: AlertsUpdate): Promise<ServerAlerts> {
  return request('PUT', `/api/servers/${encodeURIComponent(id)}/alerts`, { body: update });
}

export async function testAlerts(id: string): Promise<{ ok: boolean; status: number }> {
  return request('POST', `/api/servers/${encodeURIComponent(id)}/alerts/test`, { body: {}, timeoutMs: 30_000 });
}

export async function getJvm(id: string): Promise<JvmSettings> {
  return request('GET', `/api/servers/${encodeURIComponent(id)}/jvm`);
}

export async function saveJvm(id: string, update: { aikarFlags?: boolean; customJvmArgs?: string | null }): Promise<JvmSettings> {
  return request('PUT', `/api/servers/${encodeURIComponent(id)}/jvm`, { body: update });
}

export async function setBackupEncryption(id: string, enabled: boolean): Promise<boolean> {
  const r = await request<{ ok: boolean; encryptBackups: boolean }>('PUT', `/api/servers/${encodeURIComponent(id)}/backups/encryption`, { body: { enabled } });
  return r.encryptBackups;
}