import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { publicUser } from '../services/auth.js';
import type { ServerRow, UserRow } from '../types.js';
import { actorOf, clientIp, parseBody, requirePermission } from './helpers.js';

// Any built-in role key or custom role key ('custom:<id>'); validated against the roles service below.
const roleSchema = z.string().trim().min(2).max(80);

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(32),
  password: z.string().min(1).max(200),
  role: roleSchema.default('user'),
});

const updateUserSchema = z.object({
  role: roleSchema.optional(),
  password: z.string().min(1).max(200).optional(),
});

const PANEL_ADMIN_ROLES = ['owner', 'admin'];

export async function userRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  const withPerms = (u: UserRow, extra: Record<string, unknown> = {}) => ({ ...publicUser(u, ctx.roles.permissionsForUser(u)), ...extra });
  const panelAdminCount = () =>
    (ctx.db.prepare("SELECT COUNT(*) AS c FROM users WHERE role IN ('owner', 'admin')").get() as { c: number }).c;
  const assertCanManage = (actor: UserRow, target: Pick<UserRow, 'role'>, nextRole?: string) => {
    // Only an Owner may create, modify, delete or promote to Owner. Admins manage everyone else.
    if (actor.role !== 'owner' && (target.role === 'owner' || nextRole === 'owner')) {
      throw forbidden('Only an Owner can modify or create Owner accounts', 'OWNER_ONLY');
    }
  };

  app.get('/api/users', async (req) => {
    requirePermission(req, 'panel.users');
    const users = ctx.db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as UserRow[];
    const ownedCounts = ctx.db.prepare('SELECT user_id, COUNT(*) AS c FROM servers GROUP BY user_id').all() as Array<{ user_id: string; c: number }>;
    const sharedCounts = ctx.db.prepare('SELECT user_id, COUNT(*) AS c FROM server_access GROUP BY user_id').all() as Array<{ user_id: string; c: number }>;
    const ownedMap = new Map(ownedCounts.map((c) => [c.user_id, c.c]));
    const sharedMap = new Map(sharedCounts.map((c) => [c.user_id, c.c]));
    return {
      users: users.map((u) => {
        const owned = ownedMap.get(u.id) ?? 0;
        const shared = sharedMap.get(u.id) ?? 0;
        const accessible = owned + shared;
        return withPerms(u, {
          serverCount: accessible,
          accessibleServerCount: accessible,
          ownedServerCount: owned,
          sharedServerCount: shared,
          twoFactorEnabled: u.totp_enabled === 1,
        });
      }),
      roles: ctx.roles.list().map((r) => ({ key: r.key, name: r.name, builtin: r.builtin })),
    };
  });

  app.post('/api/users', async (req, reply) => {
    const admin = requirePermission(req, 'panel.users');
    const body = parseBody(createUserSchema, req.body);
    ctx.roles.validateRole(body.role);
    assertCanManage(admin, { role: 'user' }, body.role);
    const user = await ctx.auth.createUser(body.username, body.password, body.role);
    ctx.audit.log({ user: admin, action: 'user.create', details: `Created ${ctx.roles.roleLabel(body.role)} "${user.username}"`, ip: clientIp(req) });
    reply.code(201);
    return { user: withPerms(user) };
  });

  app.patch('/api/users/:id', async (req) => {
    const admin = requirePermission(req, 'panel.users');
    const targetId = (req.params as { id: string }).id;
    const target = ctx.auth.getUser(targetId);
    if (!target) throw notFound('User not found');
    const body = parseBody(updateUserSchema, req.body);
    if (body.role !== undefined) ctx.roles.validateRole(body.role);
    if (body.role && body.role !== target.role) {
      assertCanManage(admin, target, body.role);
      const wasPanelAdmin = PANEL_ADMIN_ROLES.includes(target.role);
      const staysPanelAdmin = PANEL_ADMIN_ROLES.includes(body.role);
      if (wasPanelAdmin && !staysPanelAdmin && panelAdminCount() <= 1) {
        throw conflict('At least one administrator account is required', 'LAST_ADMIN');
      }
      ctx.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, target.id);
    } else if (body.role === target.role || body.password) {
      assertCanManage(admin, target);
    }
    let passwordChanged = false;
    if (body.password) {
      await ctx.auth.setPassword(target.id, body.password);
      ctx.auth.revokeAllSessions(target.id);
      passwordChanged = true;
    }
    ctx.audit.log({
      user: admin,
      action: 'user.update',
      details: `Updated "${target.username}"${body.role ? ` role=${ctx.roles.roleLabel(body.role)}` : ''}${passwordChanged ? ' (password reset)' : ''}`,
      ip: clientIp(req),
    });
    const fresh = ctx.auth.getUser(target.id)!;
    return { user: withPerms(fresh, { twoFactorEnabled: fresh.totp_enabled === 1 }) };
  });

  app.delete('/api/users/:id', async (req) => {
    const admin = requirePermission(req, 'panel.users');
    const targetId = (req.params as { id: string }).id;
    const target = ctx.auth.getUser(targetId);
    if (!target) throw notFound('User not found');
    if (target.id === admin.id) throw badRequest('You cannot delete your own account', 'SELF_DELETE');
    assertCanManage(admin, target);
    if (PANEL_ADMIN_ROLES.includes(target.role) && panelAdminCount() <= 1) throw conflict('At least one administrator account is required', 'LAST_ADMIN');
    const servers = ctx.db.prepare('SELECT * FROM servers WHERE user_id = ?').all(target.id) as ServerRow[];
    for (const server of servers) {
      await ctx.servers.deleteServer(server, actorOf(req));
    }
    ctx.db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    ctx.audit.log({
      user: admin,
      action: 'user.delete',
      details: `Deleted user "${target.username}" and ${servers.length} server(s)`,
      ip: clientIp(req),
    });
    return { ok: true, deletedServers: servers.length };
  });
}
