import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { badRequest, conflict, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import type { BackupActor } from './backups.js';
import type { BlacklistRow, PlayerHistoryRow, PlayerMuteRow, ServerRow } from '../types.js';
import { isValidPlayerName, newId, nowIso } from '../util.js';

export interface PlayerEntry {
  uuid: string;
  name: string;
}

export interface BannedPlayerEntry {
  uuid: string;
  name: string;
  created: string;
  source: string;
  expires: string;
  reason: string;
}

export interface BannedIpEntry {
  ip: string;
  created: string;
  source: string;
  expires: string;
  reason: string;
}

export interface OpEntry {
  uuid: string;
  name: string;
  level: number;
  bypassesPlayerLimit: boolean;
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function offlineUuid(name: string): string {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x30;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatUuid(raw: string): string {
  const hex = raw.replace(/-/g, '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(hex)) return raw;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isValidIpEntry(ip: string): boolean {
  const value = String(ip ?? '').trim();
  if (IPV4_RE.test(value)) {
    return value.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255);
  }
  return /^[0-9a-fA-F:]{2,45}$/.test(value) && value.includes(':');
}

/**
 * Player lists (online, whitelist, bans, ops, mutes, shared blacklist and history) for one server.
 * Everything is scoped to a server row the caller already owns.
 */
export class PlayerService {
  constructor(private readonly ctx: AppContext) {}

  private dir(server: ServerRow): string {
    return this.ctx.servers.serverDir(server.id);
  }

  private readList(file: string): Array<Record<string, unknown>> {
    return this.ctx.servers.readJsonList(file);
  }

  private async writeList(file: string, data: unknown[]): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }

  whitelist(server: ServerRow): PlayerEntry[] {
    return this.readList(path.join(this.dir(server), 'whitelist.json'))
      .filter((e) => typeof e.name === 'string')
      .map((e) => ({ uuid: String(e.uuid ?? offlineUuid(String(e.name))), name: String(e.name) }));
  }

  bannedPlayers(server: ServerRow): BannedPlayerEntry[] {
    return this.readList(path.join(this.dir(server), 'banned-players.json'))
      .filter((e) => typeof e.name === 'string')
      .map((e) => ({
        uuid: String(e.uuid ?? offlineUuid(String(e.name))),
        name: String(e.name),
        created: String(e.created ?? ''),
        source: String(e.source ?? 'RealmPanel'),
        expires: String(e.expires ?? 'forever'),
        reason: String(e.reason ?? 'Banned by an operator.'),
      }));
  }

  bannedIps(server: ServerRow): BannedIpEntry[] {
    return this.readList(path.join(this.dir(server), 'banned-ips.json'))
      .filter((e) => typeof e.ip === 'string')
      .map((e) => ({
        ip: String(e.ip),
        created: String(e.created ?? ''),
        source: String(e.source ?? 'RealmPanel'),
        expires: String(e.expires ?? 'forever'),
        reason: String(e.reason ?? 'Banned by an operator.'),
      }));
  }

  ops(server: ServerRow): OpEntry[] {
    return this.readList(path.join(this.dir(server), 'ops.json'))
      .filter((e) => typeof e.name === 'string')
      .map((e) => ({
        uuid: String(e.uuid ?? offlineUuid(String(e.name))),
        name: String(e.name),
        level: Number(e.level) || 4,
        bypassesPlayerLimit: Boolean(e.bypassesPlayerLimit),
      }));
  }

  mutes(server: ServerRow): Array<PlayerMuteRow & { active: boolean }> {
    const rows = this.ctx.db.prepare('SELECT * FROM player_mutes WHERE server_id = ? ORDER BY created_at DESC').all(server.id) as PlayerMuteRow[];
    const now = this.ctx.now().getTime();
    return rows.map((r) => ({ ...r, active: r.until === null || Date.parse(r.until) > now }));
  }

  activeMute(serverId: string, player: string): PlayerMuteRow | null {
    const row = this.ctx.db.prepare('SELECT * FROM player_mutes WHERE server_id = ? AND player = ? COLLATE NOCASE').get(serverId, player) as PlayerMuteRow | undefined;
    if (!row) return null;
    if (row.until && Date.parse(row.until) <= this.ctx.now().getTime()) {
      this.ctx.db.prepare('DELETE FROM player_mutes WHERE id = ?').run(row.id);
      return null;
    }
    return row;
  }

  history(server: ServerRow, opts: { player?: string | null; action?: string | null; limit?: number } = {}): PlayerHistoryRow[] {
    const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
    const clauses = ['server_id = ?'];
    const params: unknown[] = [server.id];
    if (opts.player) {
      clauses.push('player = ? COLLATE NOCASE');
      params.push(opts.player);
    }
    if (opts.action) {
      clauses.push('action = ?');
      params.push(opts.action);
    }
    return this.ctx.db
      .prepare(`SELECT * FROM player_history WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit) as PlayerHistoryRow[];
  }

  recordHistory(serverId: string, player: string, action: string, detail: string | null = null, ip: string | null = null): void {
    try {
      this.ctx.db
        .prepare('INSERT INTO player_history (server_id, player, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(serverId, player.slice(0, 64), action, detail ? detail.slice(0, 300) : null, ip, nowIso(this.ctx.now()));
    } catch (err) {
      this.ctx.log?.warn?.({ err }, 'Failed to write player history');
    }
  }

  // ---------------------------------------------------------------- shared blacklist (per panel account)

  blacklistForUser(userId: string): BlacklistRow[] {
    return this.ctx.db
      .prepare("SELECT * FROM panel_blacklist WHERE user_id = ? OR user_id IS NULL ORDER BY created_at DESC")
      .all(userId) as BlacklistRow[];
  }

  addBlacklist(userId: string, kind: 'player' | 'ip', rawValue: string, reason: string | null, createdBy: string): BlacklistRow {
    const value = kind === 'ip' ? String(rawValue ?? '').trim() : String(rawValue ?? '').trim();
    if (kind === 'ip' && !isValidIpEntry(value)) throw badRequest('Enter a valid IPv4 or IPv6 address', 'INVALID_IP');
    if (kind === 'player' && !isValidPlayerName(value)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const existing = this.ctx.db
      .prepare('SELECT * FROM panel_blacklist WHERE user_id = ? AND value = ? COLLATE NOCASE AND kind = ?')
      .get(userId, value, kind) as BlacklistRow | undefined;
    if (existing) throw conflict('That entry is already on the shared blacklist', 'BLACKLIST_EXISTS');
    const id = newId();
    this.ctx.db
      .prepare('INSERT INTO panel_blacklist (id, user_id, value, kind, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, value, kind, reason?.slice(0, 200) ?? null, createdBy, nowIso(this.ctx.now()));
    return this.ctx.db.prepare('SELECT * FROM panel_blacklist WHERE id = ?').get(id) as BlacklistRow;
  }

  removeBlacklist(userId: string, entryId: string): void {
    const res = this.ctx.db.prepare('DELETE FROM panel_blacklist WHERE id = ? AND user_id = ?').run(entryId, userId);
    if (!res.changes) throw notFound('Blacklist entry not found');
  }

  blacklistMatch(server: ServerRow, playerName: string): BlacklistRow | null {
    const row = this.ctx.db
      .prepare("SELECT * FROM panel_blacklist WHERE (user_id = ? OR user_id IS NULL) AND kind = 'player' AND value = ? COLLATE NOCASE")
      .get(server.user_id, playerName) as BlacklistRow | undefined;
    return row ?? null;
  }

  // ---------------------------------------------------------------- UUID lookup

  async lookupUuid(nameInput: string): Promise<{ name: string; uuid: string; source: 'mojang' | 'offline' }> {
    const name = String(nameInput ?? '').trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    try {
      const res = await this.ctx.fetchImpl(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`, {
        headers: { 'User-Agent': 'RealmPanel/1.0 (self-hosted Minecraft server panel)' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as { id?: string; name?: string };
        if (typeof data.id === 'string' && /^[a-fA-F0-9]{32}$/.test(data.id)) {
          return { name: typeof data.name === 'string' ? data.name : name, uuid: formatUuid(data.id), source: 'mojang' };
        }
      }
    } catch {
      // Offline mode / no internet: fall back to the deterministic offline UUID.
    }
    return { name, uuid: offlineUuid(name), source: 'offline' };
  }

  // ---------------------------------------------------------------- list mutations

  private async online(server: ServerRow): Promise<boolean> {
    const status = await this.ctx.servers.getStatus(server, { sample: false });
    return status.containerState === 'running';
  }

  private async refresh(server: ServerRow, command: string): Promise<void> {
    if (await this.online(server)) {
      await this.ctx.servers.sendCommand(server, command).catch(() => undefined);
    }
  }

  async addWhitelist(server: ServerRow, playerInput: string, actor?: BackupActor): Promise<PlayerEntry> {
    const name = playerInput.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const list = this.whitelist(server);
    if (list.some((e) => e.name.toLowerCase() === name.toLowerCase())) throw conflict(`${name} is already on the whitelist`, 'ALREADY_WHITELISTED');
    const { uuid, name: canonical } = await this.lookupUuid(name);
    const entry = { uuid, name: canonical };
    list.push(entry);
    await this.writeList(path.join(this.dir(server), 'whitelist.json'), list);
    this.recordHistory(server.id, canonical, 'whitelist_add', `Added to whitelist by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.whitelist_add', server, details: `Added ${canonical} to the whitelist`, ip: actor?.ip ?? null });
    await this.refresh(server, 'whitelist reload');
    return entry;
  }

  async removeWhitelist(server: ServerRow, playerInput: string, actor?: BackupActor): Promise<void> {
    const name = playerInput.trim();
    const list = this.whitelist(server);
    const next = list.filter((e) => e.name.toLowerCase() !== name.toLowerCase());
    if (next.length === list.length) throw notFound(`${name} is not on the whitelist`);
    await this.writeList(path.join(this.dir(server), 'whitelist.json'), next);
    this.recordHistory(server.id, name, 'whitelist_remove', `Removed from whitelist by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.whitelist_remove', server, details: `Removed ${name} from the whitelist`, ip: actor?.ip ?? null });
    await this.refresh(server, 'whitelist reload');
  }

  async addOp(server: ServerRow, playerInput: string, level: number, actor?: BackupActor): Promise<OpEntry> {
    const name = playerInput.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    if (!Number.isInteger(level) || level < 1 || level > 4) throw badRequest('Op level must be between 1 and 4');
    const { uuid, name: canonical } = await this.lookupUuid(name);
    const list = this.ops(server).filter((e) => e.name.toLowerCase() !== name.toLowerCase());
    const entry: OpEntry = { uuid, name: canonical, level, bypassesPlayerLimit: false };
    list.push(entry);
    await this.writeList(path.join(this.dir(server), 'ops.json'), list);
    this.recordHistory(server.id, canonical, 'op', `Op level ${level} by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.op', server, details: `Made ${canonical} an operator (level ${level})`, ip: actor?.ip ?? null });
    await this.refresh(server, 'op reload');
    return entry;
  }

  async removeOp(server: ServerRow, playerInput: string, actor?: BackupActor): Promise<void> {
    const name = playerInput.trim();
    const list = this.ops(server);
    const next = list.filter((e) => e.name.toLowerCase() !== name.toLowerCase());
    if (next.length === list.length) throw notFound(`${name} is not an operator`);
    await this.writeList(path.join(this.dir(server), 'ops.json'), next);
    this.recordHistory(server.id, name, 'deop', `Removed operator by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.deop', server, details: `Removed operator ${name}`, ip: actor?.ip ?? null });
    await this.refresh(server, 'op reload');
  }

  async banPlayer(server: ServerRow, input: { player: string; reason?: string | null; durationMinutes?: number | null }, actor?: BackupActor): Promise<BannedPlayerEntry> {
    const name = input.player.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const reason = (input.reason ?? 'Banned by an operator.').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Banned by an operator.';
    const { uuid, name: canonical } = await this.lookupUuid(name);
    const now = this.ctx.now();
    const minutes = input.durationMinutes ?? null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 60 * 24 * 3650)) throw badRequest('Ban duration must be between 1 and 5,256,000 minutes (or leave it empty for a permanent ban)');
    const entry: BannedPlayerEntry = {
      uuid,
      name: canonical,
      created: nowIso(now),
      source: actor?.user?.username ?? 'RealmPanel',
      expires: minutes ? new Date(now.getTime() + minutes * 60_000).toISOString() : 'forever',
      reason,
    };
    const list = this.bannedPlayers(server).filter((e) => e.name.toLowerCase() !== canonical.toLowerCase());
    list.push(entry);
    await this.writeList(path.join(this.dir(server), 'banned-players.json'), list);
    this.recordHistory(server.id, canonical, 'ban', `${reason}${minutes ? ` (${minutes} min)` : ' (permanent)'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.ban', server, details: `Banned ${canonical}: ${reason}${minutes ? ` (${minutes} min)` : ''}`, ip: actor?.ip ?? null });
    if (await this.online(server)) {
      // Run the vanilla ban command so the player is kicked immediately (and temp-ban duration is visible in-game).
      const seconds = minutes ? minutes * 60 : 0;
      await this.ctx.servers.sendCommand(server, `ban ${canonical} ${reason}${seconds ? ` (${seconds}s)` : ''}`).catch(() => undefined);
    }
    void this.ctx.alerts.serverAlert(server.id, 'player', {
      title: 'Player banned',
      description: `**${canonical}** was banned on **${server.name}**`,
      fields: [{ name: 'Reason', value: reason, inline: true }, { name: 'Duration', value: minutes ? `${minutes} minute(s)` : 'Permanent', inline: true }, { name: 'By', value: actor?.user?.username ?? 'Panel', inline: true }],
      color: 0xef4444,
    });
    return entry;
  }

  async unbanPlayer(server: ServerRow, playerInput: string, actor?: BackupActor): Promise<void> {
    const name = playerInput.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const list = this.bannedPlayers(server);
    const next = list.filter((e) => e.name.toLowerCase() !== name.toLowerCase());
    if (next.length === list.length) throw notFound(`${name} is not banned on this server`);
    await this.writeList(path.join(this.dir(server), 'banned-players.json'), next);
    this.recordHistory(server.id, name, 'unban', `Unbanned by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.unban', server, details: `Unbanned ${name}`, ip: actor?.ip ?? null });
    await this.refresh(server, `pardon ${name}`);
  }

  async banIp(server: ServerRow, input: { ip: string; reason?: string | null; durationMinutes?: number | null }, actor?: BackupActor): Promise<BannedIpEntry> {
    const ip = input.ip.trim();
    if (!isValidIpEntry(ip)) throw badRequest('Enter a valid IPv4 or IPv6 address', 'INVALID_IP');
    const reason = (input.reason ?? 'Banned by an operator.').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Banned by an operator.';
    const now = this.ctx.now();
    const minutes = input.durationMinutes ?? null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 60 * 24 * 3650)) throw badRequest('Ban duration must be between 1 and 5,256,000 minutes (or leave it empty for a permanent ban)');
    const entry: BannedIpEntry = {
      ip,
      created: nowIso(now),
      source: actor?.user?.username ?? 'RealmPanel',
      expires: minutes ? new Date(now.getTime() + minutes * 60_000).toISOString() : 'forever',
      reason,
    };
    const list = this.bannedIps(server).filter((e) => e.ip !== ip);
    list.push(entry);
    await this.writeList(path.join(this.dir(server), 'banned-ips.json'), list);
    this.recordHistory(server.id, ip, 'ip_ban', `${reason}${minutes ? ` (${minutes} min)` : ' (permanent)'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.ip_ban', server, details: `Banned IP ${ip}: ${reason}${minutes ? ` (${minutes} min)` : ''}`, ip: actor?.ip ?? null });
    await this.refresh(server, `ban-ip ${ip} ${reason}`);
    void this.ctx.alerts.serverAlert(server.id, 'player', {
      title: 'IP address banned',
      description: `**${ip}** was banned on **${server.name}**`,
      fields: [{ name: 'Reason', value: reason, inline: true }, { name: 'Duration', value: minutes ? `${minutes} minute(s)` : 'Permanent', inline: true }],
      color: 0xef4444,
    });
    return entry;
  }

  async unbanIp(server: ServerRow, ipInput: string, actor?: BackupActor): Promise<void> {
    const ip = ipInput.trim();
    const list = this.bannedIps(server);
    const next = list.filter((e) => e.ip !== ip);
    if (next.length === list.length) throw notFound(`${ip} is not banned on this server`);
    await this.writeList(path.join(this.dir(server), 'banned-ips.json'), next);
    this.recordHistory(server.id, ip, 'ip_unban', `Unbanned by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.ip_unban', server, details: `Unbanned IP ${ip}`, ip: actor?.ip ?? null });
    await this.refresh(server, `pardon-ip ${ip}`);
  }

  async kick(server: ServerRow, playerInput: string, reason: string | null, actor?: BackupActor): Promise<string> {
    const name = playerInput.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const cleanReason = (reason ?? 'Kicked by an operator.').replace(/[\r\n]+/g, ' ').trim().slice(0, 100) || 'Kicked by an operator.';
    const command = `kick ${name} ${cleanReason}`;
    await this.ctx.servers.sendCommand(server, command, actor);
    this.recordHistory(server.id, name, 'kick', cleanReason, actor?.ip ?? null);
    return command;
  }

  async mute(server: ServerRow, playerInput: string, reasonInput: string | null, durationMinutes: number | null, actor?: BackupActor): Promise<PlayerMuteRow> {
    const name = playerInput.trim();
    if (!isValidPlayerName(name)) throw badRequest('Player names may only contain letters, numbers and underscores (1-16 characters)');
    const reason = (reasonInput ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || null;
    if (durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 60 * 24 * 3650)) throw badRequest('Mute duration must be between 1 and 5,256,000 minutes (or leave it empty for a permanent mute)');
    const now = this.ctx.now();
    const until = durationMinutes ? new Date(now.getTime() + durationMinutes * 60_000).toISOString() : null;
    const existing = this.ctx.db.prepare('SELECT id FROM player_mutes WHERE server_id = ? AND player = ? COLLATE NOCASE').get(server.id, name) as { id: string } | undefined;
    const id = existing?.id ?? newId();
    if (existing) {
      this.ctx.db.prepare('UPDATE player_mutes SET reason = ?, until = ?, created_by = ?, created_at = ? WHERE id = ?').run(reason, until, actor?.user?.username ?? null, nowIso(now), id);
    } else {
      this.ctx.db
        .prepare('INSERT INTO player_mutes (id, server_id, player, reason, until, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, server.id, name, reason, until, actor?.user?.username ?? null, nowIso(now));
    }
    this.recordHistory(server.id, name, 'mute', `${reason ?? 'Muted'}${durationMinutes ? ` (${durationMinutes} min)` : ' (permanent)'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.mute', server, details: `Muted ${name}${reason ? `: ${reason}` : ''}${durationMinutes ? ` (${durationMinutes} min)` : ''}`, ip: actor?.ip ?? null });
    await this.refresh(server, `tell ${name} You are muted${reason ? `: ${reason}` : ''}`);
    return this.ctx.db.prepare('SELECT * FROM player_mutes WHERE id = ?').get(id) as PlayerMuteRow;
  }

  unmute(server: ServerRow, playerInput: string, actor?: BackupActor): void {
    const name = playerInput.trim();
    const res = this.ctx.db.prepare('DELETE FROM player_mutes WHERE server_id = ? AND player = ? COLLATE NOCASE').run(server.id, name);
    if (!res.changes) throw notFound(`${name} is not muted on this server`);
    this.recordHistory(server.id, name, 'unmute', `Unmuted by ${actor?.user?.username ?? 'panel'}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.unmute', server, details: `Unmuted ${name}`, ip: actor?.ip ?? null });
  }

  // ---------------------------------------------------------------- import / export

  exportLists(server: ServerRow) {
    return {
      exportedAt: nowIso(this.ctx.now()),
      server: { id: server.id, name: server.name },
      whitelist: this.whitelist(server),
      bannedPlayers: this.bannedPlayers(server),
      bannedIps: this.bannedIps(server),
      ops: this.ops(server),
      mutes: this.mutes(server).map(({ id: _id, server_id: _sid, active: _a, ...rest }) => rest),
    };
  }

  /** Imports lists (replace or merge). Every entry is validated; unknown fields are dropped. */
  async importLists(server: ServerRow, payload: unknown, mode: 'merge' | 'replace', actor?: BackupActor): Promise<{ whitelist: number; bannedPlayers: number; bannedIps: number; ops: number }> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw badRequest('Import data must be a JSON object with whitelist, bannedPlayers, bannedIps and/or ops lists');
    const data = payload as Record<string, unknown>;
    const arr = (key: string): unknown[] | null => {
      if (data[key] === undefined) return null;
      if (!Array.isArray(data[key])) throw badRequest(`"${key}" must be a list`);
      if ((data[key] as unknown[]).length > 5000) throw badRequest(`"${key}" has too many entries (max 5000)`);
      return data[key] as unknown[];
    };
    const counts = { whitelist: 0, bannedPlayers: 0, bannedIps: 0, ops: 0 };
    const dir = this.dir(server);

    const wl = arr('whitelist');
    if (wl) {
      const parsed: PlayerEntry[] = [];
      for (const item of wl) {
        const e = item as { name?: unknown; uuid?: unknown };
        const name = String(e?.name ?? '').trim();
        if (!isValidPlayerName(name)) throw badRequest(`Invalid whitelist entry: ${name.slice(0, 32)}`);
        if (parsed.some((p) => p.name.toLowerCase() === name.toLowerCase())) continue;
        const uuid = typeof e.uuid === 'string' && /^[a-fA-F0-9-]{32,36}$/.test(e.uuid) ? formatUuid(e.uuid) : offlineUuid(name);
        parsed.push({ uuid, name });
      }
      const next = mode === 'replace' ? parsed : [...this.whitelist(server).filter((e) => !parsed.some((p) => p.name.toLowerCase() === e.name.toLowerCase())), ...parsed];
      await this.writeList(path.join(dir, 'whitelist.json'), next);
      counts.whitelist = parsed.length;
    }

    const bp = arr('bannedPlayers');
    if (bp) {
      const parsed: BannedPlayerEntry[] = [];
      for (const item of bp) {
        const e = item as Record<string, unknown>;
        const name = String(e?.name ?? '').trim();
        if (!isValidPlayerName(name)) throw badRequest(`Invalid banned player entry: ${name.slice(0, 32)}`);
        if (parsed.some((p) => p.name.toLowerCase() === name.toLowerCase())) continue;
        const uuid = typeof e.uuid === 'string' && /^[a-fA-F0-9-]{32,36}$/.test(e.uuid) ? formatUuid(e.uuid) : offlineUuid(name);
        parsed.push({
          uuid,
          name,
          created: typeof e.created === 'string' ? e.created.slice(0, 40) : nowIso(this.ctx.now()),
          source: typeof e.source === 'string' ? e.source.slice(0, 60) : 'RealmPanel import',
          expires: typeof e.expires === 'string' ? e.expires.slice(0, 40) : 'forever',
          reason: typeof e.reason === 'string' ? e.reason.slice(0, 200) : 'Banned by an operator.',
        });
      }
      const next = mode === 'replace' ? parsed : [...this.bannedPlayers(server).filter((e) => !parsed.some((p) => p.name.toLowerCase() === e.name.toLowerCase())), ...parsed];
      await this.writeList(path.join(dir, 'banned-players.json'), next);
      counts.bannedPlayers = parsed.length;
    }

    const bi = arr('bannedIps');
    if (bi) {
      const parsed: BannedIpEntry[] = [];
      for (const item of bi) {
        const e = item as Record<string, unknown>;
        const ip = String(e?.ip ?? '').trim();
        if (!isValidIpEntry(ip)) throw badRequest(`Invalid banned IP entry: ${ip.slice(0, 45)}`);
        if (parsed.some((p) => p.ip === ip)) continue;
        parsed.push({
          ip,
          created: typeof e.created === 'string' ? e.created.slice(0, 40) : nowIso(this.ctx.now()),
          source: typeof e.source === 'string' ? e.source.slice(0, 60) : 'RealmPanel import',
          expires: typeof e.expires === 'string' ? e.expires.slice(0, 40) : 'forever',
          reason: typeof e.reason === 'string' ? e.reason.slice(0, 200) : 'Banned by an operator.',
        });
      }
      const next = mode === 'replace' ? parsed : [...this.bannedIps(server).filter((e) => !parsed.some((p) => p.ip === e.ip)), ...parsed];
      await this.writeList(path.join(dir, 'banned-ips.json'), next);
      counts.bannedIps = parsed.length;
    }

    const ops = arr('ops');
    if (ops) {
      const parsed: OpEntry[] = [];
      for (const item of ops) {
        const e = item as Record<string, unknown>;
        const name = String(e?.name ?? '').trim();
        if (!isValidPlayerName(name)) throw badRequest(`Invalid operator entry: ${name.slice(0, 32)}`);
        if (parsed.some((p) => p.name.toLowerCase() === name.toLowerCase())) continue;
        const level = Number(e.level);
        parsed.push({
          uuid: typeof e.uuid === 'string' && /^[a-fA-F0-9-]{32,36}$/.test(e.uuid) ? formatUuid(e.uuid) : offlineUuid(name),
          name,
          level: Number.isInteger(level) && level >= 1 && level <= 4 ? level : 4,
          bypassesPlayerLimit: Boolean(e.bypassesPlayerLimit),
        });
      }
      const next = mode === 'replace' ? parsed : [...this.ops(server).filter((e) => !parsed.some((p) => p.name.toLowerCase() === e.name.toLowerCase())), ...parsed];
      await this.writeList(path.join(dir, 'ops.json'), next);
      counts.ops = parsed.length;
    }

    this.recordHistory(server.id, 'lists', 'import', `Imported player lists (${mode}) by ${actor?.user?.username ?? 'panel'}: ${JSON.stringify(counts)}`, actor?.ip ?? null);
    this.ctx.audit.log({ user: actor?.user ?? null, action: 'player.lists_import', server, details: `Imported player lists (${mode}): ${JSON.stringify(counts)}`, ip: actor?.ip ?? null });
    await this.refresh(server, 'whitelist reload');
    return counts;
  }
}
