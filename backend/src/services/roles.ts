import { badRequest, conflict, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import type { CustomRoleRow, UserRow } from '../types.js';
import {
  ALL_PERMISSIONS,
  BUILTIN_ROLES,
  CUSTOM_ROLE_PREFIX,
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  builtinRole,
  isBuiltinRole,
  isCustomRoleKey,
  isPanelAdminRole,
  sanitizePermissions,
} from '../permissions.js';
import { newId, nowIso } from '../util.js';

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

/** Roles and permissions: the single source of truth used by every route and UI. */
export class RoleService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  customRows(): CustomRoleRow[] {
    return this.db.prepare('SELECT * FROM roles ORDER BY name COLLATE NOCASE ASC').all() as CustomRoleRow[];
  }

  getCustomByKey(key: string): CustomRoleRow | undefined {
    return this.db.prepare('SELECT * FROM roles WHERE key = ?').get(key) as CustomRoleRow | undefined;
  }

  getCustomById(id: string): CustomRoleRow | undefined {
    return this.db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as CustomRoleRow | undefined;
  }

  /** Permission keys for any stored role value. Unknown roles get no permissions (fail closed). */
  permissionsForRole(role: string | null | undefined): string[] {
    if (!role) return [];
    const builtin = builtinRole(role);
    if (builtin) return [...builtin.permissions];
    if (isCustomRoleKey(role)) {
      const row = this.getCustomByKey(role);
      if (!row) return [];
      try {
        return sanitizePermissions(JSON.parse(row.permissions));
      } catch {
        return [];
      }
    }
    return [];
  }

  permissionsForUser(user: Pick<UserRow, 'role'>): string[] {
    return this.permissionsForRole(user.role);
  }

  hasPermission(user: Pick<UserRow, 'role'>, permission: string): boolean {
    return this.permissionsForRole(user.role).includes(permission);
  }

  isPanelAdmin(user: Pick<UserRow, 'role'>): boolean {
    return isPanelAdminRole(user.role) || this.hasPermission(user, 'panel.settings');
  }

  roleExists(role: string): boolean {
    if (isBuiltinRole(role)) return true;
    return isCustomRoleKey(role) && Boolean(this.getCustomByKey(role));
  }

  roleLabel(role: string): string {
    const builtin = builtinRole(role);
    if (builtin) return builtin.name;
    const custom = this.getCustomByKey(role);
    return custom?.name ?? role;
  }

  validateRole(role: string): string {
    if (!this.roleExists(role)) throw badRequest(`Unknown role "${String(role).slice(0, 40)}". Choose a built-in role or create a custom role first.`, 'INVALID_ROLE');
    return role;
  }

  list(): RoleView[] {
    const counts = this.db.prepare('SELECT role, COUNT(*) AS c FROM users GROUP BY role').all() as Array<{ role: string; c: number }>;
    const countMap = new Map(counts.map((c) => [c.role, c.c]));
    const builtin: RoleView[] = BUILTIN_ROLES.map((r) => ({
      id: r.key,
      key: r.key,
      name: r.name,
      description: r.description,
      permissions: [...r.permissions],
      builtin: true,
      panelAdmin: r.panelAdmin,
      userCount: countMap.get(r.key) ?? 0,
      createdAt: null,
      updatedAt: null,
    }));
    const custom: RoleView[] = this.customRows().map((r) => this.view(r, countMap.get(r.key) ?? 0));
    return [...builtin, ...custom];
  }

  private view(row: CustomRoleRow, userCount?: number): RoleView {
    const count =
      userCount ?? (this.db.prepare('SELECT COUNT(*) AS c FROM users WHERE role = ?').get(row.key) as { c: number }).c;
    let permissions: string[] = [];
    try {
      permissions = sanitizePermissions(JSON.parse(row.permissions));
    } catch {
      permissions = [];
    }
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      permissions,
      builtin: false,
      panelAdmin: false,
      userCount: count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  catalog() {
    return { groups: PERMISSION_GROUPS, roles: BUILTIN_ROLES, allPermissions: ALL_PERMISSIONS, labels: PERMISSION_LABELS };
  }

  create(input: { name: string; description?: string | null; permissions: string[] }): RoleView {
    const name = String(input.name ?? '').trim();
    if (name.length < 2 || name.length > 40) throw badRequest('Role name must be 2-40 characters');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) throw badRequest('Role name contains invalid characters');
    if (BUILTIN_ROLES.some((r) => r.name.toLowerCase() === name.toLowerCase()) || this.customRows().some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      throw conflict('A role with that name already exists', 'ROLE_NAME_TAKEN');
    }
    const permissions = sanitizePermissions(input.permissions);
    if (!permissions.length) throw badRequest('Pick at least one permission for the custom role');
    const id = newId();
    const now = nowIso(this.ctx.now());
    this.db
      .prepare('INSERT INTO roles (id, key, name, description, permissions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, `${CUSTOM_ROLE_PREFIX}${id}`, name, input.description?.trim().slice(0, 300) || null, JSON.stringify(permissions), now, now);
    return this.view(this.getCustomById(id)!);
  }

  update(id: string, input: { name?: string; description?: string | null; permissions?: string[] }): RoleView {
    const row = this.getCustomById(id);
    if (!row) throw notFound('Custom role not found. Built-in roles cannot be edited.');
    let name = row.name;
    if (input.name !== undefined) {
      const next = String(input.name).trim();
      if (next.length < 2 || next.length > 40) throw badRequest('Role name must be 2-40 characters');
      if (this.customRows().some((r) => r.id !== row.id && r.name.toLowerCase() === next.toLowerCase())) {
        throw conflict('A role with that name already exists', 'ROLE_NAME_TAKEN');
      }
      name = next;
    }
    let permissions = row.permissions;
    if (input.permissions !== undefined) {
      const clean = sanitizePermissions(input.permissions);
      if (!clean.length) throw badRequest('Pick at least one permission for the custom role');
      permissions = JSON.stringify(clean);
    }
    const description = input.description === undefined ? row.description : input.description?.trim().slice(0, 300) || null;
    this.db
      .prepare('UPDATE roles SET name = ?, description = ?, permissions = ?, updated_at = ? WHERE id = ?')
      .run(name, description, permissions, nowIso(this.ctx.now()), row.id);
    return this.view(this.getCustomById(row.id)!);
  }

  remove(id: string): void {
    const row = this.getCustomById(id);
    if (!row) throw notFound('Custom role not found. Built-in roles cannot be deleted.');
    const inUse = (this.db.prepare('SELECT COUNT(*) AS c FROM users WHERE role = ?').get(row.key) as { c: number }).c;
    const shared = (this.db.prepare('SELECT COUNT(*) AS c FROM server_access WHERE role = ?').get(row.key) as { c: number }).c;
    if (inUse > 0 || shared > 0) {
      const parts = [inUse > 0 ? `${inUse} user(s)` : null, shared > 0 ? `${shared} shared server access grant(s)` : null].filter(Boolean).join(' and ');
      throw conflict(`This role is still assigned to ${parts}. Move them to another role first.`, 'ROLE_IN_USE');
    }
    this.db.prepare('DELETE FROM roles WHERE id = ?').run(row.id);
  }
}
