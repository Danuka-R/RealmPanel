import type { Duplex, Readable } from 'node:stream';

export interface PortMapping {
  hostPort: number;
  containerPort: number;
  protocol: 'tcp' | 'udp';
}

export interface ContainerSpec {
  name: string;
  image: string;
  /** Overrides the image entrypoint. */
  entrypoint: string[];
  /** Arguments appended to the entrypoint. */
  cmd: string[];
  env: string[];
  workingDir: string;
  binds: Array<{ hostPath: string; containerPath: string }>;
  memoryMb: number;
  ports: PortMapping[];
  labels: Record<string, string>;
  user?: string;
  tty?: boolean;
  openStdin?: boolean;
  restartPolicy?: 'unless-stopped' | 'no';
}

export interface ContainerInfo {
  id: string;
  name: string;
  state: 'created' | 'running' | 'paused' | 'restarting' | 'removing' | 'exited' | 'dead' | string;
  exitCode: number | null;
  restartCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  image: string | null;
  labels: Record<string, string>;
  /** Published host/container port bindings of this container (used to detect stale add-on ports). */
  ports: PortMapping[];
}

export interface ContainerStats {
  cpuPercent: number;
  memoryBytes: number;
  memoryLimitBytes: number;
}

export interface LogHandle {
  stream: Readable;
  abort(): void;
}

export interface AttachHandle {
  stream: Duplex;
  abort(): void;
}

export interface OneShotSpec {
  image: string;
  entrypoint: string[];
  cmd: string[];
  env?: string[];
  workingDir: string;
  binds: Array<{ hostPath: string; containerPath: string }>;
  user?: string;
  timeoutMs?: number;
}

export interface OneShotResult {
  exitCode: number;
  output: string;
}

export interface ContainerRuntime {
  readonly kind: 'docker' | 'fake';
  ping(): Promise<boolean>;
  version(): Promise<string | null>;
  pullImage(image: string, onProgress?: (message: string) => void): Promise<void>;
  createContainer(spec: ContainerSpec): Promise<string>;
  removeContainer(id: string, force?: boolean): Promise<void>;
  startContainer(id: string): Promise<void>;
  stopContainer(id: string, timeoutSec?: number): Promise<void>;
  killContainer(id: string): Promise<void>;
  inspectContainer(id: string): Promise<ContainerInfo | null>;
  listContainers(label: string): Promise<ContainerInfo[]>;
  logs(id: string, opts: { follow: boolean; tail: number }): Promise<LogHandle>;
  attach(id: string): Promise<AttachHandle>;
  stats(id: string): Promise<ContainerStats | null>;
  runOneShot(spec: OneShotSpec, onLine?: (line: string) => void): Promise<OneShotResult>;
}
