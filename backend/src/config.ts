import path from 'node:path';
import fs from 'node:fs';

export const APP_VERSION = '1.0.0';
export const DEFAULT_REPO_URL = 'https://github.com/Danuka-R/RealmPanel.git';
export const DEFAULT_UPDATE_URL = 'https://api.github.com/repos/Danuka-R/RealmPanel/releases/latest';

export interface AppConfig {
  dataDir: string;
  /** Default port. A port saved in panel settings takes precedence. */
  port: number;
  host: string;
  /** Directory of the built web frontend (null disables static serving). */
  webDistDir: string | null;
  /** Docker socket path / named pipe. Null lets dockerode pick the platform default. */
  dockerSocket: string | null;
  /** 'docker' in production, 'fake' only when explicitly requested for local development. */
  runtime: 'docker' | 'fake';
  sessionTtlDays: number;
  logLevel: string;
  /** True when the process may restart itself (systemd Restart=always). */
  allowSelfRestart: boolean;
  maxUploadBytes: number;
  loginMaxAttempts: number;
  loginWindowMs: number;
  /** GitHub-releases-style JSON endpoint used for "check for panel updates". Defaults to the official RealmPanel repository. */
  updateUrl: string;
  /** Git repository used by the panel update helper (update.sh --repo). Defaults to the official RealmPanel repository. */
  repoUrl: string;
  repoBranch: string;
  /** True when the panel runs from the installed systemd service and may call the root helper script. */
  systemOps: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.REALMPANEL_DATA_DIR || path.join(process.cwd(), 'data'));
  const runtime = env.REALMPANEL_RUNTIME === 'fake' ? 'fake' : 'docker';
  const port = Number(env.REALMPANEL_PORT || 3001);

  let webDistDir: string | null = env.REALMPANEL_WEB_DIST ?? null;
  if (webDistDir === null) {
    const candidates = [
      path.resolve(process.cwd(), 'web', 'dist'),
      path.resolve(process.cwd(), '..', 'web', 'dist'),
      path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'web', 'dist'),
    ];
    webDistDir = candidates.find((c) => fs.existsSync(path.join(c, 'index.html'))) ?? null;
  }

  return {
    dataDir,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3001,
    host: env.REALMPANEL_HOST || '0.0.0.0',
    webDistDir,
    dockerSocket: env.DOCKER_SOCKET || null,
    runtime,
    sessionTtlDays: Number(env.REALMPANEL_SESSION_DAYS || 30),
    logLevel: env.REALMPANEL_LOG_LEVEL || 'info',
    allowSelfRestart: Boolean(env.INVOCATION_ID) || env.REALMPANEL_ALLOW_RESTART === '1',
    maxUploadBytes: Number(env.REALMPANEL_MAX_UPLOAD_MB || 1024) * 1024 * 1024,
    loginMaxAttempts: Number(env.REALMPANEL_LOGIN_MAX_ATTEMPTS || 10),
    loginWindowMs: Number(env.REALMPANEL_LOGIN_WINDOW_MS || 15 * 60 * 1000),
    updateUrl: (env.REALMPANEL_UPDATE_URL || '').trim() || DEFAULT_UPDATE_URL,
    repoUrl: (env.REALMPANEL_REPO || '').trim() || DEFAULT_REPO_URL,
    repoBranch: (env.REALMPANEL_BRANCH || 'main').trim() || 'main',
    systemOps: env.REALMPANEL_SYSTEM_OPS === '1',
  };
}
