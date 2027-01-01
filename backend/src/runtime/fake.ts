import { Duplex, PassThrough, Readable } from 'node:stream';
import crypto from 'node:crypto';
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

interface FakeContainer {
  id: string;
  spec: ContainerSpec;
  state: string;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  buffer: string[];
  subscribers: Set<(line: string) => void>;
  timers: NodeJS.Timeout[];
  players: Set<string>;
  whitelist: Set<string>;
  ops: Set<string>;
  bans: Set<string>;
  stopHandler: ((line: string) => void) | null;
  sentCommands: string[];
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * In-memory simulation of a container runtime. It is ONLY used when REALMPANEL_RUNTIME=fake is
 * set explicitly (local UI development without Docker, and automated tests). Production always
 * uses DockerRuntime.
 */
export class FakeRuntime implements ContainerRuntime {
  readonly kind = 'fake' as const;
  private readonly containers = new Map<string, FakeContainer>();
  /** Images requested via pullImage(); exposed so tests can assert the Java image selection. */
  readonly pulledImages = new Set<string>();

  async ping(): Promise<boolean> {
    return true;
  }

  async version(): Promise<string | null> {
    return 'fake-0.0.0';
  }

  async pullImage(image: string, onProgress?: (message: string) => void): Promise<void> {
    onProgress?.(`Pulling ${image}`);
    await new Promise((r) => setTimeout(r, 10));
    this.pulledImages.add(image);
    onProgress?.(`Pull complete ${image}`);
  }

  async createContainer(spec: ContainerSpec): Promise<string> {
    for (const c of this.containers.values()) {
      if (c.spec.name === spec.name) throw new Error(`Container name "${spec.name}" is already in use`);
    }
    const id = crypto.randomBytes(32).toString('hex');
    this.containers.set(id, {
      id,
      spec,
      state: 'created',
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      buffer: [],
      subscribers: new Set(),
      timers: [],
      players: new Set(),
      whitelist: new Set(),
      ops: new Set(),
      bans: new Set(),
      stopHandler: null,
      sentCommands: [],
    });
    return id;
  }

  async removeContainer(id: string): Promise<void> {
    const c = this.containers.get(id);
    if (!c) return;
    this.clearTimers(c);
    this.containers.delete(id);
  }

  private clearTimers(c: FakeContainer): void {
    for (const t of c.timers) clearTimeout(t);
    c.timers = [];
  }

  private emit(c: FakeContainer, line: string): void {
    c.buffer.push(line);
    if (c.buffer.length > 1000) c.buffer.shift();
    for (const sub of c.subscribers) sub(line);
  }

  private push(c: FakeContainer, message: string): void {
    this.emit(c, `[${stamp()}] [Server thread/INFO]: ${message}`);
  }

  private finish(c: FakeContainer, exitCode: number, message?: string): void {
    if (c.state !== 'running') return;
    if (message) this.push(c, message);
    c.state = 'exited';
    c.exitCode = exitCode;
    c.finishedAt = new Date().toISOString();
    this.clearTimers(c);
  }

  async startContainer(id: string): Promise<void> {
    const c = this.containers.get(id);
    if (!c) throw new Error('No such container');
    if (c.state === 'running') return;
    c.state = 'running';
    c.exitCode = null;
    c.startedAt = new Date().toISOString();
    c.finishedAt = null;
    c.buffer = [];
    c.players.clear();
    const version = c.spec.labels['realmpanel.mcVersion'] || 'unknown';
    this.push(c, `Starting minecraft server version ${version}`);
    this.push(c, 'Loading properties');
    this.push(c, 'Starting Minecraft server on *:25565');
    c.stopHandler = (line) => this.handleCommand(c, line);
    c.timers.push(
      setTimeout(() => {
        if (c.state === 'running') this.push(c, 'Preparing level "world"');
      }, 40),
    );
    c.timers.push(
      setTimeout(() => {
        if (c.state === 'running') {
          this.push(c, 'Done (0.842s)! For help, type "help"');
        }
      }, 120),
    );
  }

  private handleCommand(c: FakeContainer, raw: string): void {
    const line = raw.trim();
    if (!line) return;
    const [cmd, ...args] = line.split(/\s+/);
    const name = args[0] ?? '';
    switch ((cmd || '').toLowerCase()) {
      case 'stop':
        this.push(c, 'Stopping the server');
        this.finish(c, 0, 'Closing Server thread');
        break;
      case 'list':
        this.push(
          c,
          `There are ${c.players.size} of a max of ${c.spec.labels['realmpanel.maxPlayers'] || 20} players online:${c.players.size ? ' ' + [...c.players].join(', ') : ''}`,
        );
        break;
      case 'whitelist': {
        const player = args[1] ?? '';
        if (args[0] === 'add' && player) {
          c.whitelist.add(player);
          this.push(c, `Added ${player} to the whitelist`);
        } else if (args[0] === 'remove' && player) {
          c.whitelist.delete(player);
          this.push(c, `Removed ${player} from the whitelist`);
        } else if (args[0] === 'on' || args[0] === 'off') {
          this.push(c, `Whitelist is now turned ${args[0]}`);
        } else if (args[0] === 'reload') {
          this.push(c, 'Reloading whitelist');
        } else {
          this.push(c, 'Unknown whitelist command');
        }
        break;
      }
      case 'op':
        if (name) {
          c.ops.add(name);
          this.push(c, `Made ${name} a server operator`);
        }
        break;
      case 'deop':
        if (name) {
          c.ops.delete(name);
          this.push(c, `Made ${name} no longer a server operator`);
        }
        break;
      case 'kick':
        if (name) {
          this.push(c, `Kicked ${name}: Kicked by an operator`);
          if (c.players.delete(name)) this.push(c, `${name} left the game`);
        }
        break;
      case 'ban':
        if (name) {
          c.bans.add(name);
          this.push(c, `Banned ${name}: Banned by an operator`);
          if (c.players.delete(name)) this.push(c, `${name} left the game`);
        }
        break;
      case 'pardon':
        if (name) {
          c.bans.delete(name);
          this.push(c, `Unbanned ${name}`);
        }
        break;
      case 'say':
        this.push(c, `[Server] ${args.join(' ')}`);
        break;
      case 'tps':
        this.push(c, 'TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0');
        break;
      case 'mspt':
        this.push(c, 'MSPT from last 1m, 5m, 15m: 12.5, 10.0, 9.5');
        break;
      case 'help':
        this.push(c, '--- Showing help: /help, /list, /stop, /whitelist, /op, /deop, /kick, /ban, /pardon');
        break;
      default:
        this.push(c, `Executed command: ${line}`);
    }
  }

  async stopContainer(id: string, _timeoutSec?: number): Promise<void> {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    this.push(c, 'Stopping the server');
    this.finish(c, 0, 'Closing Server thread');
  }

  async killContainer(id: string): Promise<void> {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    this.finish(c, 137);
  }

  /** Test helper: simulate a server crash. */
  crash(id: string, exitCode = 1): void {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    this.push(c, 'Encountered an unexpected exception');
    this.finish(c, exitCode);
  }

  /** Test helper: simulate a player joining. */
  joinPlayer(id: string, player: string): void {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    c.players.add(player);
    this.push(c, `${player} joined the game`);
  }

  /** Test helper: simulate a line printed by the Minecraft server (e.g. a Paper TPS report). */
  emitLog(id: string, message: string): void {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    this.push(c, message);
  }

  /** Test helper: simulate a raw console line exactly as Paper/Docker would emit it (no panel prefix). */
  emitRawLog(id: string, line: string): void {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return;
    this.emit(c, line);
  }

  /** Test helper: listen for stdin commands written to the attached console. */
  onStdin(id: string, handler: ((line: string) => void) | null): void {
    const c = this.containers.get(id);
    if (c) c.stopHandler = handler;
  }

  /** Test helper: commands previously written to the fake console stdin. */
  sentCommands(id: string): string[] {
    return [...(this.containers.get(id)?.sentCommands ?? [])];
  }

  getContainerByServerName(prefix: string): FakeContainer | undefined {
    for (const c of this.containers.values()) if (c.spec.name.startsWith(prefix)) return c;
    return undefined;
  }

  private info(c: FakeContainer): ContainerInfo {
    return {
      id: c.id,
      name: c.spec.name,
      state: c.state,
      exitCode: c.exitCode,
      restartCount: 0,
      startedAt: c.startedAt,
      finishedAt: c.finishedAt,
      image: c.spec.image,
      labels: c.spec.labels,
      ports: c.spec.ports.map((p) => ({ ...p })),
    };
  }

  async inspectContainer(id: string | null): Promise<ContainerInfo | null> {
    if (!id) return null;
    const c = this.containers.get(id);
    return c ? this.info(c) : null;
  }

  async listContainers(label: string): Promise<ContainerInfo[]> {
    const [k, v] = label.split('=');
    return [...this.containers.values()]
      .filter((c) => (v === undefined ? k! in c.spec.labels : c.spec.labels[k!] === v))
      .map((c) => this.info(c));
  }

  async logs(id: string, opts: { follow: boolean; tail: number }): Promise<LogHandle> {
    const c = this.containers.get(id);
    if (!c) throw new Error('No such container');
    const stream = new PassThrough();
    for (const line of c.buffer.slice(-opts.tail)) stream.write(line + '\n');
    let sub: ((line: string) => void) | null = null;
    if (opts.follow) {
      sub = (line: string) => stream.write(line + '\n');
      c.subscribers.add(sub);
    } else {
      stream.end();
    }
    return {
      stream,
      abort: () => {
        if (sub) c.subscribers.delete(sub);
        stream.end();
      },
    };
  }

  async attach(id: string): Promise<AttachHandle> {
    const c = this.containers.get(id);
    if (!c) throw new Error('No such container');
    let pending = '';
    const stream = new Duplex({
      read() {
        /* nothing to read */
      },
      write: (chunk: Buffer, _enc, cb) => {
        pending += chunk.toString('utf8');
        let idx: number;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, idx).replace(/\r$/, '');
          pending = pending.slice(idx + 1);
          if (line.trim()) {
            c.sentCommands.push(line.trim());
            c.stopHandler?.(line);
          }
        }
        cb();
      },
    });
    stream.on('error', () => undefined);
    return { stream, abort: () => stream.destroy() };
  }

  async stats(id: string): Promise<ContainerStats | null> {
    const c = this.containers.get(id);
    if (!c || c.state !== 'running') return null;
    const elapsed = Date.now() - new Date(c.startedAt || Date.now()).getTime();
    const limit = c.spec.memoryMb * 1024 * 1024;
    const cpu = 6 + 12 * Math.abs(Math.sin(elapsed / 9000)) + 4 * Math.abs(Math.sin(elapsed / 2300));
    const memFrac = 0.3 + 0.15 * Math.abs(Math.sin(elapsed / 15000));
    return {
      cpuPercent: Math.round(cpu * 10) / 10,
      memoryBytes: Math.round(limit * memFrac),
      memoryLimitBytes: limit,
    };
  }

  async runOneShot(spec: OneShotSpec, onLine?: (line: string) => void): Promise<OneShotResult> {
    onLine?.(`[realmpanel-fake] would run ${spec.image} ${spec.entrypoint.join(' ')} ${spec.cmd.join(' ')}`);
    onLine?.('You are running the simulation runtime. No real container was started.');
    return { exitCode: 0, output: '[realmpanel-fake] ok' };
  }

  /** Reads lines from a running fake container (used by tests). */
  readLogs(id: string, tail = 200): string[] {
    return (this.containers.get(id)?.buffer ?? []).slice(-tail);
  }
}

export function readableFromText(text: string): Readable {
  return Readable.from([text]);
}
