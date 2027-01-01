import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import QRCode from 'qrcode';
import { APP_VERSION, DEFAULT_UPDATE_URL } from '../config.js';
import type { AppContext } from '../context.js';
import { badRequest, conflict, notFound } from '../errors.js';
import type { BlockedIpRow, UserRow } from '../types.js';
import { generateToken, sha256Hex } from '../crypto.js';
import { compareVersions, newId, nowIso } from '../util.js';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  verifyTotp,
} from './totp.js';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandExecutor = (command: string, args: string[]) => Promise<CommandResult>;

const DOMAIN_RE = /^(?=.{4,253}$)(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,20}$/;
const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]{2,45}$/;

export function isValidIp(input: string): boolean {
  const ip = String(input ?? '').trim();
  if (!IP_RE.test(ip)) return false;
  if (ip.includes('.')) {
    const parts = ip.split('.').map(Number);
    return parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255);
  }
  return /^[0-9a-fA-F:]+$/.test(ip) && ip.includes(':');
}

export function normalizeDomain(input: string): string {
  const domain = String(input ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!DOMAIN_RE.test(domain) || domain.length > 253) throw badRequest('Enter a valid domain name, for example panel.example.com', 'INVALID_DOMAIN');
  return domain;
}

// ---------------------------------------------------------------- pure command / config builders

/** Caddyfile with automatic HTTPS (Let's Encrypt) for the panel domain. */
export function buildCaddyfile(domain: string, upstreamPort: number, email?: string | null): string {
  const lines: string[] = [];
  if (email && EMAIL_RE.test(email)) {
    lines.push('{', `\temail ${email}`, '}', '');
  }
  lines.push(
    `${domain} {`,
    `\treverse_proxy 127.0.0.1:${upstreamPort}`,
    '\tencode zstd gzip',
    '\theader {',
    '\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"',
    '\t\tX-Content-Type-Options "nosniff"',
    '\t}',
    '}',
    '',
  );
  return lines.join('\n');
}

/** nginx reverse-proxy site with an HTTP → HTTPS redirect; certificates are issued by certbot. */
export function buildNginxConfig(domain: string, upstreamPort: number): string {
  return `server {
    listen 80;
    listen [::]:80;
    server_name ${domain};
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name ${domain};

    ssl_certificate /etc/letsencrypt/live/${domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${domain}/privkey.pem;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    client_max_body_size 1024m;

    location / {
        proxy_pass http://127.0.0.1:${upstreamPort};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
    }
}
`;
}

export interface FirewallSpec {
  backend: 'ufw' | 'iptables' | 'nftables';
  sshPort: number;
  panelPort: number;
  https: boolean;
  gamePorts: Array<{ port: number; protocol: 'tcp' | 'udp' }>;
  extraPorts: Array<{ port: number; protocol: 'tcp' | 'udp'; note?: string }>;
}

/** Builds the exact rule set applied by the firewall helper (also used for the preview in the UI). */
export function buildFirewallRules(spec: FirewallSpec): Array<{ protocol: 'tcp' | 'udp'; port: number; action: 'allow'; note: string }> {
  const rules: Array<{ protocol: 'tcp' | 'udp'; port: number; action: 'allow'; note: string }> = [];
  const seen = new Set<string>();
  const add = (port: number, protocol: 'tcp' | 'udp', note: string) => {
    const key = `${port}/${protocol}`;
    if (seen.has(key)) return;
    seen.add(key);
    rules.push({ protocol, port, action: 'allow', note });
  };
  add(spec.sshPort, 'tcp', 'SSH (do not lock yourself out)');
  if (spec.https) {
    add(80, 'tcp', 'HTTP (Let\'s Encrypt certificate check + redirect)');
    add(443, 'tcp', 'HTTPS (panel through reverse proxy)');
  } else {
    add(spec.panelPort, 'tcp', 'RealmPanel web panel');
  }
  for (const g of spec.gamePorts) add(g.port, g.protocol, 'Minecraft server');
  for (const e of spec.extraPorts) add(e.port, e.protocol, e.note || 'Extra server port');
  return rules;
}

/** ufw commands for the firewall rules. SSH is always allowed first so the admin is not locked out. */
export function buildUfwCommands(spec: FirewallSpec): string[][] {
  const rules = buildFirewallRules(spec);
  const cmds: string[][] = [];
  for (const r of rules) cmds.push(['ufw', 'allow', `${r.port}/${r.protocol}`, 'comment', r.note.slice(0, 60)]);
  cmds.push(['ufw', '--force', 'enable']);
  return cmds;
}

/** iptables commands (INPUT policy DROP, established connections + listed ports allowed). */
export function buildIptablesCommands(spec: FirewallSpec): string[][] {
  const rules = buildFirewallRules(spec);
  const cmds: string[][] = [
    ['iptables', '-F', 'INPUT'],
    ['iptables', '-A', 'INPUT', '-i', 'lo', '-j', 'ACCEPT'],
    ['iptables', '-A', 'INPUT', '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT'],
    ['iptables', '-A', 'INPUT', '-p', 'icmp', '-j', 'ACCEPT'],
  ];
  for (const r of rules) cmds.push(['iptables', '-A', 'INPUT', '-p', r.protocol, '--dport', String(r.port), '-j', 'ACCEPT']);
  cmds.push(['iptables', '-P', 'INPUT', 'DROP']);
  return cmds;
}

/** nftables ruleset text. */
export function buildNftRuleset(spec: FirewallSpec): string {
  const rules = buildFirewallRules(spec);
  const lines = [
    'table inet realmpanel {',
    '  chain input {',
    '    type filter hook input priority 0; policy drop;',
    '    iif "lo" accept',
    '    ct state established,related accept',
    '    ip protocol icmp accept',
    '    ip6 nexthdr icmpv6 accept',
  ];
  for (const r of rules) lines.push(`    ${r.protocol} dport ${r.port} accept comment "${r.note.replace(/"/g, '')}"`);
  lines.push('  }', '}', '');
  return lines.join('\n');
}

/** velocity.toml for a Velocity proxy with modern forwarding to the backend servers. */
export function buildVelocityToml(secret: string, bindPort = 25565): string {
  return `# Velocity configuration generated by RealmPanel
bind = "0.0.0.0:${bindPort}"
online-mode = true
player-info-forwarding-mode = "modern"
forwarding-secret-file = "forwarding.secret"
announce-forge = false
kick-existing-players = false
ping-passthrough = "disabled"

[servers]
main = "127.0.0.1:25566"
try = ["main"]

[advanced]
compression-threshold = 256
login-ratelimit = 3000
connection-timeout = 5000
`;
}

export function buildPaperVelocityConfig(secret: string, onlineMode = false): string {
  // config/paper-global.yml (Paper 1.19+). Older Paper versions use config/paper.yml (bungeecord + velocity).
  return `proxies:
  velocity:
    enabled: true
    online-mode: ${onlineMode}
    secret: '${secret.replace(/'/g, "''")}'
  bungee-cord:
    online-mode: true
  proxy-protocol: false
`;
}

// ---------------------------------------------------------------- helper script invocation

export const NET_HELPER_PATH = '/opt/realmpanel/scripts/realmpanel-net.sh';

export function defaultSystemExec(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code?: number }).code as number) : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? err?.message ?? '') });
    });
  });
}

// ---------------------------------------------------------------- panel update metadata

export interface PanelUpdateRelease {
  version: string;
  tag: string;
  changelog: string | null;
  htmlUrl: string | null;
  publishedAt: string | null;
}

/** Extracts a version such as "1.2.0" from release tags ("v1.2.0") and release names ("RealmPanel 1.2.0"). */
export function extractPanelVersion(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const match = /(?:^|[^0-9A-Za-z])v?(\d+(?:\.\d+)*(?:[-+._][0-9A-Za-z.-]+)?)/i.exec(raw);
  return match?.[1] ?? '';
}

/** Parses a GitHub release object, a list of releases, or a list of tags into the newest version. */
export function parsePanelUpdatePayload(data: unknown): PanelUpdateRelease | null {
  const entries = Array.isArray(data) ? data : [data];
  let best: PanelUpdateRelease | null = null;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (obj.draft === true) continue;
    const rawTag =
      typeof obj.tag_name === 'string' && obj.tag_name.trim()
        ? obj.tag_name.trim()
        : typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim()
          : '';
    const version = extractPanelVersion(rawTag);
    if (!version) continue;
    const candidate: PanelUpdateRelease = {
      version,
      tag: rawTag,
      changelog: typeof obj.body === 'string' ? obj.body : null,
      htmlUrl: typeof obj.html_url === 'string' && obj.html_url ? obj.html_url : null,
      publishedAt: typeof obj.published_at === 'string' && obj.published_at ? obj.published_at : null,
    };
    if (!best || compareVersions(candidate.version, best.version) > 0) best = candidate;
  }
  return best;
}

/** GitHub tags endpoint for a repository when the releases/latest endpoint has no release. */
export function githubTagsEndpoint(updateUrl: string): string | null {
  try {
    const url = new URL(updateUrl);
    if (url.hostname !== 'api.github.com') return null;
    const match = /^\/repos\/([^/]+)\/([^/]+)\/releases\/latest\/?$/.exec(url.pathname);
    if (!match) return null;
    return `https://api.github.com/repos/${match[1]}/${match[2]}/tags?per_page=100`;
  } catch {
    return null;
  }
}

function githubTagPageUrl(updateUrl: string, tag: string): string | null {
  try {
    const url = new URL(updateUrl);
    if (url.hostname !== 'api.github.com') return null;
    const match = /^\/repos\/([^/]+)\/([^/]+)\//.exec(url.pathname);
    if (!match) return null;
    return `https://github.com/${match[1]}/${match[2]}/releases/tag/${encodeURIComponent(tag)}`;
  } catch {
    return null;
  }
}

/** Security services: 2FA, sessions, IP blocking, HTTPS/firewall helpers and panel updates. */
export class SecurityService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  // ---------------------------------------------------------------- two-factor authentication (TOTP)

  totpEnabled(userId: string): boolean {
    const row = this.db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(userId) as { totp_enabled: number } | undefined;
    return row?.totp_enabled === 1;
  }

  twoFactorStatus(user: UserRow): { enabled: boolean; pending: boolean; recoveryCodesLeft: number } {
    const row = this.db.prepare('SELECT totp_enabled, totp_pending_secret, totp_recovery FROM users WHERE id = ?').get(user.id) as
      | { totp_enabled: number; totp_pending_secret: string | null; totp_recovery: string | null }
      | undefined;
    let left = 0;
    try {
      const arr = row?.totp_recovery ? (JSON.parse(row.totp_recovery) as unknown[]) : [];
      left = Array.isArray(arr) ? arr.length : 0;
    } catch {
      left = 0;
    }
    return { enabled: row?.totp_enabled === 1, pending: Boolean(row?.totp_pending_secret), recoveryCodesLeft: left };
  }

  /** Starts 2FA setup: stores an encrypted pending secret and returns the QR code + manual key. */
  async beginTwoFactorSetup(user: UserRow): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string }> {
    if (this.totpEnabled(user.id)) throw conflict('Two-factor authentication is already enabled. Disable it first to set up a new device.', 'TOTP_ALREADY_ENABLED');
    const secret = generateTotpSecret();
    const url = otpauthUrl('RealmPanel', user.username, secret);
    const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    this.db.prepare('UPDATE users SET totp_pending_secret = ? WHERE id = ?').run(this.ctx.secretBox.encrypt(secret), user.id);
    return { secret, otpauthUrl: url, qrDataUrl };
  }

  /** Confirms 2FA with a code from the authenticator app. Returns the recovery codes (shown once). */
  confirmTwoFactorSetup(user: UserRow, code: string): { enabled: true; recoveryCodes: string[] } {
    const row = this.db.prepare('SELECT totp_pending_secret FROM users WHERE id = ?').get(user.id) as { totp_pending_secret: string | null } | undefined;
    if (!row?.totp_pending_secret) throw badRequest('Start the two-factor setup first', 'TOTP_NOT_STARTED');
    let secret: string;
    try {
      secret = this.ctx.secretBox.decrypt(row.totp_pending_secret);
    } catch {
      throw badRequest('The pending two-factor secret is unreadable. Start the setup again.', 'TOTP_NOT_STARTED');
    }
    const step = verifyTotp(secret, code, this.ctx.now().getTime());
    if (step === null) throw badRequest('That code is not correct. Check the time on your phone and try the newest code.', 'INVALID_TOTP');
    const recoveryCodes = generateRecoveryCodes(10);
    const hashes = recoveryCodes.map((c) => sha256Hex(normalizeRecoveryCode(c)));
    this.db
      .prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1, totp_pending_secret = NULL, totp_recovery = ?, totp_last_used_step = ? WHERE id = ?')
      .run(this.ctx.secretBox.encrypt(secret), JSON.stringify(hashes), step, user.id);
    return { enabled: true, recoveryCodes };
  }

  /** Verifies a TOTP code or a single-use recovery code for a user with 2FA enabled. */
  verifyTwoFactor(userId: string, codeInput: string): boolean {
    const row = this.db.prepare('SELECT totp_enabled, totp_secret, totp_recovery, totp_last_used_step FROM users WHERE id = ?').get(userId) as
      | { totp_enabled: number; totp_secret: string | null; totp_recovery: string | null; totp_last_used_step: number | null }
      | undefined;
    if (!row || row.totp_enabled !== 1 || !row.totp_secret) return false;
    const input = String(codeInput ?? '').trim();
    if (!input) return false;

    // Recovery code (XXXX-XXXX): hashed, single use.
    const normalized = normalizeRecoveryCode(input);
    if (normalized.length >= 8 && /[A-Z]/.test(normalized)) {
      let hashes: string[] = [];
      try {
        hashes = JSON.parse(row.totp_recovery ?? '[]') as string[];
      } catch {
        hashes = [];
      }
      const hash = sha256Hex(normalized);
      const idx = hashes.indexOf(hash);
      if (idx >= 0) {
        hashes.splice(idx, 1);
        this.db.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(hashes), userId);
        return true;
      }
    }

    let secret: string;
    try {
      secret = this.ctx.secretBox.decrypt(row.totp_secret);
    } catch {
      return false;
    }
    const step = verifyTotp(secret, input, this.ctx.now().getTime());
    if (step === null) return false;
    if (row.totp_last_used_step !== null && step <= row.totp_last_used_step) return false; // replay protection
    this.db.prepare('UPDATE users SET totp_last_used_step = ? WHERE id = ?').run(step, userId);
    return true;
  }

  disableTwoFactor(userId: string, code: string): void {
    const user = this.ctx.auth.getUser(userId);
    if (!user) throw notFound('User not found');
    if (!this.totpEnabled(userId)) throw conflict('Two-factor authentication is not enabled on this account.', 'TOTP_NOT_ENABLED');
    if (!this.verifyTwoFactor(userId, code)) throw badRequest('Enter a valid authenticator code or recovery code.', 'INVALID_TOTP');
    this.db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_pending_secret = NULL, totp_recovery = NULL, totp_last_used_step = NULL WHERE id = ?').run(userId);
  }

  /** Administrator reset: removes 2FA so a locked-out user can sign in and set it up again. */
  resetTwoFactor(userId: string): void {
    const user = this.ctx.auth.getUser(userId);
    if (!user) throw notFound('User not found');
    this.db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_pending_secret = NULL, totp_recovery = NULL, totp_last_used_step = NULL WHERE id = ?').run(userId);
  }

  // ---------------------------------------------------------------- sessions

  listSessions(userId: string, currentSessionId: string | null) {
    const now = nowIso(this.ctx.now());
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    const rows = this.db
      .prepare('SELECT id, created_at, expires_at, last_seen_at, user_agent, ip FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC')
      .all(userId) as Array<{ id: string; created_at: string; expires_at: string; last_seen_at: string; user_agent: string | null; ip: string | null }>;
    return rows.map((r) => ({
      id: r.id.slice(0, 12),
      current: currentSessionId === r.id,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      userAgent: r.user_agent,
      ip: r.ip,
    }));
  }

  /** Revokes one of the user's own sessions by its short public id (first 12 characters). */
  revokeOwnSession(userId: string, shortId: string): boolean {
    if (!/^[a-f0-9]{12}$/.test(shortId)) return false;
    const res = this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(id, 1, 12) = ?').run(userId, shortId);
    return res.changes > 0;
  }

  // ---------------------------------------------------------------- blocked IPs / fail2ban-style protection

  private pruneBlockedIps(): void {
    this.db.prepare('DELETE FROM blocked_ips WHERE expires_at IS NOT NULL AND expires_at <= ?').run(nowIso(this.ctx.now()));
  }

  listBlockedIps(): BlockedIpRow[] {
    this.pruneBlockedIps();
    return this.db.prepare('SELECT * FROM blocked_ips ORDER BY created_at DESC').all() as BlockedIpRow[];
  }

  isIpBlocked(ip: string): BlockedIpRow | null {
    const row = this.db.prepare('SELECT * FROM blocked_ips WHERE ip = ?').get(ip) as BlockedIpRow | undefined;
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= this.ctx.now().getTime()) {
      this.db.prepare('DELETE FROM blocked_ips WHERE ip = ?').run(ip);
      return null;
    }
    return row;
  }

  blockIp(ip: string, reason: string | null, source: string, durationMinutes: number | null): BlockedIpRow {
    if (!isValidIp(ip)) throw badRequest('Enter a valid IPv4 or IPv6 address', 'INVALID_IP');
    const now = this.ctx.now();
    const expiresAt = durationMinutes && durationMinutes > 0 ? new Date(now.getTime() + durationMinutes * 60_000).toISOString() : null;
    this.db
      .prepare(
        `INSERT INTO blocked_ips (ip, reason, source, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(ip) DO UPDATE SET reason = excluded.reason, source = excluded.source, created_at = excluded.created_at, expires_at = excluded.expires_at`,
      )
      .run(ip, reason?.slice(0, 300) ?? null, source, nowIso(now), expiresAt);
    return this.db.prepare('SELECT * FROM blocked_ips WHERE ip = ?').get(ip) as BlockedIpRow;
  }

  unblockIp(ip: string): void {
    this.db.prepare('DELETE FROM blocked_ips WHERE ip = ?').run(ip);
  }

  /** Called after a failed sign-in. Opt-in fail2ban-style ban of the source IP when too many attempts pile up. */
  noteLoginFailure(ip: string, username: string): void {
    if (this.ctx.settings.get('fail2ban_enabled') !== '1') return;
    if (!isValidIp(ip)) return;
    if (this.isIpBlocked(ip)) return;
    const max = Math.max(3, Number(this.ctx.settings.get('fail2ban_max_retries')) || this.ctx.config.loginMaxAttempts);
    const windowStart = new Date(this.ctx.now().getTime() - this.ctx.config.loginWindowMs).toISOString();
    const row = this.db
      .prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE success = 0 AND ip = ? AND created_at > ?')
      .get(ip, windowStart) as { c: number };
    if (row.c < max) return;
    const minutes = Math.min(1440, Math.max(1, Number(this.ctx.settings.get('fail2ban_bantime_min')) || 15));
    this.blockIp(ip, `Automatic block: ${row.c} failed sign-ins for "${username.slice(0, 32)}"`, 'fail2ban', minutes);
    this.recordSecurityEvent('ip_autoblocked', `Blocked ${ip} for ${minutes} minute(s) after ${row.c} failed sign-ins`, ip);
  }

  recordSecurityEvent(kind: string, detail: string, ip?: string | null, user?: { id: string; username: string } | null, alert = true): void {
    try {
      this.db
        .prepare('INSERT INTO security_events (kind, ip, user_id, username, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(kind, ip ?? null, user?.id ?? null, user?.username ?? null, detail.slice(0, 500), nowIso(this.ctx.now()));
    } catch {
      /* never fail the request for a log row */
    }
    if (alert) {
      // Throttle panel Discord alerts per kind to at most one per minute.
      const key = `alert_throttle:${kind}`;
      const last = Number(this.ctx.settings.get(key) || 0);
      const now = this.ctx.now().getTime();
      if (now - last > 60_000) {
        this.ctx.settings.set(key, String(now));
        void this.ctx.alerts.panelAlert(`Security alert: ${kind.replace(/_/g, ' ')}`, detail, [{ name: 'IP', value: ip || 'unknown', inline: true }]);
      }
    }
  }

  listSecurityEvents(limit = 100) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.db.prepare('SELECT * FROM security_events ORDER BY id DESC LIMIT ?').all(n) as Array<Record<string, unknown>>;
  }

  // ---------------------------------------------------------------- system operations (HTTPS, firewall, panel updates)

  canExecSystem(): boolean {
    return Boolean(this.ctx.systemExecEnabled);
  }

  private async exec(command: string, args: string[]): Promise<CommandResult> {
    if (!this.ctx.systemExecEnabled) {
      throw conflict(
        'System changes (HTTPS, firewall, panel updates) are disabled in this environment. They require the RealmPanel systemd service on a Linux VPS.',
        'SYSTEM_OPS_DISABLED',
      );
    }
    return this.ctx.systemExec(command, args);
  }

  private async helper(subcommand: string, args: string[]): Promise<CommandResult> {
    return this.exec('sudo', ['-n', NET_HELPER_PATH, subcommand, ...args]);
  }

  httpsStatus() {
    const domain = this.ctx.settings.get('panel_domain') || null;
    return {
      domain,
      enabled: this.ctx.settings.get('panel_https_enabled') === '1',
      proxyKind: (this.ctx.settings.get('panel_proxy_kind') || 'caddy') as 'caddy' | 'nginx',
      email: this.ctx.settings.get('panel_https_email') || null,
      panelPort: this.effectivePanelPort(),
      canApply: this.canExecSystem(),
      instructions:
        'Point your domain\'s DNS A/AAAA record at this server\'s IP first, open ports 80 and 443 in your provider firewall, then apply HTTPS here. Caddy obtains and renews the certificate automatically (Let\'s Encrypt).',
    };
  }

  private effectivePanelPort(): number {
    const stored = Number(this.ctx.settings.get('panel_port'));
    return Number.isInteger(stored) && stored >= 1 && stored <= 65535 ? stored : this.ctx.config.port;
  }

  async applyHttps(input: { domain: string; email?: string | null; proxyKind?: 'caddy' | 'nginx' }): Promise<{ ok: boolean; domain: string; proxyKind: string; preview: string; output?: string }> {
    const domain = normalizeDomain(input.domain);
    const proxyKind = input.proxyKind ?? ((this.ctx.settings.get('panel_proxy_kind') as 'caddy' | 'nginx') || 'caddy');
    if (proxyKind !== 'caddy' && proxyKind !== 'nginx') throw badRequest('proxyKind must be caddy or nginx');
    const email = input.email ? String(input.email).trim() : '';
    if (email && !EMAIL_RE.test(email)) throw badRequest('Enter a valid email address for Let\'s Encrypt (or leave it empty)', 'INVALID_EMAIL');
    const port = this.effectivePanelPort();
    const preview = proxyKind === 'caddy' ? buildCaddyfile(domain, port, email || null) : buildNginxConfig(domain, port);

    // Always save the desired settings and generated config preview in the data folder.
    this.ctx.settings.set('panel_domain', domain);
    this.ctx.settings.set('panel_proxy_kind', proxyKind);
    this.ctx.settings.set('panel_https_email', email);
    const previewPath = `${this.ctx.config.dataDir}/proxy/realmpanel.${proxyKind === 'caddy' ? 'Caddyfile' : 'conf'}`;
    fs.mkdirSync(`${this.ctx.config.dataDir}/proxy`, { recursive: true });
    fs.writeFileSync(previewPath, preview, 'utf8');
    if (!this.canExecSystem()) {
      return { ok: true, domain, proxyKind, preview, output: 'Saved. System changes are disabled here, so the reverse proxy was not started. On a real VPS the helper applies this automatically.' };
    }
    const res = await this.helper('https-apply', [proxyKind, domain, String(port), email]);
    if (res.code !== 0) throw conflict(`The HTTPS helper failed (exit ${res.code}): ${(res.stderr || res.stdout || '').slice(-400)}`, 'HTTPS_HELPER_FAILED');
    this.ctx.settings.set('panel_https_enabled', '1');
    this.ctx.settings.set('panel_public_url', `https://${domain}`);
    return { ok: true, domain, proxyKind, preview, output: (res.stdout || '').trim().slice(-800) };
  }

  async removeHttps(): Promise<{ ok: boolean; output?: string }> {
    const domain = this.ctx.settings.get('panel_domain') || '';
    const proxyKind = this.ctx.settings.get('panel_proxy_kind') || 'caddy';
    if (this.canExecSystem() && domain) {
      const res = await this.helper('https-remove', [proxyKind, domain]);
      if (res.code !== 0) throw conflict(`The HTTPS helper failed (exit ${res.code}): ${(res.stderr || res.stdout || '').slice(-400)}`, 'HTTPS_HELPER_FAILED');
    }
    this.ctx.settings.delete('panel_https_enabled');
    this.ctx.settings.delete('panel_public_url');
    return { ok: true };
  }

  firewallSpec(overrides: Partial<FirewallSpec> = {}): FirewallSpec {
    const backend = (overrides.backend ?? (this.ctx.settings.get('firewall_backend') || 'ufw')) as FirewallSpec['backend'];
    const sshPort = overrides.sshPort ?? (Number(this.ctx.settings.get('firewall_ssh_port')) || 22);
    const panelPort = overrides.panelPort ?? this.effectivePanelPort();
    const savedHttps = this.ctx.settings.get('firewall_https');
    const https = overrides.https ?? (savedHttps === null ? this.ctx.settings.get('panel_https_enabled') === '1' : savedHttps === '1');
    const rows = this.db.prepare('SELECT port FROM servers').all() as Array<{ port: number }>;
    const gamePorts = overrides.gamePorts ?? rows.flatMap((r) => [
      { port: r.port, protocol: 'tcp' as const },
      { port: r.port, protocol: 'udp' as const },
    ]);
    const extraPorts = overrides.extraPorts ?? [
      { port: 24454, protocol: 'udp' as const, note: 'Simple Voice Chat (when installed)' },
    ];
    return { backend, sshPort, panelPort, https, gamePorts, extraPorts };
  }

  firewallPreview(overrides: Partial<FirewallSpec> = {}) {
    const spec = this.firewallSpec(overrides);
    return {
      spec,
      rules: buildFirewallRules(spec),
      ufw: spec.backend === 'ufw' ? buildUfwCommands(spec) : null,
      iptables: spec.backend === 'iptables' ? buildIptablesCommands(spec) : null,
      nftables: spec.backend === 'nftables' ? buildNftRuleset(spec) : null,
      enabled: this.ctx.settings.get('firewall_managed') === '1',
      canApply: this.canExecSystem(),
    };
  }

  async applyFirewall(overrides: Partial<FirewallSpec> = {}): Promise<{ ok: boolean; spec: FirewallSpec; output?: string; applied: boolean }> {
    const spec = this.firewallSpec(overrides);
    if (!['ufw', 'iptables', 'nftables'].includes(spec.backend)) throw badRequest('backend must be ufw, iptables or nftables');
    if (!Number.isInteger(spec.sshPort) || spec.sshPort < 1 || spec.sshPort > 65535) throw badRequest('SSH port must be between 1 and 65535');
    if (!Number.isInteger(spec.panelPort) || spec.panelPort < 1 || spec.panelPort > 65535) throw badRequest('Panel port must be between 1 and 65535');
    const dir = `${this.ctx.config.dataDir}/proxy`;
    fs.mkdirSync(dir, { recursive: true });
    const specPath = `${dir}/firewall.json`;
    fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');
    fs.writeFileSync(`${dir}/firewall.ufw`, buildUfwCommands(spec).map((c) => c.map((a) => (/[^A-Za-z0-9_./:-]/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a)).join(' ')).join('\n') + '\n', 'utf8');
    fs.writeFileSync(`${dir}/firewall.iptables`, buildIptablesCommands(spec).map((c) => c.join(' ')).join('\n') + '\n', 'utf8');
    fs.writeFileSync(`${dir}/firewall.nft`, buildNftRuleset(spec), 'utf8');
    this.ctx.settings.set('firewall_backend', spec.backend);
    this.ctx.settings.set('firewall_ssh_port', String(spec.sshPort));
    this.ctx.settings.set('firewall_https', spec.https ? '1' : '0');
    if (!this.canExecSystem()) {
      return { ok: true, spec, applied: false, output: 'Firewall rules generated and saved, but not applied here because system changes are disabled in this environment.' };
    }
    const res = await this.helper('firewall-apply', [specPath]);
    if (res.code !== 0) throw conflict(`The firewall helper failed (exit ${res.code}): ${(res.stderr || res.stdout || '').slice(-400)}`, 'FIREWALL_HELPER_FAILED');
    this.ctx.settings.set('firewall_managed', '1');
    return { ok: true, spec, applied: true, output: (res.stdout || '').trim().slice(-800) };
  }

  // ---------------------------------------------------------------- panel updates

  async checkPanelUpdate(): Promise<{
    currentVersion: string;
    latestVersion: string | null;
    updateAvailable: boolean;
    changelog: string | null;
    htmlUrl: string | null;
    publishedAt: string | null;
    repoConfigured: boolean;
    error?: string;
  }> {
    const updateUrl = (this.ctx.config.updateUrl || DEFAULT_UPDATE_URL).trim();
    const base = {
      currentVersion: APP_VERSION,
      latestVersion: null as string | null,
      updateAvailable: false,
      changelog: null as string | null,
      htmlUrl: null as string | null,
      publishedAt: null as string | null,
      repoConfigured: Boolean(this.ctx.config.repoUrl || this.ctx.settings.get('panel_update_repo')),
    };
    try {
      const fetchMetadata = (url: string) =>
        this.ctx.fetchImpl(url, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'RealmPanel/1.0' },
          signal: AbortSignal.timeout(8000),
        });
      let sourceUrl = updateUrl;
      let res = await fetchMetadata(sourceUrl);
      // Repositories that only publish tags have no /releases/latest entry; fall back to the tags list.
      if (res.status === 404) {
        const tagsUrl = githubTagsEndpoint(updateUrl);
        if (tagsUrl) {
          const tagsRes = await fetchMetadata(tagsUrl);
          if (tagsRes.ok) {
            sourceUrl = tagsUrl;
            res = tagsRes;
          }
        }
      }
      if (!res.ok) return { ...base, error: `Update server returned HTTP ${res.status}` };
      const parsed = parsePanelUpdatePayload(await res.json());
      if (!parsed) return { ...base, error: 'The update server did not return a version number.' };
      this.ctx.settings.set('panel_update_last_check', nowIso(this.ctx.now()));
      this.ctx.settings.set('panel_update_latest', parsed.version);
      return {
        ...base,
        latestVersion: parsed.version,
        updateAvailable: compareVersions(parsed.version, APP_VERSION) > 0,
        changelog: parsed.changelog,
        htmlUrl: parsed.htmlUrl ?? githubTagPageUrl(sourceUrl, parsed.tag),
        publishedAt: parsed.publishedAt,
      };
    } catch (err) {
      return { ...base, error: `Could not check for updates: ${(err as Error).message}` };
    }
  }

  // ---------------------------------------------------------------- swap (managed /swapfile through the helper)

  private swapHelperError(res: CommandResult, fallbackCode: string): never {
    const raw = (res.stderr || res.stdout || '').trim();
    const marker = /ERROR\[([A-Z0-9_]+)\]:\s*([^\r\n]*)/.exec(raw);
    const code = marker?.[1] ?? fallbackCode;
    const message = marker?.[2]?.trim() || raw.slice(-400) || `The swap helper failed (exit ${res.code})`;
    throw conflict(message, code);
  }

  async addSwap(input: { sizeMb: number; confirmReplace?: boolean }): Promise<{ ok: boolean; sizeMb: number; output?: string }> {
    const sizeMb = Number(input.sizeMb);
    if (!Number.isInteger(sizeMb) || sizeMb < 256 || sizeMb > 65536) {
      throw badRequest('Swap size must be a whole number between 256 MB and 65536 MB (64 GB)', 'INVALID_SWAP_SIZE');
    }
    const confirmReplace = input.confirmReplace === true;
    const res = await this.helper('swap-add', [String(sizeMb), confirmReplace ? '1' : '0']);
    if (res.code !== 0) this.swapHelperError(res, 'SWAP_ADD_FAILED');
    return { ok: true, sizeMb, output: (res.stdout || '').trim().slice(-800) };
  }

  async removeSwap(): Promise<{ ok: boolean; removedMb: number | null; output?: string }> {
    const res = await this.helper('swap-remove', []);
    if (res.code !== 0) this.swapHelperError(res, 'SWAP_REMOVE_FAILED');
    const output = (res.stdout || '').trim();
    const sizeMatch = /Removed \/swapfile \((\d+)\s*MB/i.exec(output);
    const removedMb = sizeMatch ? Number(sizeMatch[1]) : null;
    return { ok: true, removedMb: Number.isFinite(removedMb) ? removedMb : null, output: output.slice(-800) };
  }

  async applyPanelUpdate(action: 'update' | 'rollback'): Promise<{ ok: boolean; started: boolean; output?: string; message: string }> {
    if (action === 'update' && !this.ctx.config.repoUrl && !this.ctx.settings.get('panel_update_repo')) {
      throw conflict('No update source is configured. Run update.sh with --repo <git url> or set REALMPANEL_REPO on the VPS.', 'NO_UPDATE_SOURCE');
    }
    if (!this.canExecSystem()) {
      return { ok: true, started: false, message: 'Panel updates can only be applied from the installed systemd service on a Linux VPS. Nothing was changed here.' };
    }
    const repo = this.ctx.settings.get('panel_update_repo') || this.ctx.config.repoUrl || '';
    const branch = this.ctx.settings.get('panel_update_branch') || this.ctx.config.repoBranch || 'main';
    const res = action === 'update' ? await this.helper('panel-update', [repo, branch]) : await this.helper('panel-rollback', []);
    if (res.code !== 0) throw conflict(`The panel update helper failed (exit ${res.code}): ${(res.stderr || res.stdout || '').slice(-400)}`, 'PANEL_UPDATE_FAILED');
    return { ok: true, started: true, output: (res.stdout || '').trim().slice(-800), message: action === 'update' ? 'Update started. The panel restarts automatically.' : 'Rollback started. The panel restarts automatically.' };
  }
}

/** Random secret used for the Velocity modern-forwarding secret. */
export function generateProxySecret(): string {
  return generateToken(24);
}

export function randomSecurityId(): string {
  return newId();
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
