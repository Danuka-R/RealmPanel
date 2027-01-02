// ---------------------------------------------------------------------------
// API types (mirrors backend/src/routes/* and services)
// ---------------------------------------------------------------------------

/** Built-in role keys (owner, admin, moderator, helper, viewer, user) or a custom role key ("custom:<id>"). */
export type Role = string;

export interface User {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  permissions?: string[];
}

export interface TwoFactorStatus {
  enabled: boolean;
  pending: boolean;
  recoveryCodesLeft: number;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
}

export interface RoleView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  permissions: string[];
  builtin: boolean;
  panelAdmin: boolean;
  userCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PermissionEntry {
  key: string;
  label: string;
}

export interface PermissionsCatalog {
  groups: { panel: PermissionEntry[]; server: PermissionEntry[] };
  labels: Record<string, string>;
}

export interface RolesResponse {
  roles: RoleView[];
  catalog: PermissionsCatalog;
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
  tps?: number | null;
  mspt?: number | null;
  crashRestarts?: number;
}

export type ServerType = 'paper' | 'vanilla' | 'purpur' | 'fabric' | 'forge' | 'neoforge' | 'custom';
export type DownloadableType = Exclude<ServerType, 'custom'>;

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
  // Phase 2 settings (secrets are never returned, only whether they are configured)
  worldSeed: string | null;
  worldTemplate: string | null;
  aikarFlags: boolean;
  customJvmArgs: string | null;
  motdIcon: string | null;
  discordWebhookConfigured: boolean;
  alertCrash: boolean;
  alertJoin: boolean;
  alertSecurity: boolean;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
  crashRestartWindowMin: number;
  antiBotEnabled: boolean;
  antiBotMaxJoinsPerMinute: number;
  antiBotMinPlaytimeSec: number;
  antiBotWhitelistOnly: boolean;
  proxyMode: ProxyMode;
  proxySecretConfigured: boolean;
  lockdownMode: boolean;
  whitelistEnforced: boolean;
  maxConnectionsPerIp: number;
  connectionThrottleMs: number;
  encryptBackups: boolean;
  /** Effective role and permissions on this server (includes per-server sharing grants). */
  role?: Role;
  roleLabel?: string;
  isOwner?: boolean;
  shared?: boolean;
  permissions?: string[];
  status: ServerStatus;
}

export interface ServerAccessEntry {
  id: string | null;
  userId: string;
  username: string;
  role: Role;
  roleLabel: string;
  isOwner: boolean;
  removable: boolean;
  permissions: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ServerAccessUser {
  id: string;
  username: string;
  role: Role;
  roleLabel: string;
  isOwner: boolean;
  hasAccess: boolean;
}

export interface ServerAccessRole {
  key: Role;
  name: string;
  builtin: boolean;
  description: string | null;
  permissions: string[];
}

export interface ServerAccessResponse {
  owner: { id: string; username: string; role: Role; roleLabel: string };
  access: ServerAccessEntry[];
  entries?: ServerAccessEntry[];
  users: ServerAccessUser[];
  roles: ServerAccessRole[];
}

export type ProxyMode = 'none' | 'velocity' | 'tcpShield' | 'bungeeguard';

export interface VersionEntry {
  id: string;
  stable: boolean;
  java: number;
  releaseTime?: string;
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

export interface VersionTypeInfo {
  id: DownloadableType;
  label: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isFile: boolean;
  isSymlink: boolean;
  size: number;
  modifiedAt: string | null;
}

export interface FileListing {
  path: string;
  entries: FileEntry[];
}

export interface PropertiesResponse {
  raw: string;
  map: Record<string, string>;
  entries: Array<[string, string]>;
  exists: boolean;
  serverPort: number;
  server?: Server;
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
  driveConnected?: boolean;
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
}

export interface PlayersResponse {
  online: string[];
  serverState: ServerPhase;
  maxPlayers: number;
  whitelist: Array<Record<string, unknown>>;
  ops: Array<Record<string, unknown>>;
  banned: Array<Record<string, unknown>>;
}

export interface Task {
  id: string;
  server_id: string;
  type: 'restart' | 'command';
  command: string | null;
  schedule_kind: 'daily' | 'interval';
  at_time: string | null;
  interval_minutes: number | null;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  created_at: string;
}

export interface AuditEntry {
  id: number;
  user_id: string | null;
  username: string | null;
  action: string;
  server_id: string | null;
  server_name: string | null;
  details: string | null;
  ip: string | null;
  created_at: string;
}

export interface AuditResponse {
  entries: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
  groups: string[];
}

export interface AdminUser extends User {
  /** Total servers this user can access (owned plus shared with them). */
  serverCount: number;
  accessibleServerCount?: number;
  ownedServerCount?: number;
  sharedServerCount?: number;
  twoFactorEnabled?: boolean;
}

export interface RoleOption {
  key: string;
  name: string;
  builtin: boolean;
}

export interface UsersResponse {
  users: AdminUser[];
  roles: RoleOption[];
}

export interface Settings {
  panelPort: number;
  defaultPort: number;
  panelPortOverridden: boolean;
  allowSelfRestart: boolean;
  publicUrl: string | null;
  maxUploadMb: number;
  sessionTtlDays: number;
  loginMaxAttempts: number;
  loginWindowMinutes: number;
  appVersion: string;
  dataDir: string;
  runtime: string;
}

export interface SettingsUpdateResult {
  ok: boolean;
  panelPort: number;
  restartRequired: boolean;
  restarting: boolean;
  message: string;
}

export interface DriveStatus {
  configured: boolean;
  connected: boolean;
  email: string | null;
  connectedAt: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  redirectUri: string;
  publicUrl: string | null;
  scope: string;
}

export interface SwapStats {
  totalMb: number;
  usedMb: number;
  freeMb: number;
  percent: number;
  canManage: boolean;
  systemOpsEnabled: boolean;
  ownerAdminOnly: boolean;
  swapfile: {
    exists: boolean;
    sizeMb: number | null;
    active: boolean;
  };
}

export interface SystemStats {
  cpuPercent: number;
  cpuCount: number;
  cpuModel: string;
  loadAvg: number[];
  totalMemMb: number;
  usedMemMb: number;
  diskTotalGb: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskUsePercent: number;
  swap: SwapStats;
  uptimeSeconds: number;
  hostname: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  panelVersion: string;
  dataDir: string;
  docker: { ok: boolean; version: string | null; runtime: string };
}

export interface SwapAddResult {
  ok: boolean;
  sizeMb: number;
  output?: string;
}

export interface SwapRemoveResult {
  ok: boolean;
  removedMb: number | null;
  output?: string;
}

export interface ServerCreateInput {
  name: string;
  type: DownloadableType;
  mcVersion: string;
  loaderVersion?: string | null;
  ramMb: number;
  port: number;
  maxPlayers: number;
  motd: string;
  onlineMode: boolean;
  difficulty: string;
  gamemode: string;
  worldType: string;
  flatLayers?: string | null;
}

// ---------------------------------------------------------------------------
// Phase 2 API types
// ---------------------------------------------------------------------------

export interface WorldTemplate {
  id: string;
  name: string;
  description: string | null;
  worldType?: string;
  flatLayers?: string | null;
  seed?: string | null;
  builtin: boolean;
  world_type?: string;
  flat_layers?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface WorldConfig {
  worldType: string;
  flatLayers: string | null;
  seed: string | null;
  template: string | null;
  levelName: string;
}

export interface WorldExport {
  file: string;
  size: number;
  createdAt: string;
  downloadUrl: string;
}

export interface WorldResponse {
  config: WorldConfig;
  templates: WorldTemplate[];
  exports: WorldExport[];
  running: boolean;
}

export interface WorldRegenerateResult {
  ok: boolean;
  backupId: string | null;
  deleted: string[];
  config: WorldConfig;
  server: Server;
}

export interface ExportResult {
  folders: string[];
  backupId: string | null;
}

export interface Datapack {
  name: string;
  enabled: boolean;
  size: number;
  modifiedAt: string;
  isDir: boolean;
}

export interface DatapackList {
  folder: string;
  packs: Datapack[];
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

export interface MotdIconResponse {
  icon: string | null;
  configured: boolean;
}

export interface ServerSecuritySettings {
  antiBotEnabled: boolean;
  antiBotMaxJoinsPerMinute: number;
  antiBotMinPlaytimeSec: number;
  antiBotWhitelistOnly: boolean;
  proxyMode: ProxyMode;
  proxySecretConfigured: boolean;
  lockdownMode: boolean;
  whitelistEnforced: boolean;
  maxConnectionsPerIp: number;
  connectionThrottleMs: number;
  encryptBackups: boolean;
  serverState: string | null;
  canManageProxyConfig: boolean;
  proxySecret?: string;
  proxySecretGenerated?: boolean;
}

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

export interface AddonHistoryEntry {
  id: number;
  server_id: string;
  addon_id: string | null;
  filename: string;
  project_title: string | null;
  project_id: string | null;
  version_number: string | null;
  sha512: string | null;
  verified: number | null;
  action: string;
  actor: string | null;
  created_at: string;
}

// ---- player management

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

export interface PlayerHistoryEntry {
  id: number;
  server_id: string;
  player: string;
  action: string;
  detail: string | null;
  ip: string | null;
  created_at: string;
}

export interface PlayerExportData {
  exportedAt: string;
  server: { id: string; name: string };
  whitelist: WhitelistEntry[];
  bannedPlayers: BannedPlayerEntry[];
  bannedIps: BannedIpEntry[];
  ops: OpEntry[];
  mutes: Array<Partial<PlayerMute>>;
}

// ---- panel security

export interface BlockedIp {
  ip: string;
  reason: string | null;
  source: string;
  created_at: string;
  expires_at: string | null;
}

export interface SecurityEvent {
  id: number;
  kind: string;
  detail: string | null;
  ip: string | null;
  user_id?: string | null;
  username: string | null;
  created_at: string;
}

export interface Fail2banSettings {
  enabled: boolean;
  maxRetries: number;
  bantimeMin: number;
  windowMinutes?: number;
}

export interface HttpsStatus {
  domain: string | null;
  enabled: boolean;
  proxyKind: 'caddy' | 'nginx';
  email: string | null;
  panelPort: number;
  canApply: boolean;
  instructions: string;
}

export interface HttpsApplyResult {
  ok: boolean;
  domain: string;
  proxyKind: string;
  preview: string;
  output?: string;
}

export interface FirewallRule {
  protocol: string;
  port: number;
  action: 'allow';
  note: string;
}

export interface FirewallSpec {
  backend: 'ufw' | 'iptables' | 'nftables';
  sshPort: number;
  panelPort: number;
  https: boolean;
  gamePorts: Array<{ port: number; protocol: string }>;
  extraPorts: Array<{ port: number; protocol: string; note?: string }>;
}

export interface FirewallPreview {
  spec: FirewallSpec;
  rules: FirewallRule[];
  ufw: string[][] | null;
  iptables: string[][] | null;
  nftables: string | null;
  enabled: boolean;
  canApply: boolean;
}

export interface FirewallApplyResult {
  ok: boolean;
  spec: FirewallSpec;
  output?: string;
  applied: boolean;
}

export interface PanelUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  changelog: string | null;
  htmlUrl: string | null;
  publishedAt: string | null;
  repoConfigured: boolean;
  error?: string;
  lastCheck: string | null;
  canApply: boolean;
}

export interface PanelUpdateApplyResult {
  ok: boolean;
  started: boolean;
  output?: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Token storage + fetch wrapper
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'realmpanel.token';

let token: string | null = readToken();

function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return token;
}

export function setToken(next: string | null): void {
  token = next;
  try {
    if (next) window.localStorage.setItem(TOKEN_KEY, next);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: keep the in-memory token */
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/** Subscribe to "the session is no longer valid" events (expired/revoked token). */
export function onUnauthorized(fn: UnauthorizedListener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  body?: unknown;
  formData?: FormData;
  query?: Query;
  signal?: AbortSignal;
  /** Do not fire global unauthorized listeners (used for the initial session check). */
  silentAuth?: boolean;
  raw?: boolean;
}

function buildUrl(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), { method, headers, body, signal: opts.signal, credentials: 'same-origin' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the RealmPanel server. Check your connection and try again.', 'NETWORK_ERROR');
  }

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const payload = (data ?? {}) as { error?: string; code?: string; details?: unknown };
    const message = payload.error || `Request failed (HTTP ${res.status})`;
    if (res.status === 401 && !opts.silentAuth && !path.startsWith('/api/auth/login') && !path.startsWith('/api/setup')) {
      for (const fn of unauthorizedListeners) fn();
    }
    throw new ApiError(res.status, message, payload.code, payload.details);
  }
  return data as T;
}

export const api = {
  get<T>(path: string, query?: Query, opts?: Omit<RequestOptions, 'query' | 'body'>): Promise<T> {
    return request<T>('GET', path, { ...opts, query });
  },
  post<T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return request<T>('POST', path, { ...opts, body: body ?? {} });
  },
  put<T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return request<T>('PUT', path, { ...opts, body: body ?? {} });
  },
  patch<T>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return request<T>('PATCH', path, { ...opts, body: body ?? {} });
  },
  delete<T>(path: string, query?: Query, opts?: Omit<RequestOptions, 'query'>): Promise<T> {
    return request<T>('DELETE', path, { ...opts, query });
  },
  form<T>(path: string, formData: FormData, query?: Query, opts?: Omit<RequestOptions, 'formData' | 'query'>): Promise<T> {
    return request<T>('POST', path, { ...opts, formData, query });
  },
};

/**
 * Downloads a protected file (with the Authorization header) and saves it via a temporary object URL.
 * Plain <a href> links cannot send the bearer token, so downloads go through fetch.
 */
export async function downloadFile(path: string, query?: Query): Promise<void> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), { headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'Cannot reach the RealmPanel server. Check your connection and try again.', 'NETWORK_ERROR');
  }
  if (!res.ok) {
    let payload: { error?: string; code?: string } = {};
    try {
      payload = (await res.json()) as { error?: string; code?: string };
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, payload.error || `Download failed (HTTP ${res.status})`, payload.code);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  let filename = 'download';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const plain = /filename="([^"]+)"/i.exec(disposition);
  if (star?.[1]) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      filename = star[1];
    }
  } else if (plain?.[1]) {
    filename = plain[1];
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens the WebSocket URL for a server console, using the current auth token as a query parameter. */
export function consoleSocketUrl(serverId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const t = encodeURIComponent(token ?? '');
  return `${proto}//${window.location.host}/api/ws/servers/${encodeURIComponent(serverId)}?token=${t}`;
}
