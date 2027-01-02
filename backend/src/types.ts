/** Built-in role key ('owner' | 'admin' | 'moderator' | 'helper' | 'viewer' | 'user') or a custom role key ('custom:<id>'). */
export type Role = string;

export type ServerType = 'paper' | 'vanilla' | 'purpur' | 'fabric' | 'forge' | 'neoforge' | 'custom';

export type InstallState = 'installing' | 'ready' | 'failed';

export type LaunchMode = 'jar' | 'args';

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  created_at: string;
  last_login_at: string | null;
  totp_secret: string | null;
  totp_enabled: number;
  totp_pending_secret: string | null;
  totp_recovery: string | null;
  totp_last_used_step: number | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  user_agent: string | null;
  ip: string | null;
}

export interface ServerRow {
  id: string;
  user_id: string;
  name: string;
  type: ServerType;
  mc_version: string;
  loader_version: string | null;
  java_version: number;
  ram_mb: number;
  port: number;
  max_players: number;
  motd: string;
  online_mode: number;
  difficulty: string;
  gamemode: string;
  world_type: string;
  flat_layers: string | null;
  launch_mode: LaunchMode;
  jar_file: string | null;
  args_file: string | null;
  container_id: string | null;
  install_state: InstallState;
  install_progress: string | null;
  install_error: string | null;
  addon_kind: 'plugin' | 'mod' | null;
  auto_backup_enabled: number;
  auto_backup_time: string;
  auto_backup_retention: number;
  next_auto_backup_at: string | null;
  drive_backup_enabled: number;
  drive_retention: number;
  previous_version: string | null;
  created_at: string;
  updated_at: string;
  // ---- phase 2 columns (all have safe defaults) ----
  world_seed: string | null;
  world_template: string | null;
  aikar_flags: number;
  custom_jvm_args: string | null;
  motd_icon: string | null;
  discord_webhook: string | null;
  alert_crash: number;
  alert_join: number;
  alert_security: number;
  crash_restart_enabled: number;
  crash_restart_max: number;
  crash_restart_window_min: number;
  anti_bot_enabled: number;
  anti_bot_max_joins_per_minute: number;
  anti_bot_min_playtime_sec: number;
  anti_bot_whitelist_only: number;
  proxy_mode: string;
  proxy_secret: string | null;
  lockdown_mode: number;
  whitelist_enforced: number;
  max_connections_per_ip: number;
  connection_throttle_ms: number;
  encrypt_backups: number;
}

export type BackupKind = 'world' | 'full' | 'pre_change' | 'auto';

export interface BackupRow {
  id: string;
  server_id: string;
  filename: string;
  kind: BackupKind;
  size: number;
  created_at: string;
  note: string | null;
  local_present: number;
  drive_file_id: string | null;
  drive_uploaded_at: string | null;
  drive_size: number | null;
  encrypted: number;
}

export interface AddonRow {
  id: string;
  server_id: string;
  project_id: string | null;
  project_title: string | null;
  project_icon: string | null;
  project_slug: string | null;
  version_id: string | null;
  version_number: string | null;
  filename: string;
  source: 'modrinth' | 'manual';
  sha512: string | null;
  enabled: number;
  installed_at: string;
  version_date: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface TaskRow {
  id: string;
  server_id: string;
  type: 'restart' | 'command';
  command: string | null;
  schedule_kind: 'daily' | 'interval';
  at_time: string | null;
  interval_minutes: number | null;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  created_at: string;
}

export interface AuditRow {
  id: number;
  user_id: string | null;
  username: string | null;
  action: string;
  server_id: string | null;
  server_name: string | null;
  details: string | null;
  ip: string | null;
  created_at: string;
}

export interface ServerAccessRow {
  id: string;
  server_id: string;
  user_id: string;
  role: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomRoleRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  permissions: string;
  created_at: string;
  updated_at: string;
}

export interface PlayerHistoryRow {
  id: number;
  server_id: string;
  player: string;
  action: string;
  detail: string | null;
  ip: string | null;
  created_at: string;
}

export interface PlayerMuteRow {
  id: string;
  server_id: string;
  player: string;
  reason: string | null;
  until: string | null;
  created_by: string | null;
  created_at: string;
}

export interface BlacklistRow {
  id: string;
  value: string;
  kind: 'player' | 'ip';
  reason: string | null;
  created_by: string | null;
  created_at: string;
}

export interface TpsSampleRow {
  id: number;
  server_id: string;
  tps: number | null;
  mspt: number | null;
  players: number | null;
  created_at: string;
}

export interface PluginHistoryRow {
  id: number;
  server_id: string;
  addon_id: string | null;
  filename: string;
  project_title: string | null;
  project_id: string | null;
  version_number: string | null;
  sha512: string | null;
  verified: number | null;
  action: string;
  actor: string | null;
  created_at: string;
}

export interface WorldTemplateRow {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  world_type: string;
  flat_layers: string | null;
  seed: string | null;
  created_at: string;
  updated_at: string;
}

export interface BlockedIpRow {
  ip: string;
  reason: string | null;
  source: string;
  created_at: string;
  expires_at: string | null;
}

export type ServerPhase = 'installing' | 'install_failed' | 'offline' | 'starting' | 'online' | 'stopping';

export interface ServerStatus {
  state: ServerPhase;
  players: string[];
  playerCount: number;
  maxPlayers: number;
  cpuPercent: number;
  ramMb: number;
  ramLimitMb: number;
  uptimeSeconds: number;
  containerState: string | null;
  exitCode: number | null;
  installProgress: string | null;
  installError: string | null;
  /** Present after an unexpected exit until the server is started again or the crash is acknowledged. */
  lastCrash: { at: string; exitCode: number | null } | null;
  history: Array<{ t: number; cpu: number; ram: number }>;
  tps: number | null;
  mspt: number | null;
  crashRestarts: number;
}
