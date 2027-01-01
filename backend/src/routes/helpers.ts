import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden, notFound, unauthorized } from '../errors.js';
import type { AppContext } from '../context.js';
import type { BackupActor } from '../services/backups.js';
import type { ServerRow, ServerStatus, UserRow } from '../types.js';
import { TYPE_LABELS, versionDisplay } from '../minecraft/versions.js';
import { isPanelAdminRole, type Permission } from '../permissions.js';

export function clientIp(req: FastifyRequest): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

/** Public origin of the panel as seen by the browser (honours reverse-proxy headers). */
export function originOf(req: FastifyRequest): string {
  const h = req.headers;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  const proto = first(h['x-forwarded-proto']) || req.protocol || 'http';
  const host = first(h['x-forwarded-host']) || h.host || `localhost:${req.socket.localPort ?? 3001}`;
  return `${proto}://${host}`;
}

export function currentUser(req: FastifyRequest): UserRow {
  if (!req.user) throw unauthorized();
  return req.user;
}

/** Permission keys of the signed-in user (computed once per request in app.ts). */
export function permissionsOf(req: FastifyRequest): string[] {
  if (Array.isArray(req.permissions)) return req.permissions;
  const ctx = req.server.ctx;
  const user = currentUser(req);
  const perms = ctx.roles.permissionsForUser(user);
  req.permissions = perms;
  return perms;
}

export function hasPermission(req: FastifyRequest, permission: Permission | string): boolean {
  return permissionsOf(req).includes(permission);
}

/** Throws 403 unless the signed-in user has the given permission. */
export function requirePermission(req: FastifyRequest, permission: Permission | string): UserRow {
  const user = currentUser(req);
  if (!hasPermission(req, permission)) {
    throw forbidden(`Your role does not allow this action (missing permission: ${permission})`, 'PERMISSION_DENIED', { permission });
  }
  return user;
}

/** Panel administrator area: Owner/Admin or a custom role with panel permissions. */
export function requireAdmin(req: FastifyRequest): UserRow {
  const user = currentUser(req);
  const ctx = req.server.ctx;
  if (!ctx.roles.isPanelAdmin(user)) {
    throw forbidden('Administrator access is required', 'PERMISSION_DENIED');
  }
  return user;
}

/** Strictly Owner or Admin (custom roles with panel permissions are refused). */
export function requireOwnerOrAdmin(req: FastifyRequest): UserRow {
  const user = currentUser(req);
  if (!isPanelAdminRole(user.role)) {
    throw forbidden('Only an Owner or Admin can manage this setting', 'OWNER_ADMIN_ONLY');
  }
  return user;
}

export function actorOf(req: FastifyRequest): BackupActor {
  const user = currentUser(req);
  return { user: { id: user.id, username: user.username }, ip: clientIp(req) };
}

/** Loads a server owned by the signed-in user. Other users' servers are reported as 404. */
export function getOwnedServer(ctx: AppContext, req: FastifyRequest): ServerRow {
  const id = (req.params as { id?: string }).id ?? '';
  const user = currentUser(req);
  const row = ctx.db.prepare('SELECT * FROM servers WHERE id = ? AND user_id = ?').get(id, user.id) as ServerRow | undefined;
  if (!row) throw notFound('Server not found');
  return row;
}

/**
 * Loads an owned server and checks one permission of the signed-in role.
 * Order matters: 404 for servers the user does not own (no information leak), then 403 for a missing permission.
 */
export function requireServerPermission(ctx: AppContext, req: FastifyRequest, permission: Permission | string): ServerRow {
  const server = getOwnedServer(ctx, req);
  requirePermission(req, permission);
  return server;
}

export function parseBody<T>(schema: z.ZodType<T>, data: unknown): T {
  const res = schema.safeParse(data);
  if (!res.success) {
    const issues = res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    throw badRequest(first ? `${first.path || 'input'}: ${first.message}` : 'Invalid input', 'VALIDATION_ERROR', issues);
  }
  return res.data;
}

/** Parses query string values with a zod schema (all values arrive as strings). */
export function parseQuery<T>(schema: z.ZodType<T>, data: unknown): T {
  return parseBody(schema, data);
}

export function serializeServer(ctx: AppContext, server: ServerRow, status: ServerStatus) {
  return {
    id: server.id,
    name: server.name,
    type: server.type,
    typeLabel: TYPE_LABELS[server.type],
    mcVersion: server.mc_version,
    loaderVersion: server.loader_version,
    versionLabel: versionDisplay(server),
    javaVersion: server.java_version,
    ramMb: server.ram_mb,
    port: server.port,
    maxPlayers: server.max_players,
    motd: server.motd,
    onlineMode: server.online_mode === 1,
    difficulty: server.difficulty,
    gamemode: server.gamemode,
    worldType: server.world_type,
    flatLayers: server.flat_layers,
    launchMode: server.launch_mode,
    addonKind: server.addon_kind,
    installState: server.install_state,
    installProgress: server.install_progress,
    installError: server.install_error,
    autoBackupEnabled: server.auto_backup_enabled === 1,
    autoBackupTime: server.auto_backup_time,
    autoBackupRetention: server.auto_backup_retention,
    nextAutoBackupAt: server.next_auto_backup_at,
    driveBackupEnabled: server.drive_backup_enabled === 1,
    driveRetention: server.drive_retention,
    previousVersion: server.previous_version,
    createdAt: server.created_at,
    updatedAt: server.updated_at,
    // ---- phase 2 settings (safe to expose: secrets are never returned, only whether they are set) ----
    worldSeed: server.world_seed ?? null,
    worldTemplate: server.world_template ?? null,
    aikarFlags: server.aikar_flags === 1,
    customJvmArgs: server.custom_jvm_args ?? null,
    motdIcon: server.motd_icon ?? null,
    discordWebhookConfigured: Boolean(server.discord_webhook),
    alertCrash: server.alert_crash === 1,
    alertJoin: server.alert_join === 1,
    alertSecurity: server.alert_security === 1,
    crashRestartEnabled: server.crash_restart_enabled === 1,
    crashRestartMax: server.crash_restart_max ?? 3,
    crashRestartWindowMin: server.crash_restart_window_min ?? 10,
    antiBotEnabled: server.anti_bot_enabled === 1,
    antiBotMaxJoinsPerMinute: server.anti_bot_max_joins_per_minute ?? 8,
    antiBotMinPlaytimeSec: server.anti_bot_min_playtime_sec ?? 30,
    antiBotWhitelistOnly: server.anti_bot_whitelist_only === 1,
    proxyMode: server.proxy_mode ?? 'none',
    proxySecretConfigured: Boolean(server.proxy_secret),
    lockdownMode: server.lockdown_mode === 1,
    whitelistEnforced: server.whitelist_enforced === 1,
    maxConnectionsPerIp: server.max_connections_per_ip ?? 0,
    connectionThrottleMs: server.connection_throttle_ms ?? 0,
    encryptBackups: server.encrypt_backups === 1,
    status,
  };
}

/** Very small helper to run an async task without blocking the HTTP response. */
export function fireAndForget(promise: Promise<unknown>, onError?: (err: unknown) => void): void {
  promise.catch((err) => onError?.(err));
}
