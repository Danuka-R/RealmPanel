import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { forbidden } from '../errors.js';
import { PERMISSION_GROUPS, PERMISSION_LABELS } from '../permissions.js';
import { clientIp, hasPermission, parseBody, requirePermission } from './helpers.js';

const permissionsSchema = z.array(z.string().max(80)).max(120);

const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().max(300).optional().nullable(),
  permissions: permissionsSchema,
});

const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(40).optional(),
  description: z.string().max(300).optional().nullable(),
  permissions: permissionsSchema.optional(),
});

/** Custom roles built on the single permissions catalog (panel.* and server.*). */
export async function roleRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  // Permission labels/catalog for every signed-in user (needed to render permission checklists read-only).
  app.get('/api/permissions', async () => ({
    groups: PERMISSION_GROUPS,
    labels: PERMISSION_LABELS,
  }));

  app.get('/api/roles', async (req) => {
    if (!hasPermission(req, 'panel.roles') && !hasPermission(req, 'panel.users')) {
      throw forbidden('Your role does not allow viewing roles (missing permission: panel.roles)', 'PERMISSION_DENIED', { permission: 'panel.roles' });
    }
    return { roles: ctx.roles.list(), catalog: ctx.roles.catalog() };
  });

  app.post('/api/roles', async (req, reply) => {
    const actor = requirePermission(req, 'panel.roles');
    const body = parseBody(createRoleSchema, req.body);
    const role = ctx.roles.create({ name: body.name, description: body.description ?? null, permissions: body.permissions });
    ctx.audit.log({
      user: actor,
      action: 'role.create',
      details: `Created custom role "${role.name}" with ${role.permissions.length} permission(s)`,
      ip: clientIp(req),
    });
    reply.code(201);
    return { role };
  });

  app.patch('/api/roles/:rid', async (req) => {
    const actor = requirePermission(req, 'panel.roles');
    const body = parseBody(updateRoleSchema, req.body);
    const role = ctx.roles.update((req.params as { rid: string }).rid, {
      name: body.name,
      description: body.description,
      permissions: body.permissions,
    });
    ctx.audit.log({
      user: actor,
      action: 'role.update',
      details: `Updated custom role "${role.name}" (${role.permissions.length} permission(s))`,
      ip: clientIp(req),
    });
    return { role };
  });

  app.delete('/api/roles/:rid', async (req) => {
    const actor = requirePermission(req, 'panel.roles');
    const id = (req.params as { rid: string }).rid;
    const existing = ctx.roles.getCustomById(id);
    ctx.roles.remove(id);
    ctx.audit.log({ user: actor, action: 'role.delete', details: `Deleted custom role "${existing?.name ?? id}"`, ip: clientIp(req) });
    return { ok: true };
  });
}
