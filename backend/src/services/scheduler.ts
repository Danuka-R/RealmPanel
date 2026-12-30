import type { AppContext } from '../context.js';
import type { ServerRow, TaskRow } from '../types.js';
import { nowIso } from '../util.js';

export type TaskScheduleKind = 'daily' | 'interval';

/** Computes the next run time after `from`. */
export function computeNextRun(kind: TaskScheduleKind, atTime: string | null, intervalMinutes: number | null, from: Date): Date {
  if (kind === 'interval') {
    const minutes = Math.min(Math.max(Number(intervalMinutes) || 60, 1), 10080);
    return new Date(from.getTime() + minutes * 60 * 1000);
  }
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(atTime || '');
  if (!m) throw new Error('Invalid time');
  const next = new Date(from.getTime());
  next.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

export function isValidTime(atTime: unknown): atTime is string {
  return typeof atTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(atTime);
}

/** Runs scheduled restarts, scheduled console commands and daily backups. */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly runningBackups = new Set<string>();

  constructor(private readonly ctx: AppContext, private readonly tickMs = 15000) {}

  start(): void {
    if (this.timer) return;
    this.initBackupSchedules();
    this.timer = setInterval(() => {
      void this.tick().catch((err) => this.ctx.log?.warn?.({ err }, 'Scheduler tick failed'));
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Sets the first automatic backup time for servers that do not have one yet. */
  initBackupSchedules(): void {
    const rows = this.ctx.db
      .prepare("SELECT * FROM servers WHERE install_state = 'ready' AND auto_backup_enabled = 1 AND next_auto_backup_at IS NULL")
      .all() as ServerRow[];
    for (const s of rows) {
      const next = computeNextRun('daily', s.auto_backup_time, null, this.ctx.now());
      this.ctx.db.prepare('UPDATE servers SET next_auto_backup_at = ? WHERE id = ?').run(next.toISOString(), s.id);
    }
  }

  /** Runs everything that is due right now. Safe to call manually (used by tests). */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.ctx.now();
      await this.runTasks(now);
      await this.runBackups(now);
    } finally {
      this.ticking = false;
    }
  }

  private async runTasks(now: Date): Promise<void> {
    const tasks = this.ctx.db
      .prepare('SELECT * FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL')
      .all() as TaskRow[];
    for (const task of tasks) {
      if (!task.next_run_at || Date.parse(task.next_run_at) > now.getTime()) continue;
      const server = this.ctx.servers.getServerRow(task.server_id);
      if (!server) {
        this.ctx.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(task.id);
        continue;
      }
      // Advance first so a failing task can never loop forever.
      const next = computeNextRun(task.schedule_kind, task.at_time, task.interval_minutes, now);
      this.ctx.db.prepare('UPDATE scheduled_tasks SET last_run_at = ?, next_run_at = ? WHERE id = ?').run(nowIso(now), next.toISOString(), task.id);
      if (server.install_state !== 'ready') continue;
      try {
        if (task.type === 'restart') {
          await this.ctx.servers.restart(server);
          this.ctx.audit.log({ action: 'task.restart', server, details: `Scheduled restart (task ${task.id})` });
        } else if (task.type === 'command' && task.command) {
          const status = await this.ctx.servers.getStatus(server, { sample: false });
          if (status.containerState === 'running') {
            await this.ctx.servers.sendCommand(server, task.command, undefined, false);
            this.ctx.audit.log({ action: 'task.command', server, details: `Ran scheduled command: ${task.command}` });
          }
        }
      } catch (err) {
        this.ctx.audit.log({ action: 'task.failed', server, details: `${task.type} task failed: ${(err as Error).message}`.slice(0, 400) });
      }
    }
  }

  private async runBackups(now: Date): Promise<void> {
    const servers = this.ctx.db
      .prepare("SELECT * FROM servers WHERE install_state = 'ready' AND auto_backup_enabled = 1")
      .all() as ServerRow[];
    for (const server of servers) {
      if (this.runningBackups.has(server.id)) continue;
      if (!server.next_auto_backup_at) {
        const next = computeNextRun('daily', server.auto_backup_time, null, now);
        this.ctx.db.prepare('UPDATE servers SET next_auto_backup_at = ? WHERE id = ?').run(next.toISOString(), server.id);
        continue;
      }
      if (Date.parse(server.next_auto_backup_at) > now.getTime()) continue;
      const next = computeNextRun('daily', server.auto_backup_time, null, now);
      this.ctx.db.prepare('UPDATE servers SET next_auto_backup_at = ? WHERE id = ?').run(next.toISOString(), server.id);
      this.runningBackups.add(server.id);
      void this.ctx.backups
        .create(server, 'auto', { note: 'Scheduled automatic backup' })
        .catch((err) => {
          this.ctx.audit.log({ action: 'backup.auto_failed', server, details: (err as Error).message.slice(0, 400) });
        })
        .finally(() => {
          this.runningBackups.delete(server.id);
        });
    }
  }
}
