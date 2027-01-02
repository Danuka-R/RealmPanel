import type { AuditRow, ServerRow } from '../types.js';
import type { AppContext } from '../context.js';
import { nowIso } from '../util.js';

export interface AuditInput {
  user?: { id: string; username: string } | null;
  action: string;
  server?: Pick<ServerRow, 'id' | 'name'> | null;
  serverId?: string | null;
  serverName?: string | null;
  details?: string | null;
  ip?: string | null;
}

export interface AuditListOptions {
  limit?: number;
  offset?: number;
  action?: string | null;
}

/** Append-only audit trail of who did what and when. Never throws into request handlers. */
export class AuditService {
  constructor(private readonly ctx: AppContext) {}

  log(input: AuditInput): void {
    try {
      const details = input.details ? input.details.slice(0, 1000) : null;
      this.ctx.db
        .prepare(
          `INSERT INTO audit_log (user_id, username, action, server_id, server_name, details, ip, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.user?.id ?? null,
          input.user?.username ?? null,
          input.action,
          input.server?.id ?? input.serverId ?? null,
          input.server?.name ?? input.serverName ?? null,
          details,
          input.ip ?? null,
          nowIso(this.ctx.now()),
        );
    } catch (err) {
      this.ctx.log?.warn?.({ err }, 'Failed to write audit log entry');
    }
  }

  list(opts: AuditListOptions = {}): { entries: AuditRow[]; total: number; limit: number; offset: number } {
    const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts.offset) || 0, 0);
    const where = opts.action ? 'WHERE action LIKE ?' : '';
    const params = opts.action ? [`${opts.action}%`] : [];
    const total = (this.ctx.db.prepare(`SELECT COUNT(*) AS c FROM audit_log ${where}`).get(...params) as { c: number }).c;
    const entries = this.ctx.db
      .prepare(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as AuditRow[];
    return { entries, total, limit, offset };
  }
}

/** List of audit actions shown as filters in the UI. */
export const AUDIT_ACTION_GROUPS = [
  'auth',
  'setup',
  'user',
  'server',
  'file',
  'addon',
  'backup',
  'task',
  'drive',
  'settings',
  'player',
  'role',
  'access',
  'security',
  'system',
];
