import Docker from 'dockerode';
import { PassThrough, Readable } from 'node:stream';
import type {
  AttachHandle,
  ContainerInfo,
  ContainerRuntime,
  ContainerSpec,
  ContainerStats,
  LogHandle,
  OneShotResult,
  OneShotSpec,
} from './types.js';

function mapState(status: string | undefined): string {
  switch ((status || '').toLowerCase()) {
    case 'running':
    case 'created':
    case 'paused':
    case 'restarting':
    case 'removing':
    case 'exited':
    case 'dead':
      return status!.toLowerCase();
    default:
      return status ? status.toLowerCase() : 'exited';
  }
}

function toInfo(inspect: Docker.ContainerInspectInfo): ContainerInfo {
  const state = inspect.State || {};
  const ports: ContainerInfo['ports'] = [];
  const bindings = inspect.HostConfig?.PortBindings ?? {};
  for (const [key, entries] of Object.entries(bindings)) {
    const match = /^(\d+)\/(tcp|udp)$/i.exec(key);
    if (!match) continue;
    const containerPort = Number(match[1]);
    const protocol = match[2]!.toLowerCase() as 'tcp' | 'udp';
    const list = (Array.isArray(entries) ? entries : []) as Array<{ HostPort?: string }>;
    for (const entry of list) {
      const hostPort = Number(entry.HostPort);
      if (Number.isInteger(hostPort) && hostPort > 0) {
        ports.push({ hostPort, containerPort, protocol });
      }
    }
  }
  return {
    id: inspect.Id,
    name: (inspect.Name || '').replace(/^\//, ''),
    state: mapState(state.Status),
    exitCode: typeof state.ExitCode === 'number' ? state.ExitCode : null,
    restartCount: typeof inspect.RestartCount === 'number' ? inspect.RestartCount : 0,
    startedAt: state.StartedAt && !state.StartedAt.startsWith('0001-') ? state.StartedAt : null,
    finishedAt: state.FinishedAt && !state.FinishedAt.startsWith('0001-') ? state.FinishedAt : null,
    image: inspect.Config?.Image ?? null,
    labels: inspect.Config?.Labels ?? {},
    ports,
  };
}

/** Real container runtime backed by the Docker Engine API (through dockerode). */
export class DockerRuntime implements ContainerRuntime {
  readonly kind = 'docker' as const;
  private readonly docker: Docker;
  private readonly socketPath: string | null;

  constructor(socketPath: string | null) {
    this.socketPath = socketPath;
    if (socketPath) {
      this.docker = new Docker({ socketPath });
    } else if (process.platform === 'win32') {
      this.docker = new Docker({ socketPath: '//./pipe/docker_engine' });
    } else {
      this.docker = new Docker({ socketPath: '/var/run/docker.sock' });
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.docker.ping();
      return true;
    } catch {
      return false;
    }
  }

  async version(): Promise<string | null> {
    try {
      const v = await this.docker.version();
      return v.Version ?? null;
    } catch {
      return null;
    }
  }

  async pullImage(image: string, onProgress?: (message: string) => void): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream) => {
        if (err) return reject(err);
        let last = '';
        let settled = false;
        this.docker.modem.followProgress(
          stream as unknown as Parameters<Docker['modem']['followProgress']>[0],
          (finishErr: Error | null) => {
            if (settled) return;
            settled = true;
            if (finishErr) reject(finishErr);
            else resolve();
          },
          (event: { status?: string; id?: string; error?: string }) => {
            if (event.error) {
              last = event.error;
              return;
            }
            const line = [event.status, event.id].filter(Boolean).join(' ');
            if (line && line !== last) {
              last = line;
              onProgress?.(line);
            }
          },
        );
      });
    });
  }

  async createContainer(spec: ContainerSpec): Promise<string> {
    const memoryBytes = Math.floor(spec.memoryMb * 1024 * 1024);
    const exposedPorts: Record<string, object> = {};
    const portBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> = {};
    for (const p of spec.ports) {
      const key = `${p.containerPort}/${p.protocol}`;
      exposedPorts[key] = {};
      portBindings[key] = [{ HostIp: '', HostPort: String(p.hostPort) }];
    }
    const container = await this.docker.createContainer({
      name: spec.name,
      Image: spec.image,
      Entrypoint: spec.entrypoint,
      Cmd: spec.cmd,
      Env: spec.env,
      WorkingDir: spec.workingDir,
      User: spec.user,
      Tty: spec.tty ?? true,
      OpenStdin: spec.openStdin ?? true,
      StdinOnce: false,
      AttachStdin: false,
      AttachStdout: false,
      AttachStderr: false,
      ExposedPorts: exposedPorts,
      Labels: spec.labels,
      HostConfig: {
        Binds: spec.binds.map((b) => `${b.hostPath}:${b.containerPath}`),
        Memory: memoryBytes,
        MemorySwap: memoryBytes,
        NanoCpus: 0,
        PortBindings: portBindings,
        RestartPolicy: { Name: spec.restartPolicy ?? 'unless-stopped', MaximumRetryCount: 0 },
        Init: false,
      },
    });
    return container.id;
  }

  async removeContainer(id: string, force = true): Promise<void> {
    try {
      const c = this.docker.getContainer(id);
      await c.remove({ force });
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return;
      throw err;
    }
  }

  async startContainer(id: string): Promise<void> {
    const c = this.docker.getContainer(id);
    try {
      await c.start();
    } catch (err) {
      // 304 = already started
      if ((err as { statusCode?: number }).statusCode !== 304) throw err;
    }
  }

  async stopContainer(id: string, timeoutSec = 30): Promise<void> {
    try {
      await this.docker.getContainer(id).stop({ t: timeoutSec });
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 304 || code === 404) return;
      throw err;
    }
  }

  async killContainer(id: string): Promise<void> {
    try {
      await this.docker.getContainer(id).kill();
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 409 || code === 404) return;
      throw err;
    }
  }

  async inspectContainer(id: string | null): Promise<ContainerInfo | null> {
    if (!id) return null;
    try {
      const data = await this.docker.getContainer(id).inspect();
      return toInfo(data);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return null;
      throw err;
    }
  }

  async listContainers(label: string): Promise<ContainerInfo[]> {
    const list = await this.docker.listContainers({ all: true, filters: { label: [label] } });
    return list.map((c) => ({
      id: c.Id,
      name: (c.Names?.[0] || '').replace(/^\//, ''),
      state: mapState(c.State),
      exitCode: null,
      restartCount: 0,
      startedAt: null,
      finishedAt: null,
      image: c.Image ?? null,
      labels: c.Labels ?? {},
      ports: (c.Ports ?? [])
        .filter((p) => typeof p.PublicPort === 'number' && p.PublicPort > 0)
        .map((p) => ({
          hostPort: p.PublicPort!,
          containerPort: p.PrivatePort ?? p.PublicPort!,
          protocol: (p.Type === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp',
        })),
    }));
  }

  async logs(id: string, opts: { follow: boolean; tail: number }): Promise<LogHandle> {
    const container = this.docker.getContainer(id);
    const logOpts = {
      follow: opts.follow,
      stdout: true,
      stderr: true,
      tail: opts.tail,
      timestamps: false,
    };
    const stream = await new Promise<Readable>((resolve, reject) => {
      const call = container.logs.bind(container) as (
        options: typeof logOpts,
        callback: (err: Error | null, data: unknown) => void,
      ) => void;
      call(logOpts, (err, data) => {
        if (err) return reject(err);
        if (Buffer.isBuffer(data)) resolve(Readable.from([data]));
        else resolve(data as Readable);
      });
    });
    return {
      stream,
      abort: () => {
        try {
          (stream as unknown as { destroy?: () => void }).destroy?.();
        } catch {
          /* ignore */
        }
      },
    };
  }

  async attach(id: string): Promise<AttachHandle> {
    const container = this.docker.getContainer(id);
    const stream = await new Promise<import('node:stream').Duplex>((resolve, reject) => {
      container.attach(
        { stream: true, stdin: true, stdout: false, stderr: false, hijack: true },
        (err: Error | null, data: unknown) => {
          if (err) return reject(err);
          resolve(data as import('node:stream').Duplex);
        },
      );
    });
    // Swallow errors on the hijacked socket so an aborted attach never crashes the panel.
    stream.on('error', () => undefined);
    return {
      stream,
      abort: () => {
        try {
          stream.destroy();
        } catch {
          /* ignore */
        }
      },
    };
  }

  async stats(id: string): Promise<ContainerStats | null> {
    try {
      const s = (await this.docker.getContainer(id).stats({ stream: false })) as Docker.ContainerStats;
      const cpu = s.cpu_stats;
      const pre = s.precpu_stats;
      const cpuDelta = (cpu?.cpu_usage?.total_usage ?? 0) - (pre?.cpu_usage?.total_usage ?? 0);
      const sysDelta = (cpu?.system_cpu_usage ?? 0) - (pre?.system_cpu_usage ?? 0);
      const cpus = cpu?.online_cpus || cpu?.cpu_usage?.percpu_usage?.length || 1;
      let cpuPercent = 0;
      if (cpuDelta > 0 && sysDelta > 0) cpuPercent = (cpuDelta / sysDelta) * cpus * 100;
      const memUsage = s.memory_stats?.usage ?? 0;
      const memDetail = s.memory_stats as unknown as { cache?: number; stats?: Record<string, number> } | undefined;
      const cache = memDetail?.cache ?? 0;
      // cgroup v1 exposes total_inactive_file, cgroup v2 exposes inactive_file.
      const inactive = memDetail?.stats?.inactive_file ?? memDetail?.stats?.total_inactive_file ?? 0;
      const used = Math.max(0, memUsage - (cache || inactive));
      return {
        cpuPercent: Math.round(Math.min(cpuPercent, 100 * cpus) * 10) / 10,
        memoryBytes: used,
        memoryLimitBytes: s.memory_stats?.limit ?? 0,
      };
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 409) return null;
      throw err;
    }
  }

  async runOneShot(spec: OneShotSpec, onLine?: (line: string) => void): Promise<OneShotResult> {
    const name = `realmpanel-job-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const timeoutMs = spec.timeoutMs ?? 10 * 60 * 1000;
    let container: Docker.Container | null = null;
    try {
      container = await this.docker.createContainer({
        name,
        Image: spec.image,
        Entrypoint: spec.entrypoint,
        Cmd: spec.cmd,
        Env: spec.env ?? [],
        WorkingDir: spec.workingDir,
        User: spec.user,
        Tty: true,
        OpenStdin: false,
        AttachStdin: false,
        AttachStdout: true,
        AttachStderr: true,
        HostConfig: {
          Binds: spec.binds.map((b) => `${b.hostPath}:${b.containerPath}`),
          AutoRemove: false,
          NetworkMode: 'bridge',
        },
      });

      // Attach before starting so no output is missed.
      const stream = await new Promise<Readable>((resolve, reject) => {
        container!.attach({ stream: true, stdout: true, stderr: true }, (err: Error | null, data: unknown) => {
          if (err) return reject(err);
          resolve(data as Readable);
        });
      });

      const chunks: string[] = [];
      let pending = '';
      stream.on('data', (chunk: Buffer) => {
        pending += chunk.toString('utf8');
        let idx: number;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, idx).replace(/\r$/, '');
          pending = pending.slice(idx + 1);
          if (line.trim()) {
            chunks.push(line);
            if (chunks.length > 2000) chunks.shift();
            onLine?.(line);
          }
        }
      });

      await container.start();
      const waitRes = await Promise.race([
        container.wait() as Promise<{ StatusCode: number }>,
        new Promise<{ StatusCode: number }>((resolve) =>
          setTimeout(() => resolve({ StatusCode: -1 }), timeoutMs).unref?.(),
        ),
      ]);
      if (waitRes.StatusCode === -1) {
        try {
          await container.kill();
        } catch {
          /* ignore */
        }
        return { exitCode: 124, output: chunks.join('\n') + '\n[realmpanel] Timed out' };
      }
      // Give the log stream a moment to flush the last bytes.
      await new Promise((r) => setTimeout(r, 300));
      if (pending.trim()) chunks.push(pending.trim());
      stream.destroy();
      return { exitCode: waitRes.StatusCode, output: chunks.join('\n') };
    } finally {
      if (container) {
        try {
          await container.remove({ force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }
}

export function createPassThrough(): PassThrough {
  return new PassThrough();
}
