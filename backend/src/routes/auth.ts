import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, badRequest, conflict, forbidden, notFound, tooManyRequests, unauthorized } from '../errors.js';
import { APP_VERSION } from '../config.js';
import { bearerToken, publicUser } from '../services/auth.js';
import { clientIp, currentUser, parseBody } from './helpers.js';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  password: z.string().min(1, 'Password is required').max(200),
  /** Six-digit authenticator code or a recovery code, only needed when two-factor authentication is enabled. */
  code: z.string().trim().max(40).optional(),
});

const setupSchema = z.object({
  username: z.string().trim().min(3).max(32),
  password: z.string().min(1).max(200),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

const totpCodeSchema = z.object({ code: z.string().trim().min(1, 'Enter the code from your authenticator app').max(40) });

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  const withPermissions = (user: Parameters<typeof publicUser>[0]) => publicUser(user, ctx.roles.permissionsForUser(user));

  app.get('/api/health', async () => {
    const docker = await ctx.runtime.ping().catch(() => false);
    return {
      ok: true,
      version: APP_VERSION,
      runtime: ctx.runtime.kind,
      docker,
      needsSetup: ctx.auth.userCount() === 0,
    };
  });

  app.get('/api/setup/status', async () => ({ needsSetup: ctx.auth.userCount() === 0 }));

  // First-run setup: only works while no users exist. There is no default account or password.
  app.post('/api/setup', async (req, reply) => {
    if (ctx.auth.userCount() > 0) throw conflict('Setup has already been completed. Sign in instead.', 'ALREADY_SET_UP');
    const body = parseBody(setupSchema, req.body);
    let user;
    try {
      user = await ctx.auth.createUser(body.username, body.password, 'admin');
    } catch (err) {
      if (err instanceof HttpError && err.code === 'USERNAME_TAKEN') throw err;
      throw err;
    }
    const token = ctx.auth.createSession(user.id, { ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '') });
    ctx.audit.log({ user, action: 'setup.complete', details: 'Created the administrator account', ip: clientIp(req) });
    reply.code(201);
    return { token, user: withPermissions(user) };
  });

  app.post('/api/auth/login', async (req) => {
    const body = parseBody(loginSchema, req.body);
    const ip = clientIp(req);
    const blocked = ctx.security.isIpBlocked(ip);
    if (blocked) {
      throw forbidden(
        `This IP address is blocked${blocked.reason ? `: ${blocked.reason}` : ''}. Ask an administrator to unblock it.`,
        'IP_BLOCKED',
      );
    }
    const limit = ctx.auth.checkLoginRate(ip, body.username);
    if (limit.blocked) {
      ctx.audit.log({ action: 'auth.login_blocked', details: `Too many failed attempts for "${body.username.slice(0, 32)}"`, ip });
      throw tooManyRequests(
        `Too many failed sign-in attempts. Please try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).`,
        limit.retryAfterSec,
      );
    }
    const user = await ctx.auth.verifyCredentials(body.username, body.password);
    if (!user) {
      ctx.auth.recordLoginAttempt(ip, body.username, false);
      ctx.audit.log({ action: 'auth.login_failed', details: `Failed sign-in for "${body.username.slice(0, 32)}"`, ip });
      ctx.security.noteLoginFailure(ip, body.username);
      throw new HttpError(401, 'Invalid username or password', 'INVALID_CREDENTIALS');
    }
    if (user.totp_enabled === 1) {
      if (!body.code) {
        // Correct password but the second factor is still missing. Do not start a session yet.
        throw new HttpError(401, 'Enter the 6-digit code from your authenticator app (or a recovery code).', 'TOTP_REQUIRED');
      }
      if (!ctx.security.verifyTwoFactor(user.id, body.code)) {
        ctx.auth.recordLoginAttempt(ip, body.username, false);
        ctx.audit.log({ user, action: 'auth.login_2fa_failed', details: 'Wrong two-factor code', ip });
        ctx.security.noteLoginFailure(ip, body.username);
        throw new HttpError(401, 'That two-factor code is not correct or has already been used. Try the newest code from your app.', 'INVALID_TOTP');
      }
    }
    ctx.auth.recordLoginAttempt(ip, body.username, true);
    ctx.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(ctx.now().toISOString(), user.id);
    const token = ctx.auth.createSession(user.id, { ip, userAgent: String(req.headers['user-agent'] ?? '') });
    ctx.audit.log({ user, action: 'auth.login', details: 'Signed in', ip });
    return { token, user: withPermissions({ ...user, last_login_at: ctx.now().toISOString() }) };
  });

  app.post('/api/auth/logout', async (req) => {
    const user = currentUser(req);
    if (req.sessionId) ctx.auth.revokeSession(req.sessionId);
    ctx.audit.log({ user, action: 'auth.logout', ip: clientIp(req) });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const user = currentUser(req);
    return { user: withPermissions(user), panelVersion: APP_VERSION, twoFactor: ctx.security.twoFactorStatus(user) };
  });

  app.post('/api/auth/password', async (req) => {
    const user = currentUser(req);
    const body = parseBody(changePasswordSchema, req.body);
    const verified = await ctx.auth.verifyCredentials(user.username, body.currentPassword);
    if (!verified) throw new HttpError(400, 'Current password is incorrect', 'WRONG_PASSWORD');
    await ctx.auth.setPassword(user.id, body.newPassword);
    if (req.sessionId) ctx.auth.revokeOtherSessions(user.id, req.sessionId);
    ctx.audit.log({ user, action: 'auth.password_change', details: 'Changed own password and signed out other sessions', ip: clientIp(req) });
    return { ok: true };
  });

  // Helper endpoint for clients to check a token without hitting a protected resource twice.
  app.get('/api/auth/check', async (req) => {
    const token = bearerToken(req.headers.authorization);
    const res = ctx.auth.authenticate(token);
    if (!res) throw unauthorized();
    return { ok: true, user: withPermissions(res.user) };
  });

  // ---------------------------------------------------------------- two-factor authentication (TOTP)

  app.get('/api/auth/2fa/status', async (req) => {
    const user = currentUser(req);
    return ctx.security.twoFactorStatus(user);
  });

  app.post('/api/auth/2fa/setup', async (req) => {
    const user = currentUser(req);
    const result = await ctx.security.beginTwoFactorSetup(user);
    ctx.audit.log({ user, action: 'auth.2fa_setup', details: 'Started two-factor authentication setup', ip: clientIp(req) });
    return result;
  });

  app.post('/api/auth/2fa/enable', async (req) => {
    const user = currentUser(req);
    const body = parseBody(totpCodeSchema, req.body);
    const result = ctx.security.confirmTwoFactorSetup(user, body.code);
    ctx.audit.log({ user, action: 'auth.2fa_enabled', details: 'Enabled two-factor authentication', ip: clientIp(req) });
    return result;
  });

  app.post('/api/auth/2fa/disable', async (req) => {
    const user = currentUser(req);
    const body = parseBody(totpCodeSchema, req.body);
    ctx.security.disableTwoFactor(user.id, body.code);
    ctx.audit.log({ user, action: 'auth.2fa_disabled', details: 'Disabled two-factor authentication', ip: clientIp(req) });
    return { ok: true, ...ctx.security.twoFactorStatus(user) };
  });

  // ---------------------------------------------------------------- own sessions

  app.get('/api/auth/sessions', async (req) => {
    const user = currentUser(req);
    return { sessions: ctx.security.listSessions(user.id, req.sessionId) };
  });

  app.delete('/api/auth/sessions/:sid', async (req) => {
    const user = currentUser(req);
    const sid = (req.params as { sid: string }).sid;
    const target = ctx.security.listSessions(user.id, req.sessionId).find((s) => s.id === sid);
    if (!target) throw notFound('Session not found');
    if (target.current) throw badRequest('Use Sign out to end the session you are using right now.', 'CURRENT_SESSION');
    const ok = ctx.security.revokeOwnSession(user.id, sid);
    if (!ok) throw notFound('Session not found');
    ctx.audit.log({ user, action: 'auth.session_revoke', details: `Signed out session ${sid}`, ip: clientIp(req) });
    return { ok: true, sessions: ctx.security.listSessions(user.id, req.sessionId) };
  });

  app.post('/api/auth/sessions/revoke-others', async (req) => {
    const user = currentUser(req);
    if (req.sessionId) ctx.auth.revokeOtherSessions(user.id, req.sessionId);
    ctx.audit.log({ user, action: 'auth.session_revoke_others', details: 'Signed out all other sessions', ip: clientIp(req) });
    return { ok: true, sessions: ctx.security.listSessions(user.id, req.sessionId) };
  });
}
