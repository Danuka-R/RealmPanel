/**
 * Single roles & permissions system for RealmPanel.
 * Every built-in role, custom role and permission key is defined here once and
 * enforced on the backend (routes + WebSocket), then mirrored by the web and Android UIs.
 */

export const PERMISSION_GROUPS = {
  panel: [
    { key: 'panel.settings', label: 'Change panel settings (port, public URL)' },
    { key: 'panel.users', label: 'Create, edit and delete users' },
    { key: 'panel.roles', label: 'Create and edit custom roles' },
    { key: 'panel.audit', label: 'View and export the audit log' },
    { key: 'panel.drive', label: 'Connect and configure Google Drive backups' },
    { key: 'panel.security', label: 'Panel security: 2FA resets, sessions, IP blocks, firewall, HTTPS' },
    { key: 'panel.update', label: 'Panel updates and rollback' },
  ],
  server: [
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
  ],
} as const;

export const ALL_PERMISSIONS: string[] = [...PERMISSION_GROUPS.panel, ...PERMISSION_GROUPS.server].map((p) => p.key);

export type Permission = (typeof PERMISSION_GROUPS)[keyof typeof PERMISSION_GROUPS][number]['key'];

export const PERMISSION_LABELS: Record<string, string> = Object.fromEntries(
  [...PERMISSION_GROUPS.panel, ...PERMISSION_GROUPS.server].map((p) => [p.key, p.label]),
);

export type BuiltinRoleKey = 'owner' | 'admin' | 'moderator' | 'helper' | 'viewer' | 'user';

export interface BuiltinRole {
  key: BuiltinRoleKey;
  name: string;
  description: string;
  permissions: string[];
  /** True for panel-wide roles (owner/admin). Legacy 'admin' and 'user' stay for backwards compatibility. */
  panelAdmin: boolean;
  builtin: true;
}

const SERVER_ONLY = ALL_PERMISSIONS.filter((p) => p.startsWith('server.'));

/** Moderator: runs servers day to day, but cannot delete servers or install/remove/update plugins by default. */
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

/** Helper: can help in-game and with files, but not delete servers, change versions or touch plugins. */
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

/** Viewer: read-only. Cannot send console commands or change anything. */
const VIEWER_PERMISSIONS = ['server.view', 'server.files.read', 'server.addons.view'];

export const BUILTIN_ROLES: BuiltinRole[] = [
  {
    key: 'owner',
    name: 'Owner',
    description: 'Full access to everything, including panel administration, roles and plugin install/remove.',
    permissions: [...ALL_PERMISSIONS],
    panelAdmin: true,
    builtin: true,
  },
  {
    key: 'admin',
    name: 'Admin',
    description: 'Panel administrator. Manages users, settings and security; cannot modify or delete Owner accounts.',
    permissions: [...ALL_PERMISSIONS],
    panelAdmin: true,
    builtin: true,
  },
  {
    key: 'moderator',
    name: 'Moderator',
    description: 'Runs servers: console, files, players and restarts. Cannot delete servers or install/remove plugins unless granted by a custom role.',
    permissions: MODERATOR_PERMISSIONS,
    panelAdmin: false,
    builtin: true,
  },
  {
    key: 'helper',
    name: 'Helper',
    description: 'Helps with day-to-day server tasks and players. Cannot delete servers, change versions or install/remove plugins.',
    permissions: HELPER_PERMISSIONS,
    panelAdmin: false,
    builtin: true,
  },
  {
    key: 'viewer',
    name: 'Viewer',
    description: 'Read-only access to servers, files and add-on lists. Cannot send console commands or change anything.',
    permissions: VIEWER_PERMISSIONS,
    panelAdmin: false,
    builtin: true,
  },
  {
    key: 'user',
    name: 'User (full server access)',
    description: 'Standard account: full access to your own servers only, no panel administration. Kept for older accounts.',
    permissions: SERVER_ONLY,
    panelAdmin: false,
    builtin: true,
  },
];

const BUILTIN_MAP = new Map(BUILTIN_ROLES.map((r) => [r.key, r]));

export function isBuiltinRole(key: string): key is BuiltinRoleKey {
  return BUILTIN_MAP.has(key as BuiltinRoleKey);
}

export function builtinRole(key: string): BuiltinRole | undefined {
  return BUILTIN_MAP.get(key as BuiltinRoleKey);
}

/** Owner and legacy admin are treated as panel administrators. */
export function isPanelAdminRole(key: string): boolean {
  return key === 'owner' || key === 'admin';
}

export const CUSTOM_ROLE_PREFIX = 'custom:';

export function isCustomRoleKey(key: string): boolean {
  return typeof key === 'string' && key.startsWith(CUSTOM_ROLE_PREFIX);
}

/** Removes unknown/duplicate entries and enforces the fixed permission catalog. */
export function sanitizePermissions(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(ALL_PERMISSIONS);
  return [...new Set(input.filter((p): p is string => typeof p === 'string' && allowed.has(p)))];
}

export function describePermission(key: string): string {
  return PERMISSION_LABELS[key] ?? key;
}
