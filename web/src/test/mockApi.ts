import type {
  Addon,
  AddonSafetyEntry,
  AdminUser,
  AuditResponse,
  Backup,
  DriveStatus,
  FirewallPreview,
  Health,
  PermissionsCatalog,
  PlayerHistoryEntry,
  PlayersManageResponse,
  RoleView,
  RolesResponse,
  Server,
  Settings,
  SystemStats,
  User,
} from '../api';

const NOW = '2026-12-31T12:00:00.000Z';

const PANEL_PERMISSIONS = [
  { key: 'panel.settings', label: 'Change panel settings (port, public URL)' },
  { key: 'panel.users', label: 'Create, edit and delete users' },
  { key: 'panel.roles', label: 'Create and edit custom roles' },
  { key: 'panel.audit', label: 'View and export the audit log' },
  { key: 'panel.drive', label: 'Connect and configure Google Drive backups' },
  { key: 'panel.security', label: 'Panel security: 2FA resets, sessions, IP blocks, firewall, HTTPS' },
  { key: 'panel.update', label: 'Panel updates and rollback' },
];

const SERVER_PERMISSIONS = [
  { key: 'server.create', label: 'Create new servers' },
  { key: 'server.view', label: 'View server status, console and overview' },
  { key: 'server.start', label: 'Start the server' },
  { key: 'server.stop', label: 'Stop the server' },
  { key: 'server.restart', label: 'Restart the server' },
  { key: 'server.kill', label: 'Force-kill the server' },
  { key: 'server.console', label: 'Send console commands' },
  { key: 'server.properties', label: 'Edit server settings / server.properties' },
  { key: 'server.files.read', label: 'Browse and download server files' },
  { key: 'server.files.write', label: 'Upload, edit and delete server files' },
  { key: 'server.backups', label: 'Create, restore and delete backups' },
  { key: 'server.world', label: 'World templates, regenerate, import and export' },
  { key: 'server.addons.view', label: 'View plugins and mods' },
  { key: 'server.addons.install', label: 'Install plugins and mods' },
  { key: 'server.addons.remove', label: 'Remove plugins and mods' },
  { key: 'server.addons.toggle', label: 'Enable or disable plugins and mods' },
  { key: 'server.addons.update', label: 'Update installed plugins and mods' },
  { key: 'server.datapacks', label: 'Install and remove datapacks' },
  { key: 'server.players', label: 'Player lists: whitelist, bans, blacklist, kick, mute' },
  { key: 'server.schedules', label: 'Scheduled tasks' },
  { key: 'server.versions', label: 'Change Minecraft / loader version' },
  { key: 'server.clone', label: 'Clone the server' },
  { key: 'server.security', label: 'Server security: anti-bot, lockdown, proxy, plugin verification' },
  { key: 'server.alerts', label: 'Discord alerts, crash restart, JVM flags and MOTD icon' },
  { key: 'server.delete', label: 'Delete the server' },
];

const ALL_PERMISSIONS = [...PANEL_PERMISSIONS, ...SERVER_PERMISSIONS].map((p) => p.key);
const LABELS: Record<string, string> = Object.fromEntries([...PANEL_PERMISSIONS, ...SERVER_PERMISSIONS].map((p) => [p.key, p.label]));

const catalog: PermissionsCatalog & { allPermissions: string[]; roles: unknown[] } = {
  groups: { panel: PANEL_PERMISSIONS, server: SERVER_PERMISSIONS },
  labels: LABELS,
  allPermissions: ALL_PERMISSIONS,
  roles: [],
};

const MODERATOR_PERMISSIONS = [
  'server.create',
  'server.view',
  'server.start',
  'server.stop',
  'server.restart',
  'server.kill',
  'server.console',
  'server.properties',
  'server.files.read',
  'server.files.write',
  'server.backups',
  'server.world',
  'server.addons.view',
  'server.addons.toggle',
  'server.datapacks',
  'server.players',
  'server.schedules',
  'server.versions',
  'server.clone',
  'server.security',
  'server.alerts',
];

const HELPER_PERMISSIONS = [
  'server.view',
  'server.start',
  'server.stop',
  'server.restart',
  'server.console',
  'server.properties',
  'server.files.read',
  'server.files.write',
  'server.backups',
  'server.world',
  'server.addons.view',
  'server.datapacks',
  'server.players',
  'server.schedules',
  'server.clone',
  'server.alerts',
];

const CUSTOM_ROLE: RoleView = {
  id: 'role-1',
  key: 'custom:role-1',
  name: 'Plugin Manager',
  description: 'Runs plugins and can delete servers',
  permissions: ['server.view', 'server.addons.view', 'server.addons.install', 'server.addons.remove', 'server.addons.toggle', 'server.delete'],
  builtin: false,
  panelAdmin: false,
  userCount: 1,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-20T10:30:00.000Z',
};

function builtinRole(
  key: string,
  name: string,
  description: string,
  permissions: string[],
  panelAdmin: boolean,
  userCount: number,
): RoleView {
  return { id: key, key, name, description, permissions, builtin: true, panelAdmin, userCount, createdAt: null, updatedAt: null };
}

const roles: RoleView[] = [
  builtinRole('owner', 'Owner', 'Full access to everything, including panel administration, roles and plugin install/remove.', ALL_PERMISSIONS, true, 1),
  builtinRole('admin', 'Admin', 'Panel administrator. Manages users, settings and security; cannot modify or delete Owner accounts.', ALL_PERMISSIONS, true, 1),
  builtinRole('moderator', 'Moderator', 'Runs servers: console, files, players and restarts. Cannot delete servers or install/remove plugins unless granted by a custom role.', MODERATOR_PERMISSIONS, false, 1),
  builtinRole('helper', 'Helper', 'Helps with day-to-day server tasks and players. Cannot delete servers, change versions or install/remove plugins.', HELPER_PERMISSIONS, false, 1),
  builtinRole('viewer', 'Viewer', 'Read-only access to servers, files and add-on lists. Cannot send console commands or change anything.', ['server.view', 'server.files.read', 'server.addons.view'], false, 1),
  builtinRole('user', 'User (full server access)', 'Standard account: full access to your own servers only, no panel administration. Kept for older accounts.', SERVER_PERMISSIONS.map((p) => p.key), false, 0),
  CUSTOM_ROLE,
];

const rolesResponse: RolesResponse & { catalog: typeof catalog } = { roles, catalog };

export const owner: User = {
  id: 'user-owner',
  username: 'owner',
  role: 'owner',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: NOW,
  permissions: ['*'],
};

export const health: Health = { ok: true, version: '1.0.0', runtime: 'docker', docker: true, needsSetup: false };

const server: Server = {
  id: 'srv-1',
  name: 'Survival SMP',
  type: 'paper',
  typeLabel: 'Paper',
  mcVersion: '1.21.4',
  loaderVersion: '1.21.4-232',
  versionLabel: '1.21.4 · build 232',
  javaVersion: 21,
  ramMb: 4096,
  port: 25565,
  maxPlayers: 20,
  motd: 'Welcome to Survival SMP',
  onlineMode: true,
  difficulty: 'normal',
  gamemode: 'survival',
  worldType: 'normal',
  flatLayers: null,
  launchMode: 'jar',
  addonKind: 'plugin',
  installState: 'ready',
  installProgress: null,
  installError: null,
  autoBackupEnabled: true,
  autoBackupTime: '04:00',
  autoBackupRetention: 7,
  nextAutoBackupAt: '2027-01-01T04:00:00.000Z',
  driveBackupEnabled: false,
  driveRetention: 5,
  previousVersion: null,
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: NOW,
  worldSeed: null,
  worldTemplate: null,
  aikarFlags: true,
  customJvmArgs: null,
  motdIcon: null,
  discordWebhookConfigured: false,
  alertCrash: true,
  alertJoin: false,
  alertSecurity: true,
  crashRestartEnabled: true,
  crashRestartMax: 3,
  crashRestartWindowMin: 30,
  antiBotEnabled: true,
  antiBotMaxJoinsPerMinute: 8,
  antiBotMinPlaytimeSec: 20,
  antiBotWhitelistOnly: false,
  proxyMode: 'none',
  proxySecretConfigured: false,
  lockdownMode: false,
  whitelistEnforced: false,
  maxConnectionsPerIp: 3,
  connectionThrottleMs: 500,
  encryptBackups: false,
  role: 'owner',
  roleLabel: 'Owner',
  isOwner: true,
  shared: false,
  permissions: ALL_PERMISSIONS,
  status: {
    state: 'online',
    players: ['Alex', 'Steve'],
    playerCount: 2,
    maxPlayers: 20,
    cpuPercent: 12.5,
    ramMb: 1536,
    ramLimitMb: 4096,
    uptimeSeconds: 86400,
    containerState: 'running',
    exitCode: null,
    installProgress: null,
    installError: null,
    lastCrash: null,
    history: [
      { t: 1767182400000, cpu: 10.2, ram: 1420 },
      { t: 1767182460000, cpu: 12.5, ram: 1536 },
    ],
    tps: 20,
    mspt: 18.2,
    crashRestarts: 0,
  },
};

const addon: Addon = {
  id: 'addon-1',
  server_id: server.id,
  project_id: 'EssentialsX',
  project_title: 'EssentialsX',
  project_icon: null,
  project_slug: 'essentialsx',
  version_id: 'ess-1',
  version_number: '2.21.0',
  filename: 'EssentialsX-2.21.0.jar',
  source: 'modrinth',
  sha512: 'abc123',
  enabled: 1,
  installed_at: '2026-12-10T10:00:00.000Z',
  version_date: '2026-11-20T00:00:00.000Z',
  updateAvailable: false,
  latestVersionId: null,
  latestVersionNumber: null,
  latestVersionDate: null,
  filePresent: true,
  kind: 'plugin',
};

const safetyEntry: AddonSafetyEntry = {
  id: addon.id,
  filename: addon.filename,
  enabled: true,
  projectTitle: addon.project_title,
  versionNumber: addon.version_number,
  source: 'modrinth',
  size: 4_200_000,
  exists: true,
  storedSha512: 'abc123',
  actualSha512: 'abc123',
  verified: true,
  metaLoaded: true,
  declaredName: 'EssentialsX',
  declaredVersion: '2.21.0',
  permissionCount: 2,
  defaultTruePermissions: ['essentials.help'],
  warnings: [],
};

const backup: Backup = {
  id: 'backup-1',
  server_id: server.id,
  filename: 'survival-world-2026-12-30.zip',
  kind: 'world',
  size: 52_428_800,
  created_at: '2026-12-30T04:00:00.000Z',
  note: 'Nightly world backup',
  local_present: 1,
  drive_file_id: null,
  drive_uploaded_at: null,
  drive_size: null,
  hasLocal: true,
  hasDrive: false,
  isEncrypted: false,
};

const playersManage: PlayersManageResponse = {
  online: ['Alex', 'Steve'],
  serverState: 'online',
  maxPlayers: 20,
  whitelist: [{ uuid: '11111111-1111-1111-1111-111111111111', name: 'Alex' }],
  ops: [{ uuid: '11111111-1111-1111-1111-111111111111', name: 'Alex', level: 4, bypassesPlayerLimit: false }],
  banned: [
    {
      uuid: '22222222-2222-2222-2222-222222222222',
      name: 'Griefer',
      created: '2026-12-20T10:00:00.000Z',
      source: 'Server',
      expires: 'forever',
      reason: 'Griefing spawn',
    },
  ],
  bannedIps: [{ ip: '203.0.113.99', created: '2026-12-20T10:05:00.000Z', source: 'Panel', expires: 'forever', reason: 'Ban evasion' }],
  mutes: [
    {
      id: 'mute-1',
      server_id: server.id,
      player: 'Spammer',
      reason: 'Chat spam',
      until: null,
      created_by: 'owner',
      created_at: '2026-12-21T12:00:00.000Z',
      active: true,
    },
  ],
  blacklist: [
    {
      id: 'blacklist-1',
      value: 'BadActor',
      kind: 'player',
      reason: 'Shared blacklist test',
      created_by: 'owner',
      created_at: '2026-12-22T12:00:00.000Z',
    },
  ],
  whitelistEnforced: false,
  lockdownMode: false,
};

const playerHistory: PlayerHistoryEntry[] = [
  {
    id: 1,
    server_id: server.id,
    player: 'Alex',
    action: 'whitelist.add',
    detail: 'Added to whitelist',
    ip: '198.51.100.10',
    created_at: '2026-12-29T12:00:00.000Z',
  },
];

const users: AdminUser[] = [
  { ...owner, serverCount: 1, accessibleServerCount: 1, ownedServerCount: 1, sharedServerCount: 0, twoFactorEnabled: false },
  {
    id: 'user-admin',
    username: 'admin',
    role: 'admin',
    createdAt: '2026-02-01T00:00:00.000Z',
    lastLoginAt: NOW,
    serverCount: 0,
    accessibleServerCount: 0,
    ownedServerCount: 0,
    sharedServerCount: 0,
    twoFactorEnabled: true,
  },
  {
    id: 'user-mod',
    username: 'moduser',
    role: 'moderator',
    createdAt: '2026-03-01T00:00:00.000Z',
    lastLoginAt: null,
    serverCount: 1,
    accessibleServerCount: 1,
    ownedServerCount: 0,
    sharedServerCount: 1,
    twoFactorEnabled: false,
  },
  {
    id: 'user-helper',
    username: 'helpuser',
    role: 'helper',
    createdAt: '2026-03-02T00:00:00.000Z',
    lastLoginAt: null,
    serverCount: 0,
    twoFactorEnabled: false,
  },
  {
    id: 'user-viewer',
    username: 'viewuser',
    role: 'viewer',
    createdAt: '2026-03-03T00:00:00.000Z',
    lastLoginAt: null,
    serverCount: 0,
    twoFactorEnabled: false,
  },
  {
    id: 'user-custom',
    username: 'customuser',
    role: CUSTOM_ROLE.key,
    createdAt: '2026-03-04T00:00:00.000Z',
    lastLoginAt: null,
    serverCount: 1,
    twoFactorEnabled: false,
  },
];

const settings: Settings = {
  panelPort: 3001,
  defaultPort: 25565,
  panelPortOverridden: false,
  allowSelfRestart: true,
  publicUrl: 'https://panel.example.com',
  maxUploadMb: 200,
  sessionTtlDays: 14,
  loginMaxAttempts: 5,
  loginWindowMinutes: 15,
  appVersion: '1.0.0',
  dataDir: '/opt/realmpanel/data',
  runtime: 'docker',
};

const driveStatus: DriveStatus = {
  configured: true,
  connected: true,
  email: 'backups@example.com',
  connectedAt: '2026-12-01T08:00:00.000Z',
  clientId: '1234567890-abcdef.apps.googleusercontent.com',
  hasClientSecret: true,
  redirectUri: 'https://panel.example.com/api/drive/callback',
  publicUrl: 'https://panel.example.com',
  scope: 'https://www.googleapis.com/auth/drive.file',
};

const systemStats: SystemStats = {
  cpuPercent: 23.4,
  cpuCount: 4,
  cpuModel: 'AMD EPYC 7763',
  loadAvg: [0.42, 0.35, 0.31],
  totalMemMb: 8192,
  usedMemMb: 3072,
  diskTotalGb: 80,
  diskUsedGb: 22.5,
  diskFreeGb: 57.5,
  diskUsePercent: 28.1,
  swap: {
    totalMb: 2048,
    usedMb: 512,
    freeMb: 1536,
    percent: 25,
    canManage: true,
    systemOpsEnabled: true,
    ownerAdminOnly: true,
    swapfile: { exists: true, sizeMb: 2048, active: true },
  },
  uptimeSeconds: 345600,
  hostname: 'realmpanel-vps',
  platform: 'linux',
  arch: 'x64',
  nodeVersion: 'v22.12.0',
  panelVersion: '1.0.0',
  dataDir: '/opt/realmpanel/data',
  docker: { ok: true, version: '27.3.1', runtime: 'docker' },
};

const firewall: FirewallPreview = {
  spec: {
    backend: 'ufw',
    sshPort: 22,
    panelPort: 3001,
    https: true,
    gamePorts: [{ port: 25565, protocol: 'tcp' }],
    extraPorts: [],
  },
  rules: [
    { protocol: 'tcp', port: 22, action: 'allow', note: 'SSH' },
    { protocol: 'tcp', port: 80, action: 'allow', note: 'HTTP (Let\'s Encrypt certificate check + redirect)' },
    { protocol: 'tcp', port: 443, action: 'allow', note: 'HTTPS (panel through reverse proxy)' },
    { protocol: 'tcp', port: 25565, action: 'allow', note: 'Survival SMP' },
  ],
  ufw: [
    ['ufw', 'allow', '22/tcp'],
    ['ufw', 'allow', '80/tcp'],
    ['ufw', 'allow', '443/tcp'],
    ['ufw', 'allow', '25565/tcp'],
  ],
  iptables: null,
  nftables: null,
  enabled: false,
  canApply: false,
};

const audit: AuditResponse = {
  entries: [
    {
      id: 1,
      user_id: owner.id,
      username: 'owner',
      action: 'auth.login',
      server_id: null,
      server_name: null,
      details: 'Signed in from 198.51.100.10',
      ip: '198.51.100.10',
      created_at: '2026-12-31T11:55:00.000Z',
    },
    {
      id: 2,
      user_id: owner.id,
      username: 'owner',
      action: 'server.start',
      server_id: server.id,
      server_name: server.name,
      details: 'Started server',
      ip: '198.51.100.10',
      created_at: '2026-12-31T11:56:00.000Z',
    },
  ],
  total: 2,
  limit: 50,
  offset: 0,
  groups: ['auth', 'server', 'role', 'security'],
};

const updateStatus = {
  currentVersion: '1.0.0',
  latestVersion: '1.0.0',
  updateAvailable: false,
  changelog: 'Bug fixes and stability improvements.',
  htmlUrl: 'https://github.com/Danuka-R/RealmPanel/releases/tag/v1.0.0',
  publishedAt: '2026-12-20T12:00:00.000Z',
  repoConfigured: true,
  lastCheck: NOW,
  canApply: false,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export interface MockApiOptions {
  needsSetup?: boolean;
  onUnmatched?: (path: string) => void;
  systemStats?: Partial<SystemStats>;
  server?: Partial<Server>;
}

/** A realistic fetch mock covering every API endpoint used by the app on mount. */
export function createFetchMock(options: MockApiOptions = {}) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    const serverView: Server = { ...server, ...(options.server ?? {}) };

    if (method !== 'GET') {
      return json({ error: `Unexpected ${method} ${path} in render smoke test` }, 405);
    }

    if (path === '/api/health') {
      return json({ ...health, needsSetup: options.needsSetup ?? false });
    }
    if (path === '/api/auth/me') {
      return json({ user: owner, panelVersion: '1.0.0', twoFactor: { enabled: false, pending: false, recoveryCodesLeft: 0 } });
    }
    if (path === '/api/auth/sessions') {
      return json({
        sessions: [
          {
            id: 'session-1',
            current: true,
            createdAt: '2026-12-30T09:00:00.000Z',
            lastSeenAt: NOW,
            expiresAt: '2027-01-13T09:00:00.000Z',
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            ip: '198.51.100.10',
          },
        ],
      });
    }
    if (path === '/api/auth/2fa/status') {
      return json({ enabled: false, pending: false, recoveryCodesLeft: 0 });
    }
    if (path === '/api/roles') {
      return json(rolesResponse);
    }
    if (path === '/api/users') {
      return json({ users, roles: roles.map((r) => ({ key: r.key, name: r.name, builtin: r.builtin })) });
    }
    if (path === '/api/audit') {
      return json(audit);
    }
    if (path === '/api/settings') {
      return json(settings);
    }
    if (path === '/api/drive/status') {
      return json(driveStatus);
    }
    if (path === '/api/system/stats') {
      return json({ ...systemStats, ...options.systemStats });
    }
    if (path === '/api/security/fail2ban') {
      return json({ enabled: true, maxRetries: 5, bantimeMin: 15, windowMinutes: 15 });
    }
    if (path === '/api/security/blocked-ips') {
      return json({
        ips: [
          {
            ip: '203.0.113.50',
            reason: 'Repeated failed sign-ins',
            source: 'fail2ban',
            created_at: '2026-12-30T15:00:00.000Z',
            expires_at: '2026-12-30T15:15:00.000Z',
          },
        ],
      });
    }
    if (path === '/api/security/events') {
      return json({
        events: [
          {
            id: 1,
            kind: 'autoblock',
            detail: 'Blocked 203.0.113.50 after 5 failed sign-ins',
            ip: '203.0.113.50',
            username: null,
            created_at: '2026-12-30T15:00:00.000Z',
          },
        ],
      });
    }
    if (path === '/api/security/https') {
      return json({
        domain: 'panel.example.com',
        enabled: true,
        proxyKind: 'caddy',
        email: 'admin@example.com',
        panelPort: 3001,
        canApply: false,
        instructions: 'Point panel.example.com at this VPS, then apply HTTPS to generate the reverse proxy configuration.',
      });
    }
    if (path === '/api/security/firewall') {
      return json(firewall);
    }
    if (path === '/api/security/webhook') {
      return json({ configured: false });
    }
    if (path === '/api/security/update') {
      return json(updateStatus);
    }
    if (path === '/api/servers') {
      return json({ servers: [serverView] });
    }
    if (path === `/api/servers/${server.id}`) {
      return json({ server: serverView });
    }
    if (path === `/api/servers/${server.id}/access`) {
      const accessOwner = {
        id: null,
        userId: owner.id,
        username: owner.username,
        role: 'owner',
        roleLabel: 'Owner',
        isOwner: true,
        removable: false,
        permissions: ALL_PERMISSIONS,
        createdAt: null,
        updatedAt: null,
      };
      const sharedEntry = {
        id: 'access-1',
        userId: 'user-mod',
        username: 'moduser',
        role: 'moderator',
        roleLabel: 'Moderator',
        isOwner: false,
        removable: true,
        permissions: MODERATOR_PERMISSIONS,
        createdAt: '2026-12-20T10:00:00.000Z',
        updatedAt: '2026-12-20T10:00:00.000Z',
      };
      return json({
        owner: { id: owner.id, username: owner.username, role: 'owner', roleLabel: 'Owner' },
        access: [accessOwner, sharedEntry],
        entries: [accessOwner, sharedEntry],
        users: users.map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          roleLabel: roles.find((r) => r.key === u.role)?.name ?? u.role,
          isOwner: u.id === owner.id,
          hasAccess: u.id === owner.id || u.id === 'user-mod',
        })),
        roles: roles
          .filter((r) => r.key === 'moderator' || r.key === 'helper' || r.key === 'viewer' || !r.builtin)
          .map((r) => ({ key: r.key, name: r.name, builtin: r.builtin, description: r.description, permissions: r.permissions })),
      });
    }
    if (path === `/api/servers/${server.id}/performance`) {
      return json({
        samples: [
          { t: 1767182400000, tps: 20, mspt: 18.2, players: 2 },
          { t: 1767182430000, tps: 19.8, mspt: 20.1, players: 2 },
          { t: 1767182460000, tps: 20, mspt: 18.2, players: 2 },
        ],
        latestTps: 20,
        latestMspt: 18.2,
        avgTps: 19.93,
        minTps: 19.8,
        avgMspt: 18.83,
        maxMspt: 20.1,
        crashRestartEnabled: true,
        crashRestartMax: 3,
        crashRestartWindowMin: 30,
        crashRestarts: 0,
        running: true,
      });
    }
    if (path === `/api/servers/${server.id}/files`) {
      return json({
        path: url.searchParams.get('path') ?? '',
        entries: [
          { name: 'plugins', path: 'plugins', isDir: true, isFile: false, isSymlink: false, size: 0, modifiedAt: '2026-12-30T10:00:00.000Z' },
          { name: 'server.properties', path: 'server.properties', isDir: false, isFile: true, isSymlink: false, size: 1420, modifiedAt: NOW },
          { name: 'paper.jar', path: 'paper.jar', isDir: false, isFile: true, isSymlink: false, size: 48_000_000, modifiedAt: '2026-12-01T08:00:00.000Z' },
        ],
      });
    }
    if (path === `/api/servers/${server.id}/addons`) {
      return json({ kind: 'plugin', folder: 'plugins', addons: [addon], supportsModrinth: true, driveConnected: true });
    }
    if (path === `/api/servers/${server.id}/addons/bundles`) {
      return json({
        bundles: [
          {
            id: 'essentials-bundle',
            name: 'Essentials Bundle',
            description: 'EssentialsX plus Vault for a classic server setup.',
            ports: [],
            supported: true,
            installedAll: false,
            projects: [{ projectId: 'EssentialsX', title: 'EssentialsX', installed: true, versionNumber: '2.21.0', enabled: true }],
          },
        ],
      });
    }
    if (path === `/api/servers/${server.id}/addons/safety`) {
      return json({ kind: 'plugin', addons: [safetyEntry] });
    }
    if (path === `/api/servers/${server.id}/addons/history`) {
      return json({
        history: [
          {
            id: 1,
            server_id: server.id,
            addon_id: addon.id,
            filename: addon.filename,
            project_title: addon.project_title,
            project_id: addon.project_id,
            version_number: addon.version_number,
            sha512: addon.sha512,
            verified: 1,
            action: 'install',
            actor: 'owner',
            created_at: '2026-12-10T10:00:00.000Z',
          },
        ],
      });
    }
    if (path === `/api/servers/${server.id}/players/manage`) {
      return json(playersManage);
    }
    if (path === `/api/servers/${server.id}/players/history`) {
      return json({ history: playerHistory });
    }
    if (path === `/api/servers/${server.id}/backups`) {
      return json({ backups: [backup], driveConnected: true, driveBackupEnabled: false, serverRunning: true });
    }
    if (path === `/api/servers/${server.id}/world`) {
      return json({
        config: { worldType: 'normal', flatLayers: null, seed: '123456789', template: null, levelName: 'world' },
        templates: [
          { id: 'tpl-normal', name: 'Standard world', description: 'Normal terrain with every biome', worldType: 'normal', flatLayers: null, seed: null, builtin: true },
          {
            id: 'tpl-flat',
            name: 'Superflat building plot',
            description: 'Flat world for creative building',
            worldType: 'flat',
            flatLayers: 'bedrock:1, dirt:2, grass_block:1',
            seed: null,
            builtin: true,
          },
        ],
        exports: [
          {
            file: 'world-export-2026-12-20.zip',
            size: 31_457_280,
            createdAt: '2026-12-20T18:00:00.000Z',
            downloadUrl: `/api/servers/${server.id}/world/exports/world-export-2026-12-20.zip`,
          },
        ],
        running: true,
      });
    }
    if (path === `/api/servers/${server.id}/datapacks`) {
      return json({
        folder: 'world/datapacks',
        packs: [{ name: 'terralith.zip', enabled: true, size: 24_000_000, modifiedAt: '2026-12-15T12:00:00.000Z', isDir: false }],
      });
    }
    if (path === `/api/servers/${server.id}/alerts`) {
      return json({
        configured: false,
        alertCrash: true,
        alertJoin: false,
        alertSecurity: true,
        crashRestartEnabled: true,
        crashRestartMax: 3,
        crashRestartWindowMin: 30,
      });
    }
    if (path === `/api/servers/${server.id}/jvm`) {
      return json({ aikarFlags: true, customJvmArgs: null });
    }
    if (path === `/api/servers/${server.id}/motd-icon`) {
      return json({ icon: null, configured: false });
    }
    if (path === `/api/servers/${server.id}/security`) {
      return json({
        antiBotEnabled: true,
        antiBotMaxJoinsPerMinute: 8,
        antiBotMinPlaytimeSec: 20,
        antiBotWhitelistOnly: false,
        proxyMode: 'none',
        proxySecretConfigured: false,
        lockdownMode: false,
        whitelistEnforced: false,
        maxConnectionsPerIp: 3,
        connectionThrottleMs: 500,
        encryptBackups: false,
        serverState: 'online',
        canManageProxyConfig: false,
      });
    }
    if (path === `/api/servers/${server.id}/properties`) {
      const raw = [
        'motd=Welcome to Survival SMP',
        'server-port=25565',
        'max-players=20',
        'online-mode=true',
        'difficulty=normal',
        'gamemode=survival',
        'level-name=world',
        'level-type=minecraft\\:normal',
        'pvp=true',
      ].join('\n');
      const map: Record<string, string> = {
        motd: 'Welcome to Survival SMP',
        'server-port': '25565',
        'max-players': '20',
        'online-mode': 'true',
        difficulty: 'normal',
        gamemode: 'survival',
        'level-name': 'world',
        'level-type': 'minecraft:normal',
        pvp: 'true',
      };
      return json({ raw, map, entries: Object.entries(map), exists: true, serverPort: 25565, server });
    }
    if (path === `/api/servers/${server.id}/tasks`) {
      return json({
        tasks: [
          {
            id: 'task-1',
            server_id: server.id,
            type: 'restart',
            command: null,
            schedule_kind: 'daily',
            at_time: '04:00',
            interval_minutes: null,
            enabled: 1,
            next_run_at: '2027-01-01T04:00:00.000Z',
            last_run_at: '2026-12-31T04:00:00.000Z',
            created_at: '2026-12-01T09:00:00.000Z',
          },
        ],
      });
    }
    if (path === '/api/versions') {
      return json({
        type: url.searchParams.get('type') ?? 'paper',
        latest: '1.21.4',
        latestLoader: '1.21.4-232',
        versions: [
          { id: '1.21.4', stable: true, java: 21, releaseTime: '2026-12-01T00:00:00.000Z', loaderVersions: ['1.21.4-232'] },
          { id: '1.21.3', stable: true, java: 21, releaseTime: '2026-10-01T00:00:00.000Z', loaderVersions: ['1.21.3-200'] },
        ],
        snapshotsIncluded: false,
        fetchedAt: NOW,
        source: 'papermc',
      });
    }

    options.onUnmatched?.(path);
    return json({ error: `No mock fixture for GET ${path}` }, 404);
  };
}
