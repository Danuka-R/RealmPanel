import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  username TEXT NOT NULL,
  success INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_time ON login_attempts(created_at);

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  mc_version TEXT NOT NULL,
  loader_version TEXT,
  java_version INTEGER NOT NULL,
  ram_mb INTEGER NOT NULL,
  port INTEGER NOT NULL UNIQUE,
  max_players INTEGER NOT NULL DEFAULT 20,
  motd TEXT NOT NULL DEFAULT '',
  online_mode INTEGER NOT NULL DEFAULT 1,
  difficulty TEXT NOT NULL DEFAULT 'normal',
  gamemode TEXT NOT NULL DEFAULT 'survival',
  world_type TEXT NOT NULL DEFAULT 'normal',
  flat_layers TEXT,
  launch_mode TEXT NOT NULL DEFAULT 'jar',
  jar_file TEXT,
  args_file TEXT,
  container_id TEXT,
  install_state TEXT NOT NULL DEFAULT 'installing',
  install_progress TEXT,
  install_error TEXT,
  addon_kind TEXT,
  auto_backup_enabled INTEGER NOT NULL DEFAULT 1,
  auto_backup_time TEXT NOT NULL DEFAULT '04:00',
  auto_backup_retention INTEGER NOT NULL DEFAULT 7,
  next_auto_backup_at TEXT,
  drive_backup_enabled INTEGER NOT NULL DEFAULT 0,
  drive_retention INTEGER NOT NULL DEFAULT 5,
  previous_version TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  note TEXT,
  local_present INTEGER NOT NULL DEFAULT 1,
  drive_file_id TEXT,
  drive_uploaded_at TEXT,
  drive_size INTEGER
);
CREATE INDEX IF NOT EXISTS idx_backups_server ON backups(server_id);

CREATE TABLE IF NOT EXISTS addons (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  project_id TEXT,
  project_title TEXT,
  project_icon TEXT,
  project_slug TEXT,
  version_id TEXT,
  version_number TEXT,
  filename TEXT NOT NULL,
  source TEXT NOT NULL,
  sha512 TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  installed_at TEXT NOT NULL,
  version_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_addons_server ON addons(server_id);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  command TEXT,
  schedule_kind TEXT NOT NULL,
  at_time TEXT,
  interval_minutes INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_server ON scheduled_tasks(server_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  username TEXT,
  action TEXT NOT NULL,
  server_id TEXT,
  server_name TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(created_at);
`;

/** Phase-2 tables. Created idempotently on every start. */
const PHASE2_SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  permissions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS player_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  player TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_history_server ON player_history(server_id, id);
CREATE INDEX IF NOT EXISTS idx_player_history_player ON player_history(player);

CREATE TABLE IF NOT EXISTS player_mutes (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  player TEXT NOT NULL COLLATE NOCASE,
  reason TEXT,
  until TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(server_id, player)
);

CREATE TABLE IF NOT EXISTS panel_blacklist (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  value TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('player','ip')),
  reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, value, kind)
);

CREATE TABLE IF NOT EXISTS tps_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  tps REAL,
  mspt REAL,
  players INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tps_server ON tps_samples(server_id, id);

CREATE TABLE IF NOT EXISTS plugin_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  addon_id TEXT,
  filename TEXT NOT NULL,
  project_title TEXT,
  project_id TEXT,
  version_number TEXT,
  sha512 TEXT,
  verified INTEGER,
  action TEXT NOT NULL,
  actor TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plugin_history_server ON plugin_history(server_id, id);

CREATE TABLE IF NOT EXISTS world_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  world_type TEXT NOT NULL DEFAULT 'normal',
  flat_layers TEXT,
  seed TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_world_templates_user ON world_templates(user_id);

CREATE TABLE IF NOT EXISTS blocked_ips (
  ip TEXT PRIMARY KEY,
  reason TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ip TEXT,
  user_id TEXT,
  username TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_events_time ON security_events(created_at);

CREATE TABLE IF NOT EXISTS server_access (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(server_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_server_access_server ON server_access(server_id);
CREATE INDEX IF NOT EXISTS idx_server_access_user ON server_access(user_id);
`;

function tableSql(db: DB, table: string): string | null {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined;
  return row?.sql ?? null;
}

function ensureColumn(db: DB, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

/** Older databases have a CHECK constraint on users.role that only allows admin/user. Rebuild that table once. */
function migrateUsersRoleConstraint(db: DB): void {
  const sql = tableSql(db, 'users') ?? '';
  if (!/CHECK\s*\(\s*role\s+IN/i.test(sql)) return;
  db.pragma('foreign_keys = OFF');
  try {
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );
        INSERT INTO users_new (id, username, password_hash, role, created_at, last_login_at)
          SELECT id, username, password_hash, role, created_at, last_login_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
    });
    tx();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function runMigrations(db: DB): void {
  migrateUsersRoleConstraint(db);
  db.exec(PHASE2_SCHEMA);

  // users: two-factor authentication + timestamps
  ensureColumn(db, 'users', 'totp_secret', 'TEXT');
  ensureColumn(db, 'users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'users', 'totp_pending_secret', 'TEXT');
  ensureColumn(db, 'users', 'totp_recovery', 'TEXT');
  ensureColumn(db, 'users', 'totp_last_used_step', 'INTEGER');

  // servers: world tools, performance, alerts, security
  ensureColumn(db, 'servers', 'world_seed', 'TEXT');
  ensureColumn(db, 'servers', 'world_template', 'TEXT');
  ensureColumn(db, 'servers', 'aikar_flags', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'custom_jvm_args', 'TEXT');
  ensureColumn(db, 'servers', 'motd_icon', 'TEXT');
  ensureColumn(db, 'servers', 'discord_webhook', 'TEXT');
  ensureColumn(db, 'servers', 'alert_crash', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'servers', 'alert_join', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'alert_security', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'servers', 'crash_restart_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'crash_restart_max', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn(db, 'servers', 'crash_restart_window_min', 'INTEGER NOT NULL DEFAULT 10');
  ensureColumn(db, 'servers', 'anti_bot_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'anti_bot_max_joins_per_minute', 'INTEGER NOT NULL DEFAULT 8');
  ensureColumn(db, 'servers', 'anti_bot_min_playtime_sec', 'INTEGER NOT NULL DEFAULT 30');
  ensureColumn(db, 'servers', 'anti_bot_whitelist_only', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'proxy_mode', "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, 'servers', 'proxy_secret', 'TEXT');
  ensureColumn(db, 'servers', 'lockdown_mode', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'whitelist_enforced', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'max_connections_per_ip', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'connection_throttle_ms', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'encrypt_backups', 'INTEGER NOT NULL DEFAULT 0');

  // backups: encrypted at rest
  ensureColumn(db, 'backups', 'encrypted', 'INTEGER NOT NULL DEFAULT 0');

  // panel blacklist is scoped to the account that created it (shared across all of that user's servers)
  ensureColumn(db, 'panel_blacklist', 'user_id', 'TEXT');

  // addons: timestamps for change history
  ensureColumn(db, 'addons', 'created_at', 'TEXT');
  ensureColumn(db, 'addons', 'updated_at', 'TEXT');
  db.exec('UPDATE addons SET created_at = installed_at WHERE created_at IS NULL');
  db.exec('UPDATE addons SET updated_at = installed_at WHERE updated_at IS NULL');
}

export interface PromotedOwner {
  id: string;
  username: string;
  created_at: string;
}

/**
 * Safe startup migration for databases created before setup assigned the Owner role.
 * If an Owner already exists this does nothing. Otherwise the earliest-created Admin is
 * promoted to Owner. Never demotes anyone, never creates users and is idempotent.
 */
export function promoteEarliestAdminToOwner(db: DB): PromotedOwner | null {
  return db.transaction((): PromotedOwner | null => {
    const owner = db.prepare("SELECT id FROM users WHERE role = 'owner' LIMIT 1").get();
    if (owner) return null;
    const admin = db
      .prepare("SELECT id, username, created_at FROM users WHERE role = 'admin' ORDER BY created_at ASC, rowid ASC LIMIT 1")
      .get() as PromotedOwner | undefined;
    if (!admin) return null;
    const result = db.prepare("UPDATE users SET role = 'owner' WHERE id = ? AND role = 'admin'").run(admin.id);
    return result.changes === 1 ? admin : null;
  })();
}

export function openDatabase(file: string): DB {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  runMigrations(db);
  return db;
}

export class SettingsStore {
  constructor(private readonly db: DB) {}

  get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  set(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  all(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }
}
