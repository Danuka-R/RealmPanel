import fs from 'node:fs';
import os from 'node:os';
import { APP_VERSION, type AppConfig } from '../config.js';
import type { ContainerRuntime } from '../runtime/types.js';

export interface SwapStats {
  totalMb: number;
  usedMb: number;
  freeMb: number;
  percent: number;
  /** True when an Owner/Admin is signed in and system operations are available. */
  canManage: boolean;
  /** True when system operations (the privileged helper) are enabled on this install. */
  systemOpsEnabled: boolean;
  /** True only for Owner/Admin accounts (custom roles with panel permissions cannot manage swap). */
  ownerAdminOnly: boolean;
  swapfile: {
    exists: boolean;
    sizeMb: number | null;
    active: boolean;
  };
}

export interface SystemStats {
  cpuPercent: number;
  cpuCount: number;
  cpuModel: string;
  loadAvg: number[];
  totalMemMb: number;
  usedMemMb: number;
  diskTotalGb: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskUsePercent: number;
  swap: SwapStats;
  uptimeSeconds: number;
  hostname: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  panelVersion: string;
  dataDir: string;
  docker: { ok: boolean; version: string | null; runtime: string };
}

export const SWAP_FILE_PATH = '/swapfile';

/** Extracts SwapTotal and SwapFree (in kB) from the contents of /proc/meminfo. */
export function parseMeminfoSwap(text: string): { totalKb: number; freeKb: number } {
  let totalKb = 0;
  let freeKb = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s*(SwapTotal|SwapFree):\s*(\d+)\s*kB/i.exec(line);
    if (!match) continue;
    const kb = Number(match[2]);
    if (!Number.isFinite(kb) || kb < 0) continue;
    if (match[1]!.toLowerCase() === 'swaptotal') totalKb = kb;
    else freeKb = kb;
  }
  return { totalKb, freeKb: Math.min(freeKb, totalKb) };
}

export interface ProcSwapEntry {
  filename: string;
  type: string;
  sizeKb: number;
  usedKb: number;
  priority: number;
}

/** Parses /proc/swaps (header line followed by "filename type size used priority"). */
export function parseProcSwaps(text: string): ProcSwapEntry[] {
  const entries: ProcSwapEntry[] = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (const line of lines.slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    const sizeKb = Number(parts[2]);
    const usedKb = Number(parts[3]);
    const priority = Number(parts[4]);
    if (!parts[0] || !parts[1]) continue;
    entries.push({
      filename: parts[0],
      type: parts[1],
      sizeKb: Number.isFinite(sizeKb) && sizeKb > 0 ? sizeKb : 0,
      usedKb: Number.isFinite(usedKb) && usedKb > 0 ? usedKb : 0,
      priority: Number.isFinite(priority) ? priority : 0,
    });
  }
  return entries;
}

let lastCpuSample: { idle: number; total: number } | null = null;

/** CPU usage percentage derived from os.cpus() time deltas. Works on Linux, macOS and Windows. */
export function cpuUsagePercent(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  const prev = lastCpuSample;
  lastCpuSample = { idle, total };
  if (!prev) {
    // First call: average since boot.
    return total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0;
  }
  const idleDelta = idle - prev.idle;
  const totalDelta = total - prev.total;
  if (totalDelta <= 0) return 0;
  return Math.round((1 - idleDelta / totalDelta) * 1000) / 10;
}

export async function getSystemStats(config: AppConfig, runtime: ContainerRuntime): Promise<SystemStats> {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpus = os.cpus();
  let diskTotal = 0;
  let diskFree = 0;
  try {
    const st = await fs.promises.statfs(config.dataDir);
    diskTotal = st.blocks * st.bsize;
    diskFree = st.bavail * st.bsize;
  } catch {
    diskTotal = 0;
    diskFree = 0;
  }
  const diskUsed = Math.max(0, diskTotal - diskFree);
  const round1 = (n: number) => Math.round(n * 10) / 10;

  // Swap usage comes from /proc/meminfo; /proc/swaps and /swapfile tell us whether
  // the swap is RealmPanel's own managed swap file (other devices are never touched).
  let meminfoText = '';
  try {
    meminfoText = await fs.promises.readFile('/proc/meminfo', 'utf8');
  } catch {
    meminfoText = '';
  }
  const swapKb = parseMeminfoSwap(meminfoText);
  const swapTotalMb = Math.round(swapKb.totalKb / 1024);
  const swapUsedMb = Math.max(0, Math.round((swapKb.totalKb - swapKb.freeKb) / 1024));
  const swapFreeMb = Math.max(0, swapTotalMb - swapUsedMb);
  const swapPercent = swapKb.totalKb > 0 ? round1(((swapKb.totalKb - swapKb.freeKb) / swapKb.totalKb) * 100) : 0;

  let procSwapsText = '';
  try {
    procSwapsText = await fs.promises.readFile('/proc/swaps', 'utf8');
  } catch {
    procSwapsText = '';
  }
  const activeSwapfile = parseProcSwaps(procSwapsText).find((e) => e.filename === SWAP_FILE_PATH);
  let swapfileExists = false;
  let swapfileSizeMb: number | null = null;
  try {
    const st = await fs.promises.stat(SWAP_FILE_PATH);
    if (st.isFile()) {
      swapfileExists = true;
      swapfileSizeMb = round1(st.size / (1024 * 1024));
    }
  } catch {
    // No /swapfile (or not readable): fall back to the /proc/swaps entry below.
  }
  if (!swapfileExists && activeSwapfile) {
    swapfileExists = true;
    swapfileSizeMb = round1(activeSwapfile.sizeKb / 1024);
  }

  let dockerOk = false;
  let dockerVersion: string | null = null;
  try {
    dockerOk = await runtime.ping();
    if (dockerOk) dockerVersion = await runtime.version();
  } catch {
    dockerOk = false;
  }
  return {
    cpuPercent: cpuUsagePercent(),
    cpuCount: cpus.length,
    cpuModel: cpus[0]?.model?.trim() ?? 'Unknown CPU',
    loadAvg: os.loadavg().map((n) => Math.round(n * 100) / 100),
    totalMemMb: Math.round(totalMem / (1024 * 1024)),
    usedMemMb: Math.round((totalMem - freeMem) / (1024 * 1024)),
    diskTotalGb: round1(diskTotal / (1024 * 1024 * 1024)),
    diskUsedGb: round1(diskUsed / (1024 * 1024 * 1024)),
    diskFreeGb: round1(diskFree / (1024 * 1024 * 1024)),
    diskUsePercent: diskTotal > 0 ? round1((diskUsed / diskTotal) * 100) : 0,
    swap: {
      totalMb: swapTotalMb,
      usedMb: swapUsedMb,
      freeMb: swapFreeMb,
      percent: swapPercent,
      canManage: false,
      systemOpsEnabled: false,
      ownerAdminOnly: false,
      swapfile: {
        exists: swapfileExists,
        sizeMb: swapfileSizeMb,
        active: Boolean(activeSwapfile),
      },
    },
    uptimeSeconds: Math.round(os.uptime()),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    nodeVersion: process.version,
    panelVersion: APP_VERSION,
    dataDir: config.dataDir,
    docker: { ok: dockerOk, version: dockerVersion, runtime: runtime.kind },
  };
}
