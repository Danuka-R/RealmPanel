import { badRequest, conflict, unauthorized } from '../errors.js';
import type { AppContext } from '../context.js';
import type { Role, UserRow } from '../types.js';
import {
  generateToken,
  hashPassword,
  sha256Hex,
  validatePasswordStrength,
  validateUsername,
  verifyPassword,
} from '../crypto.js';
import { newId, nowIso } from '../util.js';

export interface PublicUser {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  /** Effective permission keys of the user's role (built-in or custom). Mirrored by the web and Android UIs. */
  permissions: string[];
}

export function publicUser(u: UserRow, permissions: string[] = []): PublicUser {
  return { id: u.id, username: u.username, role: u.role, createdAt: u.created_at, lastLoginAt: u.last_login_at, permissions };
}

export function bearerToken(header: string | string[] | undefined): string | null {
  if (!header) return null;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/i.exec(value.trim());
  return m ? m[1]! : null;
}

/** Users, password hashing and session tokens (stored as SHA-256 hashes, never in plain text). */
export class AuthService {
  private dummyHash: string | null = null;

  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  userCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  }

  getUser(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  getUserByName(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) as UserRow | undefined;
  }

  async createUser(usernameInput: string, password: string, role: Role): Promise<UserRow> {
    const username = String(usernameInput ?? '').trim();
    const usernameError = validateUsername(username);
    if (usernameError) throw badRequest(usernameError, 'INVALID_USERNAME');
    const pwError = validatePasswordStrength(password);
    if (pwError) throw badRequest(pwError, 'WEAK_PASSWORD');
    this.ctx.roles.validateRole(role);
    if (this.getUserByName(username)) throw conflict('That username is already taken', 'USERNAME_TAKEN');
    const hash = await hashPassword(password);
    const id = newId();
    try {
      this.db.prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run(id, username, hash, role, nowIso(this.ctx.now()));
    } catch (err) {
      if (String((err as Error).message).includes('UNIQUE')) throw conflict('That username is already taken', 'USERNAME_TAKEN');
      throw err;
    }
    return this.getUser(id)!;
  }

  async setPassword(userId: string, password: string): Promise<void> {
    const pwError = validatePasswordStrength(password);
    if (pwError) throw badRequest(pwError, 'WEAK_PASSWORD');
    const hash = await hashPassword(password);
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
  }

  async verifyCredentials(username: string, password: string): Promise<UserRow | null> {
    const user = this.getUserByName(String(username ?? '').trim());
    if (!user) {
      // Constant-ish work for unknown usernames to reduce user enumeration through timing.
      if (!this.dummyHash) this.dummyHash = await hashPassword(generateToken(12));
      await verifyPassword(String(password ?? ''), this.dummyHash);
      return null;
    }
    const ok = await verifyPassword(String(password ?? ''), user.password_hash);
    return ok ? user : null;
  }

  // ---------------------------------------------------------------- sessions

  createSession(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}): string {
    const token = generateToken(32);
    const id = sha256Hex(token);
    const now = this.ctx.now();
    const expires = new Date(now.getTime() + this.ctx.config.sessionTtlDays * 24 * 60 * 60 * 1000);
    this.db
      .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, nowIso(now), expires.toISOString(), nowIso(now), (meta.userAgent ?? '').slice(0, 300) || null, meta.ip ?? null);
    return token;
  }

  /** Returns the user for a bearer token, or null when the token is unknown/expired. */
  authenticate(token: string | null): { user: UserRow; sessionId: string } | null {
    if (!token) return null;
    const id = sha256Hex(token);
    const row = this.db
      .prepare(
        `SELECT s.id AS session_id, s.expires_at AS expires_at, s.last_seen_at AS last_seen_at, u.*
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
      )
      .get(id) as (UserRow & { session_id: string; expires_at: string; last_seen_at: string }) | undefined;
    if (!row) return null;
    const now = this.ctx.now();
    if (Date.parse(row.expires_at) <= now.getTime()) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      return null;
    }
    // Sliding expiry; touch at most once per hour to keep writes low.
    if (now.getTime() - Date.parse(row.last_seen_at) > 60 * 60 * 1000) {
      const expires = new Date(now.getTime() + this.ctx.config.sessionTtlDays * 24 * 60 * 60 * 1000);
      this.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(nowIso(now), expires.toISOString(), id);
    }
    const user: UserRow = {
      id: row.id,
      username: row.username,
      password_hash: row.password_hash,
      role: row.role,
      created_at: row.created_at,
      last_login_at: row.last_login_at,
      totp_secret: row.totp_secret ?? null,
      totp_enabled: row.totp_enabled ?? 0,
      totp_pending_secret: row.totp_pending_secret ?? null,
      totp_recovery: row.totp_recovery ?? null,
      totp_last_used_step: row.totp_last_used_step ?? null,
    };
    return { user, sessionId: id };
  }

  requireAuth(token: string | null): { user: UserRow; sessionId: string } {
    const res = this.authenticate(token);
    if (!res) throw unauthorized('Your session is invalid or has expired. Please sign in again.');
    return res;
  }

  revokeSession(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  }

  revokeOtherSessions(userId: string, keepSessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
  }

  revokeAllSessions(userId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  cleanup(): void {
    const now = nowIso(this.ctx.now());
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    this.db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now);
  }

  // ---------------------------------------------------------------- login rate limit

  checkLoginRate(ip: string, username: string): { blocked: boolean; retryAfterSec: number; attempts: number } {
    const now = this.ctx.now().getTime();
    const windowStart = new Date(now - this.ctx.config.loginWindowMs).toISOString();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c, MIN(created_at) AS oldest FROM login_attempts
         WHERE success = 0 AND created_at > ? AND (ip = ? OR username = ?)`,
      )
      .get(windowStart, ip, username.toLowerCase()) as { c: number; oldest: string | null };
    const retryAfterSec = Math.max(1, Math.ceil((Date.parse(row.oldest ?? new Date(now).toISOString()) + this.ctx.config.loginWindowMs - now) / 1000));
    return { blocked: row.c >= this.ctx.config.loginMaxAttempts, retryAfterSec, attempts: row.c };
  }

  recordLoginAttempt(ip: string, username: string, success: boolean): void {
    const now = this.ctx.now();
    const uname = username.toLowerCase().slice(0, 64);
    if (success) {
      this.db.prepare('DELETE FROM login_attempts WHERE username = ? AND success = 0').run(uname);
    } else {
      this.db.prepare('INSERT INTO login_attempts (ip, username, success, created_at) VALUES (?, ?, 0, ?)').run(ip, uname, nowIso(now));
    }
    // Opportunistic cleanup of old rows.
    if (Math.random() < 0.05) {
      this.db.prepare('DELETE FROM login_attempts WHERE created_at < ?').run(new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString());
    }
  }
}
