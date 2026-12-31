import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from './config.js';
import { openDatabase, promoteEarliestAdminToOwner, SettingsStore, type DB } from './db.js';
import { loadOrCreateKey, SecretBox } from './crypto.js';
import { DockerRuntime } from './runtime/docker.js';
import { FakeRuntime } from './runtime/fake.js';
import type { ContainerRuntime } from './runtime/types.js';
import { AlertService } from './services/alerts.js';
import { AuditService } from './services/audit.js';
import { AuthService } from './services/auth.js';
import { BackupService } from './services/backups.js';
import { DriveService } from './services/drive.js';
import { ModrinthService } from './services/modrinth.js';
import { PlayerService } from './services/players.js';
import { RoleService } from './services/roles.js';
import { Scheduler } from './services/scheduler.js';
import { defaultSystemExec, SecurityService, type CommandExecutor } from './services/security.js';
import { ServerManager } from './services/servers.js';
import { getSystemStats, type SystemStats } from './services/system.js';
import { ToolsService } from './services/tools.js';
import { ensureDir } from './util.js';

export interface AppContext {
  config: AppConfig;
  db: DB;
  settings: SettingsStore;
  secretBox: SecretBox;
  runtime: ContainerRuntime;
  fetchImpl: typeof fetch;
  now: () => Date;
  log: FastifyBaseLogger | null;
  audit: AuditService;
  auth: AuthService;
  roles: RoleService;
  alerts: AlertService;
  security: SecurityService;
  players: PlayerService;
  tools: ToolsService;
  drive: DriveService;
  backups: BackupService;
  servers: ServerManager;
  modrinth: ModrinthService;
  scheduler: Scheduler;
  requestRestart: () => void;
  systemStats: () => Promise<SystemStats>;
  /** True when system operations (HTTPS, firewall, panel update helper) may run. */
  systemExecEnabled: boolean;
  systemExec: CommandExecutor;
  close: () => void;
}

export interface ContextOptions {
  config: AppConfig;
  runtime?: ContainerRuntime;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  log?: FastifyBaseLogger | null;
  systemExec?: CommandExecutor;
}

/** Port the panel should listen on: saved setting first, then REALMPANEL_PORT, then 3001. */
export function panelPort(ctx: Pick<AppContext, 'settings' | 'config'>): number {
  const stored = Number(ctx.settings.get('panel_port'));
  return Number.isInteger(stored) && stored >= 1 && stored <= 65535 ? stored : ctx.config.port;
}

export function createContext(opts: ContextOptions): AppContext {
  const { config } = opts;
  ensureDir(config.dataDir);
  ensureDir(`${config.dataDir}/servers`);
  ensureDir(`${config.dataDir}/backups`);
  const db = openDatabase(`${config.dataDir}/realmpanel.db`);
  const settings = new SettingsStore(db);
  const secretBox = new SecretBox(loadOrCreateKey(config.dataDir));
  const runtime: ContainerRuntime =
    opts.runtime ?? (config.runtime === 'fake' ? new FakeRuntime() : new DockerRuntime(config.dockerSocket));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());

  const ctx = {
    config,
    db,
    settings,
    secretBox,
    runtime,
    fetchImpl,
    now,
    log: opts.log ?? null,
    requestRestart: () => undefined,
    systemExecEnabled: Boolean(opts.systemExec) || config.systemOps,
    systemExec: opts.systemExec ?? defaultSystemExec,
  } as unknown as AppContext;

  ctx.audit = new AuditService(ctx);
  const promotedOwner = promoteEarliestAdminToOwner(db);
  if (promotedOwner) {
    ctx.log?.info(
      { userId: promotedOwner.id, username: promotedOwner.username },
      'No Owner account existed; promoted the earliest Admin account to Owner during startup migration',
    );
    ctx.audit.log({
      user: promotedOwner,
      action: 'user.migrate_owner',
      details: `Promoted earliest Admin account "${promotedOwner.username}" to Owner during startup migration (no Owner account existed)`,
    });
  }
  ctx.auth = new AuthService(ctx);
  ctx.roles = new RoleService(ctx);
  ctx.alerts = new AlertService(ctx);
  ctx.security = new SecurityService(ctx);
  ctx.players = new PlayerService(ctx);
  ctx.drive = new DriveService(ctx);
  ctx.backups = new BackupService(ctx);
  ctx.servers = new ServerManager(ctx);
  ctx.modrinth = new ModrinthService(ctx);
  ctx.tools = new ToolsService(ctx);
  ctx.scheduler = new Scheduler(ctx);
  ctx.systemStats = () => getSystemStats(config, runtime);
  ctx.close = () => {
    ctx.scheduler.stop();
    ctx.servers.shutdown();
    try {
      db.close();
    } catch {
      /* ignore */
    }
  };
  return ctx;
}
