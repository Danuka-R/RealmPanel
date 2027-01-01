import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Transform } from 'node:stream';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { badRequest, conflict } from '../errors.js';
import type { AppContext } from '../context.js';
import type {
  ContainerInfo,
  ContainerSpec,
  PortMapping,
} from '../runtime/types.js';
import type { InstallState, LaunchMode, ServerPhase, ServerRow, ServerStatus, ServerType } from '../types.js';
import { isSupportedJava, javaImageFor } from '../minecraft/java.js';
import {
  addonKindFor,
  resolveDownload,
  TYPE_LABELS,
  USER_AGENT,
  type DownloadInfo,
} from '../minecraft/versions.js';
import {
  buildServerProperties,
  parseFlatLayers,
  parseProperties,
  type WorldTypeOption,
} from '../minecraft/properties.js';
import { cleanLogLine, ensureDir, newId, nowIso, rmrf, slugify } from '../util.js';
import { INTERNAL_DIR } from './files.js';
import type { BackupActor } from './backups.js';
import { bundlePortsFor } from './tools.js';

/** Aikar's well-known Paper/Spigot JVM flags tuned for Minecraft servers (G1GC). */
export const AIKAR_JVM_FLAGS = [
  '-XX:+UseG1GC',
  '-XX:+ParallelRefProcEnabled',
  '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC',
  '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=30',
  '-XX:G1MaxNewSizePercent=40',
  '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1',
  '-Dusing.aikars.flags=https://mcflags.emc.gs',
  '-Daikars.new.flags=true',
];

/** Splits custom JVM arguments on whitespace/newlines and drops empty entries. */
export function parseCustomJvmArgs(input: string | null | undefined): string[] {
  if (!input) return [];
  return input
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 300)
    .slice(0, 60);
}

const MAX_LOG_BUFFER = 600;
const MAX_HISTORY = 120;
const LOG_TAIL_ON_ATTACH = 200;
/** How often the panel asks a running Paper server for `tps` and `mspt`. */
const PERFORMANCE_PROBE_INTERVAL_MS = 10_000;
/** How long the automatic probe response is expected and kept out of the visible console. */
const PERFORMANCE_PROBE_WINDOW_MS = 5000;
/** How often the panel asks a running server for `list` to reconcile online players. */
const PLAYER_LIST_PROBE_INTERVAL_MS = 30_000;
/** How long the automatic `list` reply is expected and kept out of the visible console. */
const PLAYER_LIST_PROBE_WINDOW_MS = 5000;

/** Finds a tracked online player using Minecraft's case-insensitive name matching. */
function findTrackedPlayer(players: Set<string>, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const tracked of players) {
    if (tracked.toLowerCase() === wanted) return tracked;
  }
  return null;
}

/** Extracts the player name from a Paper/Vanilla/plugin/AuthMe leave/disconnect line. */
export function parseLeaveLine(line: string): string | null {
  const clean = cleanLogLine(line).trim();
  if (!clean) return null;
  const patterns = [
    /(?:^|[^A-Za-z0-9_])([A-Za-z0-9_]{1,16})\s+left the game\b/i,
    /(?:^|[^A-Za-z0-9_])([A-Za-z0-9_]{1,16})\s+lost connection\b/i,
    /(?:^|[^A-Za-z0-9_])\[-\]\s*([A-Za-z0-9_]{1,16})(?![A-Za-z0-9_])/i,
    /\[AuthMe\]\s+(?:Player\s+)?([A-Za-z0-9_]{1,16})\s+(?:logged out|logged off|disconnected|left)\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(clean);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** Extracts TPS/MSPT values from Paper's `/tps` and `/mspt` console output (including § colors and log prefixes). */
export function parsePerformanceLine(line: string): { tps: number | null; mspt: number | null } {
  let tps: number | null = null;
  let mspt: number | null = null;
  const clean = cleanLogLine(line);
  const tpsMatch =
    /\bTPS from last [^:]*:\s*\*?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(clean) ??
    /\bTPS:\s*\*?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(clean);
  if (tpsMatch) {
    const v = Number(tpsMatch[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 1000) tps = Math.round(v * 100) / 100;
  }
  const msptMatch =
    /\bMSPT from last [^:]*:\s*\*?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(clean) ??
    /\bMSPT:\s*\*?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(clean) ??
    // Newer Paper `/mspt`: "Server tick times (avg/min/max) from last 5s, 1m, 5m:" followed by "1m: 38.75/30.0/55.5".
    /(?:^|[\s:\]])1m:\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*[0-9.]+\s*\/\s*[0-9.]+/i.exec(clean);
  if (msptMatch) {
    const v = Number(msptMatch[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 1_000_000) mspt = Math.round(v * 100) / 100;
  }
  return { tps, mspt };
}

/** Matches Paper's tick-times header line and returns the window labels it lists (e.g. 5s, 10s, 1m). */
export function parseTickTimesHeader(line: string): { labels: string[] } | null {
  const clean = cleanLogLine(line);
  const m = /Server tick times \(avg\/min\/max\) from last\s*([^:]+):/i.exec(clean);
  if (!m) return null;
  const labels = m[1]!
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return { labels };
}

/** Parses the continuation line of Paper's tick-times output: "2.5/2.1/5.7, 2.5/2.1/5.9, 3.0/2.1/37.2". */
export function parseTickTimesAverages(line: string): number[] | null {
  const clean = cleanLogLine(line);
  const m =
    /((?:[0-9]+(?:\.[0-9]+)?\s*\/\s*){2}[0-9]+(?:\.[0-9]+)?(?:\s*,\s*(?:[0-9]+(?:\.[0-9]+)?\s*\/\s*){2}[0-9]+(?:\.[0-9]+)?)+)/.exec(
      clean,
    );
  if (!m) return null;
  const groups = m[1]!.split(',').map((group) => group.split('/').map((v) => Number(v.trim())));
  if (!groups.every((g) => g.length === 3 && g.every((v) => Number.isFinite(v)))) return null;
  return groups.map((g) => Math.round(g[0]! * 100) / 100);
}

/** Picks the most representative average from tick-times groups using the header labels (prefers the 1m window). */
export function pickTickTimesAverage(labels: string[], averages: number[]): number | null {
  if (!averages.length) return null;
  const normalize = (v: string) => v.toLowerCase().replace(/\s+/g, '');
  const idx = labels.findIndex((l) => ['1m', '1min', '1minute', '1minutes'].includes(normalize(l)));
  const chosen = idx >= 0 && idx < averages.length ? averages[idx] : averages[averages.length - 1];
  return typeof chosen === 'number' && Number.isFinite(chosen) ? Math.round(chosen * 100) / 100 : null;
}

export type ConsoleEvent =
  | { type: 'log'; line: string }
  | { type: 'status'; status: ServerStatus }
  | { type: 'clear' };

export interface InstallTarget {
  type: ServerType;
  mcVersion: string;
  loaderVersion: string | null;
}

interface ServerJob {
  kind: 'install' | 'change';
  progress: string;
  actor?: BackupActor;
  customJava?: number;
}

export interface AddonPortSyncResult {
  /** True when the container was recreated (now or on the next start) because the port bindings changed. */
  changed: boolean;
  /** True when a running server was restarted so the new port bindings are active immediately. */
  restarted: boolean;
  /** True when the container was running at the time the add-on change was applied. */
  wasRunning: boolean;
}

interface ServerRuntime {
  phase: Exclude<ServerPhase, 'installing' | 'install_failed'>;
  players: Set<string>;
  logBuffer: string[];
  subscribers: Set<(evt: ConsoleEvent) => void>;
  logAbort: (() => void) | null;
  logToken: symbol | null;
  attaching: boolean;
  attachAbort: (() => void) | null;
  attachStream: Duplex | null;
  onlineSince: number | null;
  lastCrash: { at: string; exitCode: number | null } | null;
  crashRecordedRun: number;
  runId: number;
  intendedStop: boolean;
  lastStats: { cpuPercent: number; ramMb: number; ramLimitMb: number; at: number } | null;
  history: Array<{ t: number; cpu: number; ram: number }>;
  containerState: string | null;
  exitCode: number | null;
  lastRestartCount: number | null;
  lastInspect: number;
  endTimer: NodeJS.Timeout | null;
  job: ServerJob | null;
  shuttingDown: boolean;
  /** Latest TPS / MSPT parsed from the server log (null until the server reports a value). */
  tps: number | null;
  mspt: number | null;
  /** Timestamp of the last row written to tps_samples (throttles inserts to 1/sec). */
  lastTpsSampleAt: number;
  /** Last time the automatic `tps`/`mspt` probe was written to the console. */
  lastTpsProbeAt: number;
  /** Last time the automatic `list` probe was written to the console. */
  lastPlayerProbeAt: number;
  /** Deadlines until which automatic probe responses are kept out of the visible console. */
  autoTpsProbeUntil: number;
  autoMsptProbeUntil: number;
  autoListProbeUntil: number;
  /** Pending Paper tick-times header so its continuation values line can be parsed into MSPT. */
  pendingTickTimes: { labels: string[]; at: number } | null;
  /** Pending first-probe timer scheduled right after the server reports Done. */
  probeTimer: NodeJS.Timeout | null;
  /** Timestamps of recent automatic crash restarts, used for the max-restarts-per-window limit. */
  crashRestarts: number[];
  /** Recent join attempts for the anti-bot join-rate limiter. */
  recentJoins: number[];
  /** Last time each player name joined, used for the minimum-playtime check. */
  joinTimes: Map<string, number>;
  /** Pending automatic crash-restart timer. */
  crashRestartTimer: NodeJS.Timeout | null;
}

export interface DownloadOptions {
  sha256?: string;
  sha1?: string;
  md5?: string;
}

export function createEmptyRuntime(): ServerRuntime {
  return {
    phase: 'offline',
    players: new Set(),
    logBuffer: [],
    subscribers: new Set(),
    logAbort: null,
    logToken: null,
    attaching: false,
    attachAbort: null,
    attachStream: null,
    onlineSince: null,
    lastCrash: null,
    crashRecordedRun: -1,
    runId: 0,
    intendedStop: true,
    lastStats: null,
    history: [],
    containerState: null,
    exitCode: null,
    lastRestartCount: null,
    lastInspect: 0,
    endTimer: null,
    job: null,
    shuttingDown: false,
    tps: null,
    mspt: null,
    lastTpsSampleAt: 0,
    lastTpsProbeAt: 0,
    lastPlayerProbeAt: 0,
    autoTpsProbeUntil: 0,
    autoMsptProbeUntil: 0,
    autoListProbeUntil: 0,
    pendingTickTimes: null,
    probeTimer: null,
    crashRestarts: [],
    recentJoins: [],
    joinTimes: new Map(),
    crashRestartTimer: null,
  };
}

export class ServerManager {
  private readonly runtimes = new Map<string, ServerRuntime>();
  private reconcileTimer: NodeJS.Timeout | null = null;
  private reconciling = false;

  constructor(private readonly ctx: AppContext) {}

  // ---------------------------------------------------------------- paths & rows

  serverDir(serverId: string): string {
    return path.join(this.ctx.config.dataDir, 'servers', serverId);
  }

  getServerRow(serverId: string): ServerRow | undefined {
    return this.ctx.db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
  }

  getRuntime(serverId: string): ServerRuntime {
    let rt = this.runtimes.get(serverId);
    if (!rt) {
      rt = createEmptyRuntime();
      this.runtimes.set(serverId, rt);
    }
    return rt;
  }

  private containerUser(): string | undefined {
    if (process.platform === 'win32' || typeof process.getuid !== 'function') return undefined;
    const uid = process.getuid();
    const gid = typeof process.getgid === 'function' ? process.getgid() : uid;
    return `${uid}:${gid}`;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Marks installs interrupted by a panel restart as failed and starts the reconcile loop. */
  init(): void {
    const interrupted = this.ctx.db.prepare("SELECT id FROM servers WHERE install_state = 'installing'").all() as Array<{ id: string }>;
    for (const row of interrupted) {
      this.ctx.db
        .prepare("UPDATE servers SET install_state = 'failed', install_progress = NULL, install_error = ? WHERE id = ?")
        .run('Installation was interrupted by a panel restart. Retry the installation or recreate the server.', row.id);
    }
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = setInterval(() => {
      if (this.reconciling) return;
      this.reconciling = true;
      void this.reconcile()
        .catch((err) => this.ctx.log?.warn?.({ err }, 'Reconcile loop failed'))
        .finally(() => {
          this.reconciling = false;
        });
    }, 5000);
    this.reconcileTimer.unref?.();
  }

  shutdown(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = null;
    for (const rt of this.runtimes.values()) {
      rt.shuttingDown = true;
      if (rt.probeTimer) {
        clearTimeout(rt.probeTimer);
        rt.probeTimer = null;
      }
      this.detachWatchers(rt);
      rt.subscribers.clear();
    }
  }

  private detachWatchers(rt: ServerRuntime): void {
    if (rt.endTimer) clearTimeout(rt.endTimer);
    rt.endTimer = null;
    rt.logToken = null;
    try {
      rt.logAbort?.();
    } catch {
      /* ignore */
    }
    rt.logAbort = null;
    rt.attaching = false;
    try {
      rt.attachAbort?.();
    } catch {
      /* ignore */
    }
    rt.attachAbort = null;
    rt.attachStream = null;
  }

  private async reconcile(): Promise<void> {
    if (!this.ctx.runtime) return;
    const rows = this.ctx.db.prepare("SELECT * FROM servers WHERE install_state = 'ready'").all() as ServerRow[];
    for (const server of rows) {
      try {
        const rt = this.getRuntime(server.id);
        if (rt.job) continue;
        const status = await this.getStatus(server, { sample: false });
        if (status.containerState === 'running' && server.container_id) {
          // Pick up add-on ports added before this fix (or edited directly): recreate/restart once
          // if the live bindings differ from the ports required by the enabled add-ons.
          const synced = await this.syncAddonPorts(server.id);
          if (synced.restarted) continue;
          await this.sampleStats(server, rt);
          if (status.state === 'online') {
            await this.probePerformance(server, rt);
            await this.probePlayerList(server, rt);
          }
        }
      } catch (err) {
        this.ctx.log?.warn?.({ err, serverId: server.id }, 'Failed to reconcile server');
      }
    }
  }

  // ---------------------------------------------------------------- status

  private buildStatus(server: ServerRow, rt: ServerRuntime): ServerStatus {
    let state: ServerPhase;
    if (server.install_state === 'installing') state = 'installing';
    else if (server.install_state === 'failed') state = 'install_failed';
    else if (rt.job) state = 'installing';
    else state = rt.phase;
    const active = state === 'online' || state === 'starting' || state === 'stopping';
    const players = state === 'online' ? [...rt.players] : [];
    return {
      state,
      players,
      playerCount: players.length,
      maxPlayers: server.max_players,
      cpuPercent: active && rt.lastStats ? Math.round(rt.lastStats.cpuPercent * 10) / 10 : 0,
      ramMb: active && rt.lastStats ? Math.round(rt.lastStats.ramMb) : 0,
      ramLimitMb: rt.lastStats ? Math.round(rt.lastStats.ramLimitMb) : server.ram_mb,
      uptimeSeconds: active && rt.onlineSince ? Math.max(0, Math.floor((this.ctx.now().getTime() - rt.onlineSince) / 1000)) : 0,
      containerState: rt.containerState,
      exitCode: rt.exitCode,
      installProgress: state === 'installing' ? server.install_progress : null,
      installError: server.install_error,
      lastCrash: rt.lastCrash,
      history: rt.history.slice(-MAX_HISTORY),
      tps: rt.tps,
      mspt: rt.mspt,
      crashRestarts: rt.crashRestarts.length,
    };
  }

  private emitStatus(server: ServerRow, rt: ServerRuntime): void {
    if (!rt.subscribers.size) return;
    const status = this.buildStatus(server, rt);
    for (const sub of [...rt.subscribers]) {
      try {
        sub({ type: 'status', status });
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  private pushLog(serverId: string, rawLine: string): void {
    const rt = this.getRuntime(serverId);
    const line = cleanLogLine(rawLine);
    rt.logBuffer.push(line);
    if (rt.logBuffer.length > MAX_LOG_BUFFER) rt.logBuffer.splice(0, rt.logBuffer.length - MAX_LOG_BUFFER);
    for (const sub of [...rt.subscribers]) {
      try {
        sub({ type: 'log', line });
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  getConsoleBuffer(serverId: string, tail = LOG_TAIL_ON_ATTACH): string[] {
    const rt = this.getRuntime(serverId);
    return rt.logBuffer.slice(-Math.max(1, Math.min(tail, MAX_LOG_BUFFER)));
  }

  subscribe(serverId: string, fn: (evt: ConsoleEvent) => void): () => void {
    const rt = this.getRuntime(serverId);
    rt.subscribers.add(fn);
    return () => {
      rt.subscribers.delete(fn);
    };
  }

  /** Inspects the container and returns a consistent status snapshot. */
  async getStatus(server: ServerRow, opts: { sample?: boolean } = {}): Promise<ServerStatus> {
    const rt = this.getRuntime(server.id);
    if (server.install_state !== 'ready' || rt.job) return this.buildStatus(server, rt);
    const now = Date.now();
    if (now - rt.lastInspect > 1000) {
      let info: ContainerInfo | null = null;
      try {
        info = server.container_id ? await this.ctx.runtime.inspectContainer(server.container_id) : null;
      } catch (err) {
        this.ctx.log?.warn?.({ err, serverId: server.id }, 'Docker inspect failed');
        info = null;
      }
      rt.lastInspect = Date.now();
      this.applyContainerInfo(server, rt, info);
    }
    if (opts.sample !== false && rt.containerState === 'running' && (!rt.lastStats || now - rt.lastStats.at > 2000)) {
      await this.sampleStats(server, rt).catch(() => undefined);
    }
    return this.buildStatus(server, rt);
  }

  private async sampleStats(server: ServerRow, rt: ServerRuntime): Promise<void> {
    if (!server.container_id) return;
    if (rt.lastStats && Date.now() - rt.lastStats.at < 2000) return;
    const stats = await this.ctx.runtime.stats(server.container_id);
    if (!stats) return;
    const now = Date.now();
    rt.lastStats = {
      cpuPercent: stats.cpuPercent,
      ramMb: stats.memoryBytes / (1024 * 1024),
      ramLimitMb: stats.memoryLimitBytes > 0 ? stats.memoryLimitBytes / (1024 * 1024) : server.ram_mb,
      at: now,
    };
    rt.history.push({ t: now, cpu: rt.lastStats.cpuPercent, ram: Math.round(rt.lastStats.ramMb) });
    if (rt.history.length > MAX_HISTORY) rt.history.splice(0, rt.history.length - MAX_HISTORY);
  }

  private recordCrash(server: ServerRow, rt: ServerRuntime, exitCode: number | null): void {
    const already = rt.crashRecordedRun === rt.runId && rt.lastCrash !== null;
    rt.phase = 'offline';
    rt.players.clear();
    rt.onlineSince = null;
    if (already) return;
    rt.crashRecordedRun = rt.runId;
    rt.lastCrash = { at: nowIso(this.ctx.now()), exitCode };
    rt.tps = null;
    rt.mspt = null;
    this.ctx.audit.log({
      action: 'server.crash',
      server,
      details: `Container exited unexpectedly (exit code ${exitCode ?? 'unknown'})`,
    });
    this.ctx.players.recordHistory(server.id, 'server', 'crash', `Server exited unexpectedly (exit code ${exitCode ?? 'unknown'})`);
    void this.ctx.alerts.serverAlert(server.id, 'crash', {
      title: 'Server crashed',
      description: `**${server.name}** exited unexpectedly (exit code ${exitCode ?? 'unknown'}).`,
      fields: [{ name: 'Server', value: `${TYPE_LABELS[server.type]} ${server.mc_version}`, inline: true }, { name: 'Port', value: String(server.port), inline: true }],
      color: 0xef4444,
    });
    this.emitStatus(server, rt);
    this.maybeAutoRestartAfterCrash(server, rt);
  }

  /** Restarts the server after a crash when crash auto-restart is enabled and within the configured limit. */
  private maybeAutoRestartAfterCrash(server: ServerRow, rt: ServerRuntime): void {
    if (server.crash_restart_enabled !== 1 || rt.shuttingDown || rt.intendedStop) return;
    const fresh = this.getServerRow(server.id);
    if (!fresh || fresh.crash_restart_enabled !== 1 || fresh.install_state !== 'ready') return;
    const windowMs = Math.max(1, fresh.crash_restart_window_min || 10) * 60 * 1000;
    const now = Date.now();
    rt.crashRestarts = rt.crashRestarts.filter((t) => now - t < windowMs);
    const max = Math.max(1, fresh.crash_restart_max || 3);
    if (rt.crashRestarts.length >= max) {
      this.ctx.audit.log({
        server: fresh,
        action: 'server.crash_restart_limit',
        details: `Not restarting automatically: ${rt.crashRestarts.length} crash restart(s) within ${fresh.crash_restart_window_min} minute(s)`,
      });
      void this.ctx.alerts.serverAlert(fresh.id, 'crash', {
        title: 'Crash restart limit reached',
        description: `**${fresh.name}** crashed ${rt.crashRestarts.length} times within ${fresh.crash_restart_window_min} minute(s). Automatic restart stopped so it does not loop.`,
        color: 0xef4444,
      });
      return;
    }
    rt.crashRestarts.push(now);
    const delay = 1200;
    const timer = setTimeout(() => {
      if (rt.shuttingDown) return;
      const row = this.getServerRow(server.id);
      if (!row || row.crash_restart_enabled !== 1) return;
      if (rt.job) return;
      if (rt.crashRestartTimer && rt.crashRestartTimer !== timer) return;
      rt.crashRestartTimer = null;
      this.ctx.audit.log({ server: row, action: 'server.crash_restart', details: 'Automatically restarting the server after a crash' });
      void this.start(row).catch((err) => {
        this.ctx.log?.warn?.({ err, serverId: row.id }, 'Automatic crash restart failed');
      });
    }, delay);
    timer.unref?.();
    rt.crashRestartTimer = timer;
  }

  private applyContainerInfo(server: ServerRow, rt: ServerRuntime, info: ContainerInfo | null): void {
    const prevPhase = rt.phase;
    const prevRestarts = rt.lastRestartCount;
    rt.containerState = info?.state ?? null;
    if (info && info.state === 'running') {
      rt.exitCode = null;
      const restartedByDocker = prevRestarts !== null && info.restartCount > prevRestarts;
      rt.lastRestartCount = info.restartCount;
      if (rt.phase === 'offline' || rt.phase === 'stopping') {
        rt.intendedStop = false;
        rt.runId++;
        rt.crashRecordedRun = -1;
        const startedAt = info.startedAt ? Date.parse(info.startedAt) : NaN;
        const age = Number.isFinite(startedAt) ? Date.now() - startedAt : 0;
        rt.phase = age > 45000 ? 'online' : 'starting';
        if (rt.phase === 'online') rt.onlineSince = Number.isFinite(startedAt) ? startedAt : Date.now();
      }
      if (restartedByDocker && !rt.intendedStop && rt.lastCrash === null) {
        rt.lastCrash = { at: nowIso(this.ctx.now()), exitCode: info.exitCode ?? null };
        rt.crashRecordedRun = rt.runId;
        this.ctx.audit.log({ action: 'server.crash', server, details: 'Container was restarted by Docker after an unexpected exit' });
      }
      if (!rt.logAbort && !rt.attaching) {
        rt.attaching = true;
        void this.attachLogs(server, rt, 100)
          .catch((err) => this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not attach to container logs'))
          .finally(() => {
            rt.attaching = false;
          });
      }
    } else {
      if (info) rt.exitCode = info.exitCode;
      rt.lastRestartCount = info?.restartCount ?? rt.lastRestartCount;
      const wasActive = rt.phase === 'online' || rt.phase === 'starting';
      if (info && info.state === 'restarting') {
        if (!rt.intendedStop && wasActive) this.recordCrash(server, rt, info.exitCode);
        else if (rt.phase !== 'offline') rt.phase = 'offline';
      } else if (info && (info.state === 'exited' || info.state === 'dead')) {
        if (wasActive && !rt.intendedStop) {
          this.recordCrash(server, rt, info.exitCode);
        } else if (rt.phase !== 'offline') {
          rt.phase = 'offline';
          rt.players.clear();
          rt.onlineSince = null;
        }
      } else {
        // container missing / created / paused
        if (wasActive && info && !rt.intendedStop) {
          this.recordCrash(server, rt, null);
        } else if (rt.phase !== 'offline') {
          rt.phase = 'offline';
          rt.players.clear();
          rt.onlineSince = null;
        }
      }
    }
    if (prevPhase !== rt.phase) this.emitStatus(server, rt);
  }

  // ---------------------------------------------------------------- logs & console

  private async attachLogs(server: ServerRow, rt: ServerRuntime, tail: number): Promise<void> {
    if (rt.logAbort || !server.container_id) return;
    const handle = await this.ctx.runtime.logs(server.container_id, { follow: true, tail });
    const token = Symbol('log-stream');
    rt.logToken = token;
    rt.logAbort = () => handle.abort();
    let pending = '';
    let closed = false;
    const onEnd = () => {
      if (closed) return;
      closed = true;
      if (pending.trim()) this.ingestLine(server.id, pending);
      pending = '';
      if (rt.logToken !== token) return;
      rt.logAbort = null;
      rt.logToken = null;
      handle.abort();
      this.scheduleAfterLogEnd(server.id);
    };
    handle.stream.on('data', (chunk: Buffer | string) => {
      if (rt.logToken !== token) return;
      pending += chunk.toString();
      let idx: number;
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx);
        pending = pending.slice(idx + 1);
        this.ingestLine(server.id, line);
      }
      if (pending.length > 32768) {
        this.ingestLine(server.id, pending);
        pending = '';
      }
    });
    handle.stream.on('end', onEnd);
    handle.stream.on('close', onEnd);
    handle.stream.on('error', onEnd);
  }

  private scheduleAfterLogEnd(serverId: string): void {
    const rt = this.runtimes.get(serverId);
    if (!rt || rt.shuttingDown) return;
    if (rt.endTimer) clearTimeout(rt.endTimer);
    rt.endTimer = setTimeout(() => {
      rt.endTimer = null;
      void this.afterLogStreamEnd(serverId).catch((err) => this.ctx.log?.warn?.({ err, serverId }, 'Post-log handling failed'));
    }, 500);
    rt.endTimer.unref?.();
  }

  private async afterLogStreamEnd(serverId: string): Promise<void> {
    const server = this.getServerRow(serverId);
    if (!server || server.install_state !== 'ready') return;
    const rt = this.getRuntime(serverId);
    if (rt.job || rt.shuttingDown) return;
    rt.lastInspect = 0;
    const info = await this.ctx.runtime.inspectContainer(server.container_id!).catch(() => null);
    rt.lastInspect = Date.now();
    rt.containerState = info?.state ?? null;
    if (info?.state === 'running') {
      const restarted = rt.lastRestartCount !== null && info.restartCount > rt.lastRestartCount;
      if (restarted) {
        rt.lastRestartCount = info.restartCount;
        rt.runId++;
        rt.crashRecordedRun = -1;
        rt.phase = 'starting';
        rt.players.clear();
        rt.onlineSince = null;
        rt.lastStats = null;
        this.ctx.audit.log({ action: 'server.crash', server, details: 'Container exited unexpectedly and was restarted by Docker' });
        rt.lastCrash = { at: nowIso(this.ctx.now()), exitCode: info.exitCode ?? null };
        rt.crashRecordedRun = rt.runId;
        this.emitStatus(server, rt);
        // Reattach once the restarted container produces output again.
        setTimeout(() => {
          if (rt.shuttingDown) return;
          rt.lastInspect = 0;
          void this.getStatus(this.getServerRow(serverId) ?? server, { sample: true }).catch(() => undefined);
        }, 1500).unref?.();
        return;
      }
      // Stream dropped while the container is still running: reattach.
      rt.attaching = true;
      try {
        await this.attachLogs(server, rt, 50);
      } finally {
        rt.attaching = false;
      }
      return;
    }
    this.applyContainerInfo(server, rt, info);
    this.emitStatus(server, rt);
  }

  /** Sends a console command without recording an audit entry (used for automatic protection kicks). */
  private async systemCommand(server: ServerRow, command: string): Promise<void> {
    try {
      const status = await this.getStatus(server, { sample: false });
      if (status.containerState !== 'running') return;
      const rt = this.getRuntime(server.id);
      if (!rt.attachStream) await this.openAttach(server, rt);
      if (rt.attachStream) rt.attachStream.write(command.replace(/[\r\n]+/g, ' ') + '\n');
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not send automatic console command');
    }
  }

  /**
   * Periodically asks Paper for `/tps` and `/mspt` (Paper does not log them on its own).
   * The replies are parsed into TPS samples and suppressed from the visible console.
   */
  async probePerformance(server: ServerRow, rt = this.getRuntime(server.id), force = false): Promise<boolean> {
    if (rt.shuttingDown || !server.container_id) return false;
    // Only Paper and its forks ship the `tps` and `mspt` console commands; other server types
    // would answer with "Unknown command" and clutter the console.
    if (server.type !== 'paper' && server.type !== 'purpur') return false;
    const now = Date.now();
    if (!force && now - rt.lastTpsProbeAt < PERFORMANCE_PROBE_INTERVAL_MS) return false;
    if (rt.phase !== 'online') return false;
    const status = await this.getStatus(server, { sample: false });
    if (status.containerState !== 'running') return false;
    if (!rt.attachStream) await this.openAttach(server, rt);
    if (!rt.attachStream) return false;
    rt.lastTpsProbeAt = now;
    rt.autoTpsProbeUntil = now + PERFORMANCE_PROBE_WINDOW_MS;
    rt.autoMsptProbeUntil = now + PERFORMANCE_PROBE_WINDOW_MS;
    try {
      rt.attachStream.write('tps\nmspt\n');
      return true;
    } catch (err) {
      rt.autoTpsProbeUntil = 0;
      rt.autoMsptProbeUntil = 0;
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not request TPS from the server');
      return false;
    }
  }

  /**
   * Periodically asks the server for `/list` so online players self-correct even if a leave line
   * was missed. The reply is parsed normally but kept out of the visible console.
   */
  async probePlayerList(server: ServerRow, rt = this.getRuntime(server.id), force = false): Promise<boolean> {
    if (rt.shuttingDown || !server.container_id) return false;
    const now = Date.now();
    if (!force && now - rt.lastPlayerProbeAt < PLAYER_LIST_PROBE_INTERVAL_MS) return false;
    if (rt.phase !== 'online') return false;
    const status = await this.getStatus(server, { sample: false });
    if (status.containerState !== 'running') return false;
    if (!rt.attachStream) await this.openAttach(server, rt);
    if (!rt.attachStream) return false;
    rt.lastPlayerProbeAt = now;
    rt.autoListProbeUntil = now + PLAYER_LIST_PROBE_WINDOW_MS;
    try {
      rt.attachStream.write('list\n');
      return true;
    } catch (err) {
      rt.autoListProbeUntil = 0;
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not request player list from the server');
      return false;
    }
  }

  private ingestLine(serverId: string, rawLine: string): void {
    const rt = this.runtimes.get(serverId);
    if (!rt) return;
    const line = cleanLogLine(rawLine);
    if (!line.trim()) return;
    const now = Date.now();
    if (rt.pendingTickTimes && now - rt.pendingTickTimes.at > 3000) rt.pendingTickTimes = null;
    // Newer Paper `/mspt` splits its report across two lines:
    //   Server tick times (avg/min/max) from last 5s, 10s, 1m:
    //   2.5/2.1/5.7, 2.5/2.1/5.9, 3.0/2.1/37.2
    const tickHeader = parseTickTimesHeader(line);
    let parsedPerf = parsePerformanceLine(line);
    let tickValues: number[] | null = null;
    if (!tickHeader && parsedPerf.mspt === null) {
      const averages = parseTickTimesAverages(line);
      if (averages && (rt.pendingTickTimes || rt.autoMsptProbeUntil >= now)) {
        tickValues = averages;
        const labels = rt.pendingTickTimes?.labels ?? ['5s', '10s', '1m'];
        const chosen = pickTickTimesAverage(labels, averages);
        if (chosen !== null) parsedPerf = { ...parsedPerf, mspt: chosen };
      }
    }
    if (tickHeader) {
      rt.pendingTickTimes = { labels: tickHeader.labels, at: now };
    } else if (rt.pendingTickTimes && (parsedPerf.mspt !== null || tickValues !== null)) {
      rt.pendingTickTimes = null;
    }
    // Automatic TPS/MSPT/list probe replies are parsed but kept out of the visible console.
    const isTpsReply = parsedPerf.tps !== null;
    const isMsptReply = parsedPerf.mspt !== null || tickHeader !== null || tickValues !== null;
    const listMatch =
      /There are\s+(\d+)\s*(?:(?:of a max|out of (?:a )?max(?:imum)?|of max)(?:\s+of)?|\/)\s*(\d+)\s*players online[:.]?\s*(.*)$/i.exec(
        line,
      );
    const hideAutoTps = isTpsReply && rt.autoTpsProbeUntil >= now;
    const hideAutoMspt = isMsptReply && rt.autoMsptProbeUntil >= now;
    const hideAutoList = Boolean(listMatch) && rt.autoListProbeUntil >= now;
    if (hideAutoTps) rt.autoTpsProbeUntil = 0;
    // Keep the MSPT window open across the header line until the values line has been seen.
    if (hideAutoMspt && parsedPerf.mspt !== null) rt.autoMsptProbeUntil = 0;
    if (hideAutoList) rt.autoListProbeUntil = 0;
    if (!hideAutoTps && !hideAutoMspt && !hideAutoList) this.pushLog(serverId, line);
    const server = this.getServerRow(serverId);
    let changed = false;

    if (/Done \([^)]*\)! For help/.test(line)) {
      if (rt.phase !== 'online') {
        rt.phase = 'online';
        rt.onlineSince = rt.onlineSince ?? Date.now();
        rt.players.clear();
        rt.intendedStop = false;
        changed = true;
      }
      // Ask for the first automatic TPS/MSPT sample shortly after Paper is ready.
      rt.lastTpsProbeAt = 0;
      rt.lastPlayerProbeAt = Date.now();
      rt.autoListProbeUntil = 0;
      if (rt.probeTimer) clearTimeout(rt.probeTimer);
      rt.probeTimer = setTimeout(() => {
        rt.probeTimer = null;
        if (rt.shuttingDown || rt.phase !== 'online') return;
        const fresh = this.getServerRow(serverId);
        if (fresh) void this.probePerformance(fresh, rt).catch(() => undefined);
      }, 1200);
      rt.probeTimer.unref?.();
      void this.ctx.alerts.serverAlert(serverId, 'security', {
        title: 'Server started',
        description: `**${server?.name ?? 'Server'}** is now online.`,
        color: 0x14b8a6,
      });
    } else if (/Stopping the (?:minecraft )?server|Stopping server/i.test(line)) {
      if (rt.phase === 'online' || rt.phase === 'starting') {
        rt.phase = 'stopping';
        rt.intendedStop = true;
        changed = true;
      }
    }

    // ---- TPS / MSPT parsing (Paper `/tps` and `/mspt` replies, with or without a panel/logger prefix)
    if (parsedPerf.tps !== null || parsedPerf.mspt !== null) {
      this.ctx.tools.recordTpsSample(serverId, parsedPerf.tps, parsedPerf.mspt, rt.players.size);
      if (changed === false) this.emitStatusIfOnline(server, rt);
    }

    // Paper join lines can carry arbitrary terminal/panel prefixes (e.g. ">....[04:14:50 INFO]:")
    // and trailing prompt/control noise, so never anchor to the end of the line. AuthMe may be the
    // only plugin-level confirmation that a player completed login, so treat its success line too.
    const joinMatch =
      /(?:^|[^A-Za-z0-9_])([A-Za-z0-9_]{1,16})\s+joined the game\b/i.exec(line) ??
      /\[AuthMe\]\s+([A-Za-z0-9_]{1,16})\s+logged in\b/i.exec(line);
    if (joinMatch) {
      const player = joinMatch[1]!;
      const alreadyOnline = findTrackedPlayer(rt.players, player);
      if (!alreadyOnline) {
        rt.players.add(player);
        rt.joinTimes.set(player.toLowerCase(), now);
        changed = true;
        if (server) {
          this.ctx.players.recordHistory(serverId, player, 'join', `Joined the game (${rt.players.size}/${server.max_players} online)`);
          if (server.alert_join === 1) {
            void this.ctx.alerts.serverAlert(serverId, 'join', {
              title: 'Player joined',
              description: `**${player}** joined **${server.name}** (${rt.players.size}/${server.max_players} online).`,
              color: 0x14b8a6,
            });
          }
          // Shared blacklist: kick immediately.
          const blocked = this.ctx.players.blacklistMatch(server, player);
          if (blocked) {
            this.ctx.players.recordHistory(serverId, player, 'blacklist_kick', `Blocked by shared blacklist${blocked.reason ? `: ${blocked.reason}` : ''}`);
            this.ctx.security.recordSecurityEvent('blacklist_kick', `${player} tried to join "${server.name}" but is on the shared blacklist`, null, null, false);
            void this.systemCommand(server, `kick ${player} You are on the server blacklist.`);
          } else if (server.lockdown_mode === 1) {
            this.ctx.players.recordHistory(serverId, player, 'lockdown_kick', 'Server is in lockdown mode');
            void this.systemCommand(server, `kick ${player} This server is temporarily in lockdown.`);
          } else if (server.anti_bot_enabled === 1 && server.anti_bot_whitelist_only === 1 && !this.ctx.players.whitelist(server).some((e) => e.name.toLowerCase() === player.toLowerCase())) {
            this.ctx.players.recordHistory(serverId, player, 'antibot_kick', 'Not on the whitelist (anti-bot whitelist-only mode)');
            this.ctx.security.recordSecurityEvent('antibot_kick', `Non-whitelisted player ${player} kicked from "${server.name}" (anti-bot whitelist-only mode)`, null, null, false);
            void this.systemCommand(server, `kick ${player} This server is in whitelist-only anti-bot mode.`);
          } else if (server.anti_bot_enabled === 1) {
            // Sliding 1-minute window of joins.
            rt.recentJoins = rt.recentJoins.filter((t) => now - t < 60_000);
            rt.recentJoins.push(now);
            const limit = Math.max(1, server.anti_bot_max_joins_per_minute || 8);
            if (rt.recentJoins.length > limit) {
              this.ctx.players.recordHistory(serverId, player, 'antibot_kick', `Join rate limit exceeded (${rt.recentJoins.length} joins in the last minute)`);
              this.ctx.security.recordSecurityEvent('antibot_kick', `Join-rate limit exceeded on "${server.name}" by ${player} (${rt.recentJoins.length} joins/min)`, null, null, false);
              void this.systemCommand(server, `kick ${player} Too many connections, please wait a minute and try again.`);
            }
          }
        }
      }
    }
    const leaveName = parseLeaveLine(line);
    if (leaveName) {
      const tracked = findTrackedPlayer(rt.players, leaveName);
      if (tracked) {
        rt.players.delete(tracked);
        changed = true;
        if (server) {
          const joinedAt = rt.joinTimes.get(tracked.toLowerCase());
          const minPlay = server.anti_bot_min_playtime_sec || 0;
          let detail = 'Left the game';
          if (joinedAt !== undefined && server.anti_bot_enabled === 1 && minPlay > 0 && Date.now() - joinedAt < minPlay * 1000) {
            const seconds = Math.round((Date.now() - joinedAt) / 1000);
            detail = `Left after only ${seconds}s (minimum playtime check: ${minPlay}s)`;
            this.ctx.security.recordSecurityEvent('antibot_quick_leave', `${tracked} left "${server.name}" after ${seconds}s (anti-bot minimum is ${minPlay}s)`, null, null, false);
          }
          rt.joinTimes.delete(tracked.toLowerCase());
          this.ctx.players.recordHistory(serverId, tracked, 'leave', detail);
        }
      }
    }
    if (listMatch) {
      const names: string[] = [];
      for (const part of listMatch[3]!.split(',')) {
        // Drop any leftover prompt/prefix noise around the name, then accept the first valid MC name token.
        const tokens = part
          .replace(/[^A-Za-z0-9_]+/g, ' ')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const name = tokens.find((t) => /^[A-Za-z0-9_]{1,16}$/.test(t));
        if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
      }
      const before = [...rt.players].join(',');
      if (names.join(',') !== before) {
        for (const old of rt.players) {
          if (!names.some((n) => n.toLowerCase() === old.toLowerCase())) rt.joinTimes.delete(old.toLowerCase());
        }
        rt.players = new Set(names);
        changed = true;
      }
    }
    // Player-level chat messages from muted players: remind them (the panel cannot cancel chat output).
    const chatMatch = /<([A-Za-z0-9_]{1,16})>\s/.exec(line);
    if (chatMatch && server) {
      const muted = this.ctx.players.activeMute(serverId, chatMatch[1]!);
      if (muted) {
        void this.systemCommand(server, `tell ${chatMatch[1]} You are muted${muted.reason ? `: ${muted.reason}` : ''}.`);
      }
    }
    if (changed && server) this.emitStatus(server, rt);
  }

  private emitStatusIfOnline(server: ServerRow | undefined, rt: ServerRuntime): void {
    if (!server) return;
    if (rt.phase !== 'online') return;
    this.emitStatus(server, rt);
  }

  /** Opens a stdin attach stream so console commands can be written to the server process. */
  private async openAttach(server: ServerRow, rt: ServerRuntime): Promise<void> {
    if (rt.attachStream || !server.container_id) return;
    try {
      const handle = await this.ctx.runtime.attach(server.container_id);
      rt.attachStream = handle.stream;
      rt.attachAbort = () => handle.abort();
      handle.stream.on('close', () => {
        if (rt.attachStream === handle.stream) {
          rt.attachStream = null;
          rt.attachAbort = null;
        }
      });
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not attach console stdin');
    }
  }

  /** Sends a console command. Throws 409 when the server is not running. */
  async sendCommand(server: ServerRow, command: string, actor?: BackupActor, audit = true): Promise<void> {
    if (server.install_state !== 'ready') throw conflict('The server is not installed yet', 'NOT_READY');
    const cmd = String(command ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) throw badRequest('Command cannot be empty');
    if (cmd.length > 500) throw badRequest('Command is too long (max 500 characters)');
    const rt = this.getRuntime(server.id);
    const status = await this.getStatus(server, { sample: false });
    if (status.containerState !== 'running') throw conflict('The server is not running', 'SERVER_NOT_RUNNING');
    if (!rt.attachStream) await this.openAttach(server, rt);
    if (!rt.attachStream) throw conflict('Console is not attached yet. Try again in a moment.', 'CONSOLE_UNAVAILABLE');
    rt.attachStream.write(cmd + '\n');
    if (audit) {
      this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.command', server, details: cmd, ip: actor?.ip ?? null });
    }
  }

  // ---------------------------------------------------------------- power actions

  async start(server: ServerRow, actor?: BackupActor): Promise<ServerStatus> {
    if (server.install_state !== 'ready') throw conflict('The server is not installed yet', 'NOT_READY');
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('An installation is in progress for this server', 'JOB_RUNNING');
    const pre = await this.getStatus(server, { sample: false });
    if (pre.containerState === 'running' || rt.phase === 'starting') throw conflict('The server is already running', 'ALREADY_RUNNING');
    await this.ensureContainer(server);
    rt.runId++;
    rt.crashRecordedRun = -1;
    rt.phase = 'starting';
    rt.players.clear();
    rt.onlineSince = null;
    rt.lastCrash = null;
    rt.lastStats = null;
    rt.history = [];
    rt.exitCode = null;
    rt.intendedStop = false;
    rt.lastInspect = 0;
    rt.lastTpsProbeAt = 0;
    rt.lastPlayerProbeAt = Date.now();
    rt.autoTpsProbeUntil = 0;
    rt.autoMsptProbeUntil = 0;
    rt.autoListProbeUntil = 0;
    rt.pendingTickTimes = null;
    const info = await this.ctx.runtime.inspectContainer(server.container_id!);
    rt.lastRestartCount = info?.restartCount ?? 0;
    rt.containerState = info?.state ?? 'created';
    this.emitStatus(server, rt);
    try {
      await this.ctx.runtime.startContainer(server.container_id!);
    } catch (err) {
      rt.phase = 'offline';
      rt.intendedStop = true;
      this.emitStatus(server, rt);
      throw err;
    }
    await this.openAttach(server, rt);
    try {
      await this.attachLogs(server, rt, LOG_TAIL_ON_ATTACH);
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Could not follow container logs');
    }
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.start', server, ip: actor?.ip ?? null });
    this.emitStatus(server, rt);
    return this.getStatus(server);
  }

  async stop(server: ServerRow, actor?: BackupActor): Promise<ServerStatus> {
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('An installation is in progress for this server', 'JOB_RUNNING');
    const status = await this.getStatus(server, { sample: false });
    if (status.containerState !== 'running' && status.containerState !== 'restarting') {
      rt.phase = 'offline';
      rt.players.clear();
      rt.intendedStop = true;
      this.emitStatus(server, rt);
      return this.getStatus(server);
    }
    rt.intendedStop = true;
    if (rt.probeTimer) {
      clearTimeout(rt.probeTimer);
      rt.probeTimer = null;
    }
    rt.autoTpsProbeUntil = 0;
    rt.autoMsptProbeUntil = 0;
    rt.autoListProbeUntil = 0;
    rt.pendingTickTimes = null;
    rt.phase = 'stopping';
    this.emitStatus(server, rt);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.stop', server, ip: actor?.ip ?? null });
    // Ask the server to stop gracefully through its console, then let Docker enforce the timeout.
    if (rt.attachStream) {
      try {
        rt.attachStream.write('stop\n');
      } catch {
        /* ignore */
      }
    }
    try {
      await this.ctx.runtime.stopContainer(server.container_id!, 30);
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Graceful stop failed, trying kill');
      try {
        await this.ctx.runtime.killContainer(server.container_id!);
      } catch {
        /* ignore */
      }
    }
    rt.phase = 'offline';
    rt.players.clear();
    rt.onlineSince = null;
    rt.lastStats = null;
    rt.lastInspect = 0;
    this.emitStatus(server, rt);
    return this.getStatus(server, { sample: false });
  }

  async restart(server: ServerRow, actor?: BackupActor): Promise<ServerStatus> {
    await this.stop(server, actor);
    return this.start(server, actor);
  }

  async kill(server: ServerRow, actor?: BackupActor): Promise<ServerStatus> {
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('An installation is in progress for this server', 'JOB_RUNNING');
    const status = await this.getStatus(server, { sample: false });
    rt.intendedStop = true;
    if (status.containerState === 'running' || status.containerState === 'restarting') {
      await this.ctx.runtime.killContainer(server.container_id!);
    }
    rt.phase = 'offline';
    rt.players.clear();
    rt.onlineSince = null;
    rt.lastStats = null;
    rt.lastInspect = 0;
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'server.kill', server, ip: actor?.ip ?? null });
    this.emitStatus(server, rt);
    return this.getStatus(server, { sample: false });
  }

  // ---------------------------------------------------------------- container spec / creation

  buildContainerSpec(server: ServerRow): ContainerSpec {
    const memory = server.ram_mb;
    const minHeap = Math.min(256, Math.max(64, Math.floor(memory / 4)));
    const jvm = [`-Xms${minHeap}M`, `-Xmx${memory}M`, '-Dfile.encoding=UTF-8'];
    if (server.aikar_flags === 1) jvm.push(...AIKAR_JVM_FLAGS);
    const customArgs = parseCustomJvmArgs(server.custom_jvm_args);
    if (customArgs.length) jvm.push(...customArgs);
    let args: string[];
    if (server.launch_mode === 'args' && server.args_file) {
      args = [];
      if (server.type === 'forge' || server.type === 'neoforge') args.push('@user_jvm_args.txt');
      args.push(`@${server.args_file}`, 'nogui');
    } else {
      args = ['-jar', server.jar_file || 'server.jar', 'nogui'];
    }
    const serverDir = this.serverDir(server.id);
    // One-click add-ons (Geyser, Voice Chat, BlueMap) need extra published ports. Match legacy rows
    // by Modrinth slug/title/filename too, because real Modrinth project ids are hashes.
    const addonRows = this.ctx.db
      .prepare('SELECT project_id, project_slug, project_title, filename, enabled FROM addons WHERE server_id = ?')
      .all(server.id) as Array<{ project_id: string | null; project_slug: string | null; project_title: string | null; filename: string | null; enabled: number }>;
    const extraPorts = bundlePortsFor(server, addonRows);
    const ports = [
      { hostPort: server.port, containerPort: 25565, protocol: 'tcp' as const },
      { hostPort: server.port, containerPort: 25565, protocol: 'udp' as const },
      ...extraPorts.filter((p) => !(p.hostPort === server.port)),
    ];
    return {
      name: `realmpanel-${server.id}`,
      image: javaImageFor(server.java_version),
      entrypoint: ['java'],
      cmd: [...jvm, ...args],
      env: ['HOME=/data', 'EULA=true'],
      workingDir: '/data',
      binds: [{ hostPath: serverDir, containerPath: '/data' }],
      memoryMb: memory,
      ports,
      labels: {
        'realmpanel.managed': 'true',
        'realmpanel.serverId': server.id,
        'realmpanel.userId': server.user_id,
        'realmpanel.mcVersion': server.mc_version,
        'realmpanel.maxPlayers': String(server.max_players),
      },
      user: this.containerUser(),
      tty: true,
      openStdin: true,
      restartPolicy: 'unless-stopped',
    };
  }

  /** Removes any container previously created for this server and creates a fresh one. */
  private async createContainer(server: ServerRow): Promise<string> {
    // The old container's log/attach streams must be dropped before it is removed so the new
    // container's watchers attach cleanly (important when recreating a running server for new ports).
    const rt = this.getRuntime(server.id);
    this.detachWatchers(rt);
    rt.lastInspect = 0;
    const stale = await this.ctx.runtime.listContainers(`realmpanel.serverId=${server.id}`).catch(() => []);
    for (const c of stale) await this.ctx.runtime.removeContainer(c.id, true).catch(() => undefined);
    if (server.container_id) await this.ctx.runtime.removeContainer(server.container_id, true).catch(() => undefined);
    const id = await this.ctx.runtime.createContainer(this.buildContainerSpec(server));
    server.container_id = id;
    this.ctx.db.prepare('UPDATE servers SET container_id = ?, updated_at = ? WHERE id = ?').run(id, nowIso(this.ctx.now()), server.id);
    return id;
  }

  /**
   * Removes the container and all log/console watchers so the next start creates a brand-new
   * container with current settings (used after a port change, because Docker port bindings are fixed
   * when a container is created). The server must be stopped.
   */
  async removeContainerForRecreate(serverId: string): Promise<void> {
    const rt = this.getRuntime(serverId);
    this.detachWatchers(rt);
    rt.lastInspect = 0;
    rt.containerState = null;
    rt.phase = 'offline';
    rt.exitCode = null;
    rt.players.clear();
    rt.lastStats = null;
    const stale = await this.ctx.runtime.listContainers(`realmpanel.serverId=${serverId}`).catch(() => []);
    for (const c of stale) await this.ctx.runtime.removeContainer(c.id, true).catch(() => undefined);
    this.ctx.db.prepare('UPDATE servers SET container_id = NULL WHERE id = ?').run(serverId);
  }

  private portsEqual(a: PortMapping[], b: PortMapping[]): boolean {
    const key = (p: PortMapping) => `${p.hostPort}:${p.containerPort}/${p.protocol}`;
    const left = a.map(key).sort();
    const right = b.map(key).sort();
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  private async ensureContainer(server: ServerRow): Promise<void> {
    const spec = this.buildContainerSpec(server);
    if (server.container_id) {
      const info = await this.ctx.runtime.inspectContainer(server.container_id).catch(() => null);
      if (info && info.labels['realmpanel.serverId'] === server.id && this.portsEqual(info.ports ?? [], spec.ports)) return;
    }
    await this.createContainer(server);
  }

  /**
   * Reconciles a server container's published ports with the currently enabled add-ons.
   * Running servers are restarted immediately so new ports are usable right away (and removed ports
   * are unpublished); stopped servers get their container recreated on the next start.
   */
  async syncAddonPorts(serverId: string): Promise<AddonPortSyncResult> {
    const initial = this.getServerRow(serverId);
    if (!initial || initial.install_state !== 'ready') return { changed: false, restarted: false, wasRunning: false };
    const rt = this.getRuntime(serverId);
    if (rt.job) return { changed: false, restarted: false, wasRunning: false };
    const desired = this.buildContainerSpec(initial).ports;
    const info = initial.container_id ? await this.ctx.runtime.inspectContainer(initial.container_id).catch(() => null) : null;
    const valid = Boolean(info && info.labels['realmpanel.serverId'] === serverId);
    if (!valid) {
      if (info) await this.removeContainerForRecreate(serverId);
      return { changed: false, restarted: false, wasRunning: false };
    }
    const wasRunning = ['running', 'restarting', 'starting'].includes(info!.state);
    if (this.portsEqual(info!.ports ?? [], desired)) return { changed: false, restarted: false, wasRunning };
    if (wasRunning) {
      await this.restart(this.getServerRow(serverId) ?? initial);
      rt.lastInspect = 0;
      return { changed: true, restarted: true, wasRunning };
    }
    await this.removeContainerForRecreate(serverId);
    return { changed: true, restarted: false, wasRunning };
  }

  // ---------------------------------------------------------------- install / version change

  /** Starts the initial installation in the background. The DB row must already exist with install_state='installing'. */
  startInstall(server: ServerRow, actor?: BackupActor, opts: { target?: InstallTarget; customJava?: number } = {}): void {
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('An installation is already running for this server', 'JOB_RUNNING');
    const target = opts.target ?? { type: server.type, mcVersion: server.mc_version, loaderVersion: server.loader_version };
    rt.job = { kind: 'install', progress: 'Queued', actor, customJava: opts.customJava };
    void this.executeInstall(server.id, target, 'install').finally(() => {
      const r = this.runtimes.get(server.id);
      if (r?.job?.kind === 'install') r.job = null;
    });
  }

  /** Switches an existing (stopped) server to another type/version. Forces a full backup first. */
  async changeVersion(server: ServerRow, target: InstallTarget, actor?: BackupActor): Promise<void> {
    if (server.install_state !== 'ready') throw conflict('The server is not ready yet. Wait for the installation to finish or retry it.', 'NOT_READY');
    if (target.type === 'custom') throw badRequest('Use the custom jar upload when creating a server');
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('Another installation is already running for this server', 'JOB_RUNNING');
    const status = await this.getStatus(server, { sample: false });
    if (status.containerState === 'running' || rt.phase !== 'offline') {
      throw conflict('Stop the server before changing its version or type.', 'SERVER_RUNNING');
    }
    // Validate the target synchronously so invalid requests fail fast with a clear message.
    await resolveDownload(target.type, target.mcVersion, target.loaderVersion, this.ctx.fetchImpl);
    rt.job = { kind: 'change', progress: 'Queued', actor };
    this.ctx.db.prepare("UPDATE servers SET install_state = 'installing', install_progress = 'Queued', install_error = NULL WHERE id = ?").run(server.id);
    this.emitStatus(this.getServerRow(server.id) ?? server, rt);
    void this.executeInstall(server.id, target, 'change').finally(() => {
      const r = this.runtimes.get(server.id);
      if (r?.job?.kind === 'change') r.job = null;
    });
  }

  private async writeIfAbsent(file: string, content: string): Promise<void> {
    if (!fs.existsSync(file)) await fs.promises.writeFile(file, content, 'utf8');
  }

  private async downloadFile(
    url: string,
    dest: string,
    expected: DownloadOptions,
    onProgress: (pct: number | null) => void,
  ): Promise<void> {
    let res: Response;
    try {
      res = await this.ctx.fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(30 * 60 * 1000),
      });
    } catch (err) {
      throw new Error(`Download failed: ${(err as Error).message}`);
    }
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} from ${new URL(url).host}`);
    const total = Number(res.headers.get('content-length') || 0);
    const hashes = {
      sha256: expected.sha256 ? crypto.createHash('sha256') : null,
      sha1: expected.sha1 ? crypto.createHash('sha1') : null,
      md5: expected.md5 ? crypto.createHash('md5') : null,
    };
    let received = 0;
    let lastReport = 0;
    onProgress(total ? 0 : null);
    const meter = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        hashes.sha256?.update(chunk);
        hashes.sha1?.update(chunk);
        hashes.md5?.update(chunk);
        received += chunk.length;
        const now = Date.now();
        if (now - lastReport > 400) {
          lastReport = now;
          onProgress(total ? Math.min(100, Math.round((received / total) * 100)) : null);
        }
        cb(null, chunk);
      },
    });
    const { Readable } = await import('node:stream');
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, fs.createWriteStream(dest));
    const digest = (h: crypto.Hash | null) => (h ? h.digest('hex') : null);
    const got256 = digest(hashes.sha256);
    const got1 = digest(hashes.sha1);
    const gotMd5 = digest(hashes.md5);
    if (expected.sha256 && got256 !== expected.sha256.toLowerCase()) {
      await fs.promises.rm(dest, { force: true });
      throw new Error('Checksum verification failed (SHA-256 mismatch). The download may be corrupted.');
    }
    if (!expected.sha256 && expected.sha1 && got1 !== expected.sha1.toLowerCase()) {
      await fs.promises.rm(dest, { force: true });
      throw new Error('Checksum verification failed (SHA-1 mismatch). The download may be corrupted.');
    }
    if (!expected.sha256 && !expected.sha1 && expected.md5 && gotMd5 !== expected.md5.toLowerCase()) {
      await fs.promises.rm(dest, { force: true });
      throw new Error('Checksum verification failed (MD5 mismatch). The download may be corrupted.');
    }
    onProgress(100);
  }

  private async executeInstall(serverId: string, target: InstallTarget, mode: 'install' | 'change'): Promise<void> {
    const rt = this.getRuntime(serverId);
    const initialRow = this.getServerRow(serverId);
    if (!initialRow) return;
    const serverDir = this.serverDir(serverId);
    const internalDir = path.join(serverDir, INTERNAL_DIR);
    let lastProgressAt = 0;

    const setProgress = (text: string, force = false) => {
      const now = Date.now();
      if (!force && now - lastProgressAt < 250) return;
      lastProgressAt = now;
      this.ctx.db.prepare('UPDATE servers SET install_progress = ? WHERE id = ?').run(text.slice(0, 200), serverId);
      const row = this.getServerRow(serverId);
      if (row) this.emitStatus(row, rt);
    };

    try {
      await fs.promises.mkdir(internalDir, { recursive: true });
      const actor = rt.job?.actor;

      if (mode === 'change') {
        setProgress('Creating forced full backup before switching', true);
        this.pushLog(serverId, '[RealmPanel] Creating a full backup before switching versions...');
        const backup = await this.ctx.backups.create(initialRow, 'pre_change', {
          note: `Automatic backup before switching to ${TYPE_LABELS[target.type]} ${target.mcVersion}`,
          actor,
        });
        this.pushLog(serverId, `[RealmPanel] Backup created: ${backup.filename}`);
      }

      let info: DownloadInfo | null = null;
      let javaVersion = 0;
      setProgress('Resolving download', true);
      if (target.type === 'custom') {
        javaVersion = rt.job?.customJava ?? 0;
        if (!isSupportedJava(javaVersion)) throw new Error('Unsupported Java version for custom jar');
        if (!fs.existsSync(path.join(internalDir, 'upload.jar'))) throw new Error('Uploaded jar file not found');
      } else {
        // Paper/Purpur store a display-only "build N" label in loader_version; only mod loaders take a loader argument.
        const requestedLoader = target.type === 'fabric' || target.type === 'forge' || target.type === 'neoforge' ? target.loaderVersion : null;
        info = await resolveDownload(target.type, target.mcVersion, requestedLoader, this.ctx.fetchImpl);
        javaVersion = info.javaVersion;
      }
      const image = javaImageFor(javaVersion);

      setProgress(`Preparing Java runtime (${image})`, true);
      this.pushLog(serverId, `[RealmPanel] Using ${image} (Java ${javaVersion}) for ${TYPE_LABELS[target.type]} ${target.mcVersion}`);
      await this.ctx.runtime.pullImage(image, (msg) => {
        if (/Downloading|Extracting|Pull complete|Pulling|Pulled|Already exists/i.test(msg)) setProgress(`Docker: ${msg}`);
      });
      setProgress(`Java runtime ready (${image})`, true);

      if (info) {
        const part = path.join(internalDir, 'download.part');
        await fs.promises.rm(part, { force: true });
        this.pushLog(serverId, `[RealmPanel] Downloading ${info.filename}...`);
        await this.downloadFile(info.url, part, { sha256: info.sha256, sha1: info.sha1, md5: info.md5 }, (pct) => {
          setProgress(pct === null ? `Downloading ${info.filename}` : `Downloading ${info.filename} (${pct}%)`);
        });
        if (info.installer) {
          await fs.promises.rename(part, path.join(internalDir, 'installer.jar'));
        } else {
          await fs.promises.rename(part, path.join(serverDir, 'server.jar'));
        }
        this.pushLog(serverId, `[RealmPanel] Download complete and verified: ${info.filename}`);
      } else {
        await fs.promises.rename(path.join(internalDir, 'upload.jar'), path.join(serverDir, 'server.jar'));
        this.pushLog(serverId, '[RealmPanel] Custom server jar installed as server.jar');
      }

      setProgress('Writing base configuration', true);
      await this.writeIfAbsent(path.join(serverDir, 'eula.txt'), 'eula=true\n');
      await this.writeIfAbsent(path.join(serverDir, 'ops.json'), '[]\n');
      await this.writeIfAbsent(path.join(serverDir, 'whitelist.json'), '[]\n');
      await this.writeIfAbsent(path.join(serverDir, 'banned-players.json'), '[]\n');
      await this.writeIfAbsent(path.join(serverDir, 'banned-ips.json'), '[]\n');
      const propsPath = path.join(serverDir, 'server.properties');
      if (!fs.existsSync(propsPath)) {
        // Re-read the row so world settings saved while the download was running (templates, seed) are kept.
        const propRow = this.getServerRow(serverId) ?? initialRow;
        const props = buildServerProperties({
          port: propRow.port,
          motd: propRow.motd,
          maxPlayers: propRow.max_players,
          difficulty: propRow.difficulty,
          gamemode: propRow.gamemode,
          worldType: (propRow.world_type as WorldTypeOption) || 'normal',
          flatLayers: propRow.flat_layers,
          onlineMode: propRow.online_mode === 1,
          mcVersion: target.mcVersion,
          type: target.type,
        });
        await fs.promises.writeFile(propsPath, props, 'utf8');
      }

      let launchMode: LaunchMode = 'jar';
      let jarFile = 'server.jar';
      let argsFile: string | null = null;

      if (info?.installer) {
        setProgress(`Running the ${TYPE_LABELS[target.type]} installer (this can take a few minutes)`, true);
        this.pushLog(serverId, `[RealmPanel] Running the ${TYPE_LABELS[target.type]} installer. This can take a few minutes...`);
        let lastInstallerProgress = 0;
        const res = await this.ctx.runtime.runOneShot(
          {
            image,
            entrypoint: ['java'],
            cmd: ['-Djava.awt.headless=true', '-jar', `/data/${INTERNAL_DIR}/installer.jar`, '--installServer'],
            workingDir: '/data',
            binds: [{ hostPath: serverDir, containerPath: '/data' }],
            env: ['HOME=/data'],
            user: this.containerUser(),
            timeoutMs: 15 * 60 * 1000,
          },
          (line) => {
            const clean = cleanLogLine(line);
            this.pushLog(serverId, clean);
            if (Date.now() - lastInstallerProgress > 800) {
              lastInstallerProgress = Date.now();
              setProgress(`${TYPE_LABELS[target.type]} installer: ${clean.slice(0, 130)}`, true);
            }
          },
        );
        await fs.promises.rm(path.join(internalDir, 'installer.jar'), { force: true });
        if (res.exitCode !== 0) {
          const tail = res.output.split('\n').slice(-8).join(' | ');
          throw new Error(`${TYPE_LABELS[target.type]} installer failed (exit code ${res.exitCode}). ${tail}`.slice(0, 600));
        }
        launchMode = info.launchMode;
        if (launchMode === 'args' && info.argsFile) {
          argsFile = info.argsFile;
          const argsPath = path.join(serverDir, ...argsFile.split('/'));
          if (!fs.existsSync(argsPath)) {
            if (this.ctx.runtime.kind === 'fake') {
              await fs.promises.mkdir(path.dirname(argsPath), { recursive: true });
              await fs.promises.writeFile(argsPath, '# placeholder created by the RealmPanel simulation runtime\n');
            } else {
              throw new Error(`The installer finished but ${argsFile} was not generated`);
            }
          }
          await this.writeIfAbsent(path.join(serverDir, 'user_jvm_args.txt'), '# Add custom JVM arguments here, one per line.\n');
          jarFile = 'server.jar';
        } else {
          jarFile = info.jarFile;
          argsFile = null;
          const jarPath = path.join(serverDir, jarFile);
          if (!fs.existsSync(jarPath)) {
            if (this.ctx.runtime.kind === 'fake') await fs.promises.writeFile(jarPath, 'placeholder created by the RealmPanel simulation runtime');
            else throw new Error(`The installer finished but ${jarFile} was not generated`);
          }
        }
        this.pushLog(serverId, `[RealmPanel] ${TYPE_LABELS[target.type]} installer finished.`);
      }

      setProgress('Creating server container', true);
      const now = nowIso(this.ctx.now());
      const newRow: ServerRow = {
        ...initialRow,
        type: target.type,
        mc_version: target.mcVersion,
        loader_version: info?.loaderVersion ?? (target.type === 'custom' ? null : target.loaderVersion),
        java_version: javaVersion,
        launch_mode: launchMode,
        jar_file: jarFile,
        args_file: argsFile,
        addon_kind: addonKindFor(target.type),
        install_state: 'ready',
        install_progress: null,
        install_error: null,
        previous_version:
          mode === 'change'
            ? `${TYPE_LABELS[initialRow.type]} ${initialRow.mc_version}${initialRow.loader_version ? ` (${initialRow.loader_version})` : ''}`
            : initialRow.previous_version,
        updated_at: now,
      };
      this.detachWatchers(rt);
      rt.containerState = null;
      rt.lastInspect = 0;
      rt.logBuffer = [];
      await this.createContainer(newRow);
      this.ctx.db
        .prepare(
          `UPDATE servers SET type = ?, mc_version = ?, loader_version = ?, java_version = ?, launch_mode = ?, jar_file = ?, args_file = ?,
             container_id = ?, addon_kind = ?, install_state = 'ready', install_progress = NULL, install_error = NULL,
             previous_version = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          newRow.type,
          newRow.mc_version,
          newRow.loader_version,
          newRow.java_version,
          newRow.launch_mode,
          newRow.jar_file,
          newRow.args_file,
          newRow.container_id,
          newRow.addon_kind,
          newRow.previous_version,
          newRow.updated_at,
          serverId,
        );

      rt.phase = 'offline';
      rt.players.clear();
      rt.onlineSince = null;
      rt.lastCrash = null;
      rt.lastStats = null;
      rt.history = [];
      rt.intendedStop = true;
      rt.containerState = 'created';
      rt.lastRestartCount = 0;
      rt.job = rt.job ? { ...rt.job, progress: 'Done' } : null;

      const finalRow = this.getServerRow(serverId) ?? newRow;
      if (mode === 'change') {
        this.ctx.audit.log({
          user: actor?.user ?? null,
          action: 'server.version_change',
          server: finalRow,
          details: `${TYPE_LABELS[initialRow.type]} ${initialRow.mc_version} -> ${TYPE_LABELS[newRow.type]} ${newRow.mc_version}${newRow.loader_version ? ` (${newRow.loader_version})` : ''}`,
          ip: actor?.ip ?? null,
        });
      } else {
        this.ctx.audit.log({
          user: actor?.user ?? null,
          action: 'server.install',
          server: finalRow,
          details: `Installed ${TYPE_LABELS[target.type]} ${target.mcVersion} with Java ${javaVersion}`,
          ip: actor?.ip ?? null,
        });
      }
      this.pushLog(serverId, '[RealmPanel] Installation complete. You can start the server now.');
      this.emitStatus(finalRow, rt);
    } catch (err) {
      const message = (err as Error).message || 'Installation failed';
      this.ctx.log?.error?.({ err, serverId }, 'Server install job failed');
      this.pushLog(serverId, `[RealmPanel] ERROR: ${message}`);
      await this.handleInstallFailure(serverId, mode, message);
    }
  }

  private async handleInstallFailure(serverId: string, mode: 'install' | 'change', message: string): Promise<void> {
    const server = this.getServerRow(serverId);
    if (!server) return;
    const rt = this.getRuntime(serverId);
    const actor = rt.job?.actor;
    let state: InstallState = 'failed';
    if (mode === 'change') {
      let rolledBack = false;
      try {
        this.detachWatchers(rt);
        await this.createContainer({ ...server });
        rolledBack = true;
      } catch (err) {
        this.ctx.log?.warn?.({ err, serverId }, 'Could not restore the previous container after a failed version change');
      }
      if (rolledBack) {
        state = 'ready';
        this.ctx.db
          .prepare("UPDATE servers SET install_state = 'ready', install_progress = NULL, install_error = ? WHERE id = ?")
          .run(`Version change failed: ${message}`.slice(0, 500), serverId);
        rt.phase = 'offline';
        rt.containerState = 'created';
        rt.intendedStop = true;
      } else {
        this.ctx.db
          .prepare("UPDATE servers SET install_state = 'failed', install_progress = NULL, install_error = ? WHERE id = ?")
          .run(message.slice(0, 500), serverId);
      }
    } else {
      this.ctx.db
        .prepare("UPDATE servers SET install_state = 'failed', install_progress = NULL, install_error = ? WHERE id = ?")
        .run(message.slice(0, 500), serverId);
    }
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'server.install_failed',
      server,
      details: `${mode === 'change' ? 'Version change' : 'Install'} failed (${state}): ${message}`.slice(0, 600),
      ip: actor?.ip ?? null,
    });
    this.emitStatus(this.getServerRow(serverId) ?? server, rt);
  }

  // ---------------------------------------------------------------- delete

  async deleteServer(server: ServerRow, actor?: BackupActor): Promise<void> {
    const rt = this.getRuntime(server.id);
    if (rt.job) throw conflict('Wait for the running installation job to finish before deleting this server', 'JOB_RUNNING');
    rt.shuttingDown = true;
    this.detachWatchers(rt);
    try {
      const stale = await this.ctx.runtime.listContainers(`realmpanel.serverId=${server.id}`).catch(() => []);
      for (const c of stale) await this.ctx.runtime.removeContainer(c.id, true).catch(() => undefined);
      if (server.container_id) await this.ctx.runtime.removeContainer(server.container_id, true).catch(() => undefined);
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId: server.id }, 'Failed to remove container while deleting server');
    }
    // Best effort: remove uploaded Drive copies as well.
    if (this.ctx.drive.isConnected()) {
      const rows = this.ctx.db.prepare('SELECT drive_file_id FROM backups WHERE server_id = ? AND drive_file_id IS NOT NULL').all(server.id) as Array<{ drive_file_id: string }>;
      for (const row of rows) {
        await this.ctx.drive.deleteFile(row.drive_file_id).catch(() => undefined);
      }
    }
    rmrf(this.backupsDir(server.id));
    rmrf(this.serverDir(server.id));
    this.ctx.db.prepare('DELETE FROM servers WHERE id = ?').run(server.id);
    this.runtimes.delete(server.id);
    this.ctx.audit.log({
      user: actor?.user ?? null,
      action: 'server.delete',
      server,
      details: `Deleted server "${server.name}" (${TYPE_LABELS[server.type]} ${server.mc_version}) and all of its files and backups`,
      ip: actor?.ip ?? null,
    });
  }

  backupsDir(serverId: string): string {
    return path.join(this.ctx.config.dataDir, 'backups', serverId);
  }

  // ---------------------------------------------------------------- creation helpers

  /** Returns true when nothing is listening on the TCP port on this host. */
  async isPortFree(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => {
        srv.close(() => resolve(true));
      });
      srv.listen({ port, host: '0.0.0.0', exclusive: true });
    });
  }

  portUsedInPanel(port: number): boolean {
    const row = this.ctx.db.prepare('SELECT id FROM servers WHERE port = ? LIMIT 1').get(port) as { id: string } | undefined;
    return Boolean(row);
  }

  /** Finds the first free port starting at 25565 (DB + host bind check). */
  async suggestPort(): Promise<number> {
    for (let port = 25565; port <= 25665; port++) {
      if (this.portUsedInPanel(port)) continue;
      if (await this.isPortFree(port)) return port;
    }
    // Fall back to an OS-assigned free port.
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen({ port: 0, host: '0.0.0.0' }, () => {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 25565;
        srv.close(() => resolve(port));
      });
    });
  }

  /** Builds a DB row for a new server (not inserted). */
  newServerRow(input: {
    userId: string;
    name: string;
    type: ServerType;
    mcVersion: string;
    loaderVersion: string | null;
    javaVersion: number;
    ramMb: number;
    port: number;
    maxPlayers: number;
    motd: string;
    onlineMode: boolean;
    difficulty: string;
    gamemode: string;
    worldType: WorldTypeOption;
    flatLayers: string | null;
  }): ServerRow {
    const now = nowIso(this.ctx.now());
    return {
      id: newId(),
      user_id: input.userId,
      name: input.name,
      type: input.type,
      mc_version: input.mcVersion,
      loader_version: input.type === 'custom' ? null : input.loaderVersion,
      java_version: input.javaVersion,
      ram_mb: input.ramMb,
      port: input.port,
      max_players: input.maxPlayers,
      motd: input.motd,
      online_mode: input.onlineMode ? 1 : 0,
      difficulty: input.difficulty,
      gamemode: input.gamemode,
      world_type: input.worldType,
      flat_layers: input.worldType === 'superflat' ? input.flatLayers ?? 'bedrock:1, dirt:2, grass_block:1' : input.flatLayers,
      launch_mode: 'jar',
      jar_file: 'server.jar',
      args_file: null,
      container_id: null,
      install_state: 'installing',
      install_progress: 'Queued',
      install_error: null,
      addon_kind: addonKindFor(input.type),
      auto_backup_enabled: 1,
      auto_backup_time: '04:00',
      auto_backup_retention: 7,
      next_auto_backup_at: null,
      drive_backup_enabled: 0,
      drive_retention: 5,
      previous_version: null,
      created_at: now,
      updated_at: now,
      world_seed: null,
      world_template: null,
      aikar_flags: 0,
      custom_jvm_args: null,
      motd_icon: null,
      discord_webhook: null,
      alert_crash: 1,
      alert_join: 0,
      alert_security: 1,
      crash_restart_enabled: 0,
      crash_restart_max: 3,
      crash_restart_window_min: 10,
      anti_bot_enabled: 0,
      anti_bot_max_joins_per_minute: 8,
      anti_bot_min_playtime_sec: 30,
      anti_bot_whitelist_only: 0,
      proxy_mode: 'none',
      proxy_secret: null,
      lockdown_mode: 0,
      whitelist_enforced: 0,
      max_connections_per_ip: 0,
      connection_throttle_ms: 0,
      encrypt_backups: 0,
    };
  }

  insertServer(row: ServerRow): void {
    ensureDir(this.serverDir(row.id));
    this.ctx.db
      .prepare(
        `INSERT INTO servers (id, user_id, name, type, mc_version, loader_version, java_version, ram_mb, port, max_players, motd,
           online_mode, difficulty, gamemode, world_type, flat_layers, launch_mode, jar_file, args_file, container_id,
           install_state, install_progress, install_error, addon_kind, auto_backup_enabled, auto_backup_time, auto_backup_retention,
           next_auto_backup_at, drive_backup_enabled, drive_retention, previous_version, created_at, updated_at)
         VALUES (@id, @user_id, @name, @type, @mc_version, @loader_version, @java_version, @ram_mb, @port, @max_players, @motd,
           @online_mode, @difficulty, @gamemode, @world_type, @flat_layers, @launch_mode, @jar_file, @args_file, @container_id,
           @install_state, @install_progress, @install_error, @addon_kind, @auto_backup_enabled, @auto_backup_time, @auto_backup_retention,
           @next_auto_backup_at, @drive_backup_enabled, @drive_retention, @previous_version, @created_at, @updated_at)`,
      )
      .run(row);
  }

  /** Validates world type + flat layers and returns them normalized. */
  normalizeWorld(worldType: string, flatLayers: string | null | undefined): { worldType: WorldTypeOption; flatLayers: string | null } {
    if (worldType !== 'normal' && worldType !== 'flat' && worldType !== 'superflat') throw badRequest('World type must be normal, flat or superflat');
    if (worldType !== 'superflat') return { worldType, flatLayers: null };
    const layers = parseFlatLayers(flatLayers);
    return { worldType, flatLayers: layers.map((l) => `${l.block}:${l.height}`).join(', ') };
  }

  // ---------------------------------------------------------------- server.properties

  private propsPath(serverId: string): string {
    return path.join(this.serverDir(serverId), 'server.properties');
  }

  async readProperties(server: ServerRow): Promise<{ raw: string; map: Record<string, string>; entries: Array<[string, string]>; exists: boolean }> {
    const file = this.propsPath(server.id);
    let raw = '';
    let exists = false;
    try {
      raw = await fs.promises.readFile(file, 'utf8');
      exists = true;
    } catch {
      raw = buildServerProperties({
        port: server.port,
        motd: server.motd,
        maxPlayers: server.max_players,
        difficulty: server.difficulty,
        gamemode: server.gamemode,
        worldType: (server.world_type as WorldTypeOption) || 'normal',
        flatLayers: server.flat_layers,
        onlineMode: server.online_mode === 1,
        mcVersion: server.mc_version,
        type: server.type,
      });
    }
    const parsed = parseProperties(raw);
    return { raw, map: parsed.map, entries: parsed.entries, exists };
  }

  /** Reads a JSON list file (whitelist.json, ops.json, banned-players.json) defensively. */
  readJsonList(file: string): Array<Record<string, unknown>> {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(data) ? (data.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>) : [];
    } catch {
      return [];
    }
  }
}

export function serverTypeLabel(type: ServerType): string {
  return TYPE_LABELS[type] ?? slugify(type);
}
