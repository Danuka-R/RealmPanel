import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { createContext, type AppContext } from './context.js';
import { HttpError, unauthorized } from './errors.js';
import type { ContainerRuntime } from './runtime/types.js';
import { bearerToken } from './services/auth.js';
import type { CommandExecutor } from './services/security.js';
import { addonRoutes } from './routes/addons.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { backupRoutes } from './routes/backups.js';
import { fileRoutes } from './routes/files.js';
import { playerRoutes } from './routes/players.js';
import { roleRoutes } from './routes/roles.js';
import { securityRoutes } from './routes/security.js';
import { serverRoutes } from './routes/servers.js';
import { serverAccessRoutes } from './routes/server-access.js';
import { serverSecurityRoutes } from './routes/server-security.js';
import { serverToolRoutes } from './routes/server-tools.js';
import { userRoutes } from './routes/users.js';
import { versionRoutes } from './routes/versions.js';
import { wsRoutes } from './routes/ws.js';

export interface BuildAppOptions {
  config: AppConfig;
  runtime?: ContainerRuntime;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  logger?: FastifyServerOptions['logger'];
  /** Executor used for VPS system operations (HTTPS helper, firewall helper, panel update helper). Tests inject a fake. */
  systemExec?: CommandExecutor;
}

/** Routes that are reachable without a session token. Everything else under /api requires one. */
function isPublicRoute(method: string, pathname: string): boolean {
  if (method === 'OPTIONS') return true;
  if (method === 'GET' && (pathname === '/api/health' || pathname === '/api/setup/status' || pathname === '/api/drive/callback')) return true;
  if (method === 'POST' && (pathname === '/api/setup' || pathname === '/api/auth/login')) return true;
  // WebSocket console: authenticated inside the WebSocket handler using ?token=
  if (method === 'GET' && pathname.startsWith('/api/ws/')) return true;
  return false;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: process.env.REALMPANEL_TRUST_PROXY === '1',
  }) as unknown as FastifyInstance;

  const ctx: AppContext = createContext({
    config: opts.config,
    runtime: opts.runtime,
    fetchImpl: opts.fetchImpl,
    now: opts.now,
    log: app.log,
    systemExec: opts.systemExec,
  });
  app.decorate('ctx', ctx);
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);
  app.decorateRequest('permissions', null);

  await app.register(cors, {
    origin: true,
    credentials: false,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Content-Disposition', 'Content-Length'],
    maxAge: 600,
  });
  await app.register(multipart, {
    limits: {
      fileSize: opts.config.maxUploadBytes,
      files: 25,
      fields: 60,
      fieldSize: 2 * 1024 * 1024,
    },
  });
  await app.register(websocket, {
    options: { maxPayload: 64 * 1024 },
  });

  // ---------------------------------------------------------------- security headers

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const pathname = req.url.split('?')[0] ?? '';
    if (pathname.startsWith('/api/')) {
      if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
      // The OAuth callback page sets its own CSP (it needs one inline script to close the popup).
      if (!reply.getHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    } else if (String(reply.getHeader('content-type') || '').includes('text/html') && !reply.getHeader('Content-Security-Policy')) {
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
      );
    }
    return payload;
  });

  // ---------------------------------------------------------------- authentication

  app.addHook('onRequest', async (req) => {
    const pathname = req.url.split('?')[0] ?? '';
    if (!pathname.startsWith('/api/')) return;
    const method = req.method.toUpperCase();
    if (isPublicRoute(method, pathname)) return;
    const token = bearerToken(req.headers.authorization);
    if (!token) throw unauthorized('Sign in to continue');
    const session = ctx.auth.authenticate(token);
    if (!session) throw unauthorized('Your session is invalid or has expired. Please sign in again.');
    req.user = session.user;
    req.sessionId = session.sessionId;
    // Permissions are always computed on the backend from the stored role (never trusted from the client).
    req.permissions = ctx.roles.permissionsForUser(session.user);
  });

  // ---------------------------------------------------------------- error handling

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof HttpError) {
      if (err.statusCode === 429 && err.details && typeof err.details === 'object' && 'retryAfterSec' in err.details) {
        reply.header('Retry-After', String((err.details as { retryAfterSec: number }).retryAfterSec));
      }
      return reply.code(err.statusCode).send({ error: err.message, code: err.code, details: err.details });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: err.issues[0] ? `${err.issues[0].path.join('.') || 'input'}: ${err.issues[0].message}` : 'Invalid input',
        code: 'VALIDATION_ERROR',
      });
    }
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 413 || err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT') {
      return reply.code(413).send({
        error: `Upload is too large. The current limit is ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB.`,
        code: 'UPLOAD_TOO_LARGE',
      });
    }
    if (status === 400 && err.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      return reply.code(400).send({ error: 'Request body is not valid JSON', code: 'INVALID_JSON' });
    }
    if (status < 500) {
      return reply.code(status).send({ error: err.message, code: err.code ?? 'REQUEST_ERROR' });
    }
    req.log.error({ err }, 'Unhandled request error');
    return reply.code(500).send({ error: 'Unexpected server error. Check the panel logs for details.', code: 'INTERNAL_ERROR' });
  });

  // ---------------------------------------------------------------- routes

  await authRoutes(app);
  await userRoutes(app);
  await roleRoutes(app);
  await versionRoutes(app);
  await serverRoutes(app);
  await serverAccessRoutes(app);
  await serverToolRoutes(app);
  await serverSecurityRoutes(app);
  await playerRoutes(app);
  await fileRoutes(app);
  await backupRoutes(app);
  await addonRoutes(app);
  await adminRoutes(app);
  await securityRoutes(app);
  await wsRoutes(app);

  // ---------------------------------------------------------------- web frontend

  const webDist = opts.config.webDistDir && fs.existsSync(path.join(opts.config.webDistDir, 'index.html')) ? opts.config.webDistDir : null;
  if (webDist) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      wildcard: false,
      index: false,
      dotfiles: 'deny',
      cacheControl: true,
      maxAge: 0,
      setHeaders(reply, filePath) {
        // index.html must always be revalidated so users get new builds; hashed assets can be cached.
        if (filePath.endsWith('index.html')) reply.header('Cache-Control', 'no-cache');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const pathname = req.url.split('?')[0] ?? '';
    if (pathname.startsWith('/api/')) {
      return reply.code(404).send({ error: 'API route not found', code: 'NOT_FOUND' });
    }
    const method = req.method.toUpperCase();
    const acceptsHtml = String(req.headers.accept ?? '').includes('text/html');
    const looksLikeFile = /\.[A-Za-z0-9]{1,8}$/.test(pathname) && !pathname.endsWith('.html');
    if (webDist && (method === 'GET' || method === 'HEAD') && (acceptsHtml || pathname === '/') && !looksLikeFile) {
      // Single-page app fallback: every client-side route serves index.html.
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html', webDist);
    }
    if (!webDist && pathname === '/' && (method === 'GET' || method === 'HEAD')) {
      return reply.type('application/json').send({
        name: 'RealmPanel API',
        message: 'The web interface has not been built yet. Run "npm run build" in the web folder, or use the API.',
        health: '/api/health',
      });
    }
    return reply.code(404).send({ error: 'Not found', code: 'NOT_FOUND' });
  });

  // ---------------------------------------------------------------- shutdown

  app.addHook('onClose', async () => {
    ctx.close();
  });

  return app;
}
