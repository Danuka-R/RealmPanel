import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict, notFound } from '../errors.js';
import { CUSTOM_ROLE_PREFIX } from '../permissions.js';
import type { AppContext } from '../context.js';
import type { BackupActor } from '../services/backups.js';
import type { ServerAccessRow, ServerRow, UserRow } from '../types.js';
import { newId, nowIso } from '../util.js';
import { actorOf, clientIp, currentUser, getOwnedServer, parseBody, requireServerOwner } from './helpers.js';

/** Loads a server owned by the signed-in user plus an audit actor for it. */
export function getOwnedServerActions(ctx: AppContext, req: FastifyRequest): { server: ServerRow; actor: BackupActor } {
  const server = getOwnedServer(ctx, req);
  return { server, actor: actorOf(req) };
}

const SHAREABLE_BUILTINS = new Set(['moderator', 'helper', 'viewer']);

const grantSchema = z
  .object({
    userId: z.string().trim().min(1).max(100).optional(),
    username: z.string().trim().min(1).max(64).optional(),
    role: z.string().trim().min(2).max(80),
  })
  .refine((v) => Boolean(v.userId || v.username), { message: 'Choose a panel user to share this server with', path: ['userId'] });

const updateSchema = z.object({
  role: z.string().trim().min(2).max(80),
});

type AccessEntry = {
  id: string | null;
  userId: string;
  username: string;
  role: string;
  roleLabel: string;
  isOwner: boolean;
  removable: boolean;
  permissions: string[];
  createdAt: string | null;
  updatedAt: string | null;
};

function validateShareRole(ctx: AppContext, role: string): string {
  const clean = String(role ?? '').trim();
  const lower = clean.toLowerCase();
  if (SHAREABLE_BUILTINS.has(lower)) return lower;
  if (clean.startsWith(CUSTOM_ROLE_PREFIX) && ctx.roles.roleExists(clean)) return clean;
  if (ctx.roles.roleExists(clean)) {
    throw badRequest('That role cannot be granted on a server. Choose Moderator, Helper, Viewer or a custom server role.', 'INVALID_SHARE_ROLE');
  }
  throw badRequest(`Unknown role "${clean.slice(0, 40)}". Choose Moderator, Helper, Viewer or a custom role.`, 'INVALID_ROLE');
}

function grantEntry(ctx: AppContext, grant: ServerAccessRow, username: string): AccessEntry {
  return {
    id: grant.id,
    userId: grant.user_id,
    username,
    role: grant.role,
    roleLabel: ctx.roles.roleLabel(grant.role),
    isOwner: false,
    removable: true,
    permissions: ctx.roles.permissionsForRole(grant.role),
    createdAt: grant.created_at,
    updatedAt: grant.updated_at,
  };
}

function listGrants(ctx: AppContext, serverId: string): Array<ServerAccessRow & { username: string }> {
  return ctx.db
    .prepare(
      `SELECT sa.*, u.username FROM server_access sa
       JOIN users u ON u.id = sa.user_id
       WHERE sa.server_id = ? ORDER BY sa.created_at ASC, u.username COLLATE NOCASE ASC`,
    )
    .all(serverId) as Array<ServerAccessRow & { username: string }>;
}

function findGrant(ctx: AppContext, serverId: string, userId: string): (ServerAccessRow & { username: string }) | undefined {
  return ctx.db
    .prepare(
      `SELECT sa.*, u.username FROM server_access sa
       JOIN users u ON u.id = sa.user_id
       WHERE sa.server_id = ? AND sa.user_id = ?`,
    )
    .get(serverId, userId) as (ServerAccessRow & { username: string }) | undefined;
}

function ownerEntry(ctx: AppContext, server: ServerRow): AccessEntry {
  const owner = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(server.user_id) as UserRow | undefined;
  const role = owner?.role ?? 'owner';
  return {
    id: null,
    userId: server.user_id,
    username: owner?.username ?? 'owner',
    role,
    roleLabel: ctx.roles.roleLabel(role),
    isOwner: true,
    removable: false,
    permissions: ctx.roles.permissionsForUser({ role }),
    createdAt: null,
    updatedAt: null,
  };
}

/** Per-server access sharing. Only the server owner can list or change grants. */
export async function serverAccessRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  app.get('/api/servers/:id/access', async (req) => {
    const server = requireServerOwner(ctx, req);
    const owner = ownerEntry(ctx, server);
    const access: AccessEntry[] = [owner, ...listGrants(ctx, server.id).map((g) => grantEntry(ctx, g, g.username))];
    const accessIds = new Set(access.map((a) => a.userId));
    const users = (ctx.db.prepare('SELECT * FROM users ORDER BY username COLLATE NOCASE ASC').all() as UserRow[]).map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role,
      roleLabel: ctx.roles.roleLabel(u.role),
      isOwner: u.id === server.user_id,
      hasAccess: accessIds.has(u.id),
    }));
    const roles = ctx.roles
      .list()
      .filter((r) => r.key === 'moderator' || r.key === 'helper' || r.key === 'viewer' || !r.builtin)
      .map((r) => ({ key: r.key, name: r.name, builtin: r.builtin, description: r.description, permissions: r.permissions }));
    return {
      owner: { id: owner.userId, username: owner.username, role: owner.role, roleLabel: owner.roleLabel },
      access,
      entries: access,
      users,
      roles,
    };
  });

  app.post('/api/servers/:id/access', async (req, reply) => {
    const server = requireServerOwner(ctx, req);
    const actor = currentUser(req);
    const body = parseBody(grantSchema, req.body);
    const target = body.userId
      ? ctx.auth.getUser(body.userId)
      : (ctx.db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(body.username!) as UserRow | undefined);
    if (!target) throw notFound('User not found');
    if (target.id === server.user_id) {
      throw badRequest('The server owner already has full access to this server', 'OWNER_PROTECTED');
    }
    const role = validateShareRole(ctx, body.role);
    const existing = findGrant(ctx, server.id, target.id);
    if (existing) throw conflict(`"${target.username}" already has access to this server. Change their role instead.`, 'ACCESS_EXISTS');
    const id = newId();
    const now = nowIso(ctx.now());
    ctx.db
      .prepare('INSERT INTO server_access (id, server_id, user_id, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, server.id, target.id, role, actor.id, now, now);
    const grant = findGrant(ctx, server.id, target.id)!;
    const entry = grantEntry(ctx, grant, grant.username);
    ctx.audit.log({
      user: actor,
      action: 'access.grant',
      server,
      details: `Granted ${ctx.roles.roleLabel(role)} access to "${target.username}"`,
      ip: clientIp(req),
    });
    reply.code(201);
    return { access: entry, entry, grant: entry };
  });

  app.patch('/api/servers/:id/access/:userId', async (req) => {
    const server = requireServerOwner(ctx, req);
    const actor = currentUser(req);
    const targetId = (req.params as { userId: string }).userId;
    if (targetId === server.user_id) {
      throw badRequest('The server owner cannot be removed or have their access changed', 'OWNER_PROTECTED');
    }
    const body = parseBody(updateSchema, req.body);
    const existing = findGrant(ctx, server.id, targetId);
    if (!existing) throw notFound('Access grant not found');
    const role = validateShareRole(ctx, body.role);
    const now = nowIso(ctx.now());
    ctx.db.prepare('UPDATE server_access SET role = ?, updated_at = ? WHERE id = ?').run(role, now, existing.id);
    const grant = findGrant(ctx, server.id, targetId)!;
    const entry = grantEntry(ctx, grant, grant.username);
    const changed = existing.role !== role;
    ctx.audit.log({
      user: actor,
      action: 'access.update',
      server,
      details: changed
        ? `Changed access for "${existing.username}" from ${ctx.roles.roleLabel(existing.role)} to ${ctx.roles.roleLabel(role)}`
        : `Confirmed access for "${existing.username}" as ${ctx.roles.roleLabel(role)}`,
      ip: clientIp(req),
    });
    return { access: entry, entry, grant: entry };
  });

  app.delete('/api/servers/:id/access/:userId', async (req) => {
    const server = requireServerOwner(ctx, req);
    const actor = currentUser(req);
    const targetId = (req.params as { userId: string }).userId;
    if (targetId === server.user_id) {
      throw badRequest('The server owner cannot be removed from this server', 'OWNER_PROTECTED');
    }
    const existing = findGrant(ctx, server.id, targetId);
    if (!existing) throw notFound('Access grant not found');
    ctx.db.prepare('DELETE FROM server_access WHERE id = ?').run(existing.id);
    ctx.audit.log({
      user: actor,
      action: 'access.revoke',
      server,
      details: `Removed ${ctx.roles.roleLabel(existing.role)} access from "${existing.username}"`,
      ip: clientIp(req),
    });
    return { ok: true };
  });
}
