import fs from 'node:fs';
import os from 'node:os';
import { APP_VERSION, type AppConfig } from '../config.js';
import type { ContainerRuntime } from '../runtime/types.js';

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
  uptimeSeconds: number;
  hostname: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  panelVersion: string;
  dataDir: string;
  docker: { ok: boolean; version: string | null; runtime: string };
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
