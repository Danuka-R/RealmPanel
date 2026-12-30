import { useRef, useState, type FormEvent } from 'react';
import {
  Ban,
  CircleUser,
  Clock,
  Crown,
  Download,
  History,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldOff,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  VolumeX,
} from 'lucide-react';
import {
  api,
  errorMessage,
  type BlacklistEntry,
  type PlayerExportData,
  type PlayerHistoryEntry,
  type PlayerMute,
  type PlayersManageResponse,
  type Server,
} from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, useConfirm, useToast } from '../../ui';
import { formatDateTime, timeAgo } from '../../format';

const PLAYER_RE = /^[A-Za-z0-9_]{1,16}$/;

function validName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Enter a player name';
  if (!PLAYER_RE.test(name)) return 'Use 1–16 letters, numbers or underscores (no spaces)';
  return null;
}

function parseDuration(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

interface QuickAction {
  kind: 'kick' | 'ban' | 'mute';
  player: string;
}

export function PlayersTab({ server }: { server: Server }) {
  const toast = useToast();
  const res = useResource<PlayersManageResponse>(() => api.get<PlayersManageResponse>(`/api/servers/${server.id}/players/manage`), [server.id], { intervalMs: 5000 });
  const data = res.data;
  const manage = data;
  const isOnline = data?.serverState === 'online';

  const [quick, setQuick] = useState<QuickAction | null>(null);
  const [quickReason, setQuickReason] = useState('');
  const [quickDuration, setQuickDuration] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const reload = () => res.reload({ quiet: true });

  const runQuick = async (act: QuickAction['kind'], player: string, reason?: string, durationMinutes?: number): Promise<boolean> => {
    try {
      if (act === 'kick') {
        const r = await api.post<{ ok: boolean; command: string }>(`/api/servers/${server.id}/players/kick`, { player, reason: reason || undefined });
        toast.success(`Kicked ${player} (/${r.command})`);
      } else if (act === 'ban') {
        await api.post(`/api/servers/${server.id}/players/ban`, { player, reason: reason || null, durationMinutes: durationMinutes ?? null });
        toast.success(`Banned ${player}`);
      } else {
        await api.post(`/api/servers/${server.id}/players/mute`, { player, reason: reason || null, durationMinutes: durationMinutes ?? null });
        toast.success(`Muted ${player}`);
      }
      window.setTimeout(reload, 400);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    }
  };

  const openQuick = (kind: QuickAction['kind'], player: string) => {
    setQuick({ kind, player });
    setQuickReason('');
    setQuickDuration('');
  };

  const confirmQuick = async () => {
    if (!quick || quickBusy) return;
    setQuickBusy(true);
    const ok = await runQuick(quick.kind, quick.player, quickReason.trim() || undefined, parseDuration(quickDuration));
    setQuickBusy(false);
    if (ok) setQuick(null);
  };

  const quickRow = async (kind: 'kick' | 'ban' | 'mute', player: string) => {
    if (kind === 'kick' || kind === 'ban' || kind === 'mute') {
      // Kick and ban open a small dialog for an optional reason; mute too (with duration).
      openQuick(kind, player);
      return;
    }
    setRowBusy(`${kind}:${player}`);
    await runQuick(kind, player);
    setRowBusy(null);
  };

  const unmute = async (m: PlayerMute) => {
    setRowBusy(`unmute:${m.player}`);
    try {
      await api.post(`/api/servers/${server.id}/players/unmute`, { player: m.player });
      toast.success(`${m.player} is no longer muted.`);
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <div className="stack">
      {/* ------------------------------------------------------------ online */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Users size={18} /> Online players
              {manage && isOnline && (
                <Badge tone={manage.online.length ? 'green' : 'slate'}>
                  {manage.online.length} / {manage.maxPlayers}
                </Badge>
              )}
            </h2>
            <p className="card-subtitle">Kick, ban or mute players who are connected right now. Changes to the lists below work even while the server is stopped.</p>
          </div>
          <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && data !== null}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {res.error && !data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {!data && res.loading ? (
            <LoadingBlock label="Loading players…" />
          ) : !manage ? null : manage.online.length === 0 ? (
            <EmptyState
              icon={<Users size={28} />}
              title={isOnline ? 'No players online right now' : 'The server is offline'}
              text={isOnline ? 'When someone joins, they will appear here with quick kick, ban and mute buttons.' : 'Start the server to see who is online. Every player list is shown below.'}
            />
          ) : (
            <div className="player-grid">
              {manage.online.map((name) => (
                <div key={name} className="online-player">
                  <span className="avatar avatar-player" aria-hidden="true">
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="online-player-name">{name}</span>
                  <div className="row wrap">
                    <Button size="sm" variant="outline" loading={rowBusy === `kick:${name}`} onClick={() => void quickRow('kick', name)} icon={<UserMinus size={14} />}>
                      Kick
                    </Button>
                    <Button size="sm" variant="danger-outline" loading={rowBusy === `ban:${name}`} onClick={() => void quickRow('ban', name)} icon={<Ban size={14} />}>
                      Ban
                    </Button>
                    <Button size="sm" variant="outline" loading={rowBusy === `mute:${name}`} onClick={() => void quickRow('mute', name)} icon={<VolumeX size={14} />}>
                      Mute
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {manage && (manage.whitelistEnforced || manage.lockdownMode) && (
            <div className="row wrap">
              {manage.whitelistEnforced && <Badge tone="green">Whitelist enforced</Badge>}
              {manage.lockdownMode && <Badge tone="red">Lockdown on — new joins are kicked</Badge>}
              <span className="muted small">Change these switches in the Security tab.</span>
            </div>
          )}
        </div>
      </div>

      {manage && (
        <>
          <div className="grid-2">
            <WhitelistCard server={server} entries={manage.whitelist} onChanged={reload} />
            <OpsCard server={server} entries={manage.ops} onChanged={reload} />
          </div>

          <div className="grid-2">
            <BansCard server={server} banned={manage.banned} bannedIps={manage.bannedIps} rowBusy={rowBusy} setRowBusy={setRowBusy} onChanged={reload} />
            <MutesCard mutes={manage.mutes} rowBusy={rowBusy} onUnmute={unmute} />
          </div>

          <div className="grid-2">
            <BlacklistCard entries={manage.blacklist} serverName={server.name} onChanged={reload} />
            <LookupCard />
          </div>
        </>
      )}

      <ImportExportCard server={server} onChanged={reload} />
      <HistoryCard serverId={server.id} />

      {quick && (
        <Modal
          title={
            quick.kind === 'ban' ? `Ban “${quick.player}”?` : quick.kind === 'mute' ? `Mute “${quick.player}”?` : `Kick “${quick.player}”?`
          }
          size="sm"
          onClose={() => !quickBusy && setQuick(null)}
          busy={quickBusy}
          footer={
            <>
              <Button variant="outline" onClick={() => setQuick(null)} disabled={quickBusy}>
                Cancel
              </Button>
              <Button variant={quick.kind === 'ban' ? 'danger' : 'primary'} loading={quickBusy} onClick={() => void confirmQuick()}>
                {quick.kind === 'ban' ? 'Ban player' : quick.kind === 'mute' ? 'Mute player' : 'Kick player'}
              </Button>
            </>
          }
        >
          <div className="stack">
            <p className="muted">
              {quick.kind === 'ban'
                ? 'Banned players cannot rejoin until you unban them. Leave the duration empty for a permanent ban.'
                : quick.kind === 'mute'
                  ? 'Muted players stay muted until you unmute them or the duration runs out. Mutes are tracked by RealmPanel and shown in the console.'
                  : 'Kicked players can rejoin right away. The server must be running.'}
            </p>
            <Field label="Reason (optional)" htmlFor="quick-reason">
              <input
                id="quick-reason"
                className="input"
                value={quickReason}
                onChange={(e) => setQuickReason(e.target.value)}
                placeholder={quick.kind === 'ban' ? 'e.g. Griefing' : quick.kind === 'mute' ? 'e.g. Spamming chat' : 'e.g. Please read the rules'}
                maxLength={200}
                autoFocus
              />
            </Field>
            {quick.kind !== 'kick' && (
              <Field label="Duration in minutes (optional)" htmlFor="quick-duration" hint="Leave empty for permanent.">
                <input id="quick-duration" className="input" type="number" min={1} max={525600} value={quickDuration} onChange={(e) => setQuickDuration(e.target.value)} placeholder="Permanent" />
              </Field>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Whitelist
// ---------------------------------------------------------------------------

function WhitelistCard({
  server,
  entries,
  onChanged,
}: {
  server: Server;
  entries: PlayersManageResponse['whitelist'];
  onChanged: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const err = validName(name);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (err || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/players/whitelist`, { player: name.trim() });
      toast.success(`${name.trim()} added to the whitelist (UUID looked up automatically).`);
      setName('');
      setTouched(false);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (player: string) => {
    setRowBusy(player);
    try {
      await api.delete(`/api/servers/${server.id}/players/whitelist/${encodeURIComponent(player)}`);
      toast.success(`${player} removed from the whitelist.`);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <UserPlus size={17} /> Whitelist <Badge tone="slate">{entries.length}</Badge>
        </h2>
        <p className="card-subtitle">Only these players may join when the whitelist is enforced. UUIDs are looked up from Mojang (an offline UUID is used if Mojang cannot be reached).</p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void add(e)} className="row wrap" noValidate style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <Field label="Add player to whitelist" htmlFor="wl-name" error={touched ? err : null}>
              <input
                id="wl-name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Notch"
                maxLength={16}
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          </div>
          <div className="field" style={{ paddingTop: 22 }}>
            <Button type="submit" loading={busy} disabled={!name.trim()} icon={<UserPlus size={15} />}>
              Add
            </Button>
          </div>
        </form>
        {entries.length === 0 ? (
          <p className="muted small">Nobody is on the whitelist yet.</p>
        ) : (
          <ul className="list-rows">
            {entries.map((w) => (
              <li key={w.uuid} className="list-row">
                <div>
                  <span className="mono">{w.name}</span>
                  <div className="muted small mono break-all">{w.uuid}</div>
                </div>
                <Button size="sm" variant="outline" loading={rowBusy === w.name} onClick={() => void remove(w.name)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

function OpsCard({ server, entries, onChanged }: { server: Server; entries: PlayersManageResponse['ops']; onChanged: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [level, setLevel] = useState('4');
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const err = validName(name);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (err || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/players/op`, { player: name.trim(), level: Number(level) || 4 });
      toast.success(`${name.trim()} is now an operator (level ${level}).`);
      setName('');
      setTouched(false);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (player: string) => {
    setRowBusy(player);
    try {
      await api.post(`/api/servers/${server.id}/players/deop`, { player });
      toast.success(`${player} is no longer an operator.`);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Crown size={17} /> Operators <Badge tone="slate">{entries.length}</Badge>
        </h2>
        <p className="card-subtitle">Operators can use admin commands in-game. Level 4 is full operator access; level 1 can bypass spawn protection.</p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void add(e)} className="row wrap" noValidate style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <Field label="Player name" htmlFor="op-name" error={touched ? err : null}>
              <input id="op-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Notch" maxLength={16} autoCapitalize="none" spellCheck={false} />
            </Field>
          </div>
          <Field label="Level" htmlFor="op-level">
            <select id="op-level" className="select" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="4">4 — full operator</option>
              <option value="3">3 — manage players</option>
              <option value="2">2 — use cheats</option>
              <option value="1">1 — bypass spawn protection</option>
            </select>
          </Field>
          <div className="field" style={{ paddingTop: 22 }}>
            <Button type="submit" loading={busy} disabled={!name.trim()} icon={<Crown size={15} />}>
              Make op
            </Button>
          </div>
        </form>
        {entries.length === 0 ? (
          <p className="muted small">No operators yet.</p>
        ) : (
          <ul className="list-rows">
            {entries.map((o) => (
              <li key={o.uuid} className="list-row">
                <div>
                  <span className="mono">{o.name}</span> <Badge tone="slate">level {o.level}</Badge>
                  <div className="muted small mono break-all">{o.uuid}</div>
                </div>
                <Button size="sm" variant="outline" loading={rowBusy === o.name} onClick={() => void remove(o.name)}>
                  Deop
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Bans (players + IPs)
// ---------------------------------------------------------------------------

function BansCard({
  server,
  banned,
  bannedIps,
  rowBusy,
  setRowBusy,
  onChanged,
}: {
  server: Server;
  banned: PlayersManageResponse['banned'];
  bannedIps: PlayersManageResponse['bannedIps'];
  rowBusy: string | null;
  setRowBusy: (v: string | null) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState('');
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [ip, setIp] = useState('');
  const [ipReason, setIpReason] = useState('');
  const [ipDuration, setIpDuration] = useState('');
  const [ipBusy, setIpBusy] = useState(false);
  const [ipTouched, setIpTouched] = useState(false);
  const err = validName(name);
  const ipErr = !ip.trim() ? 'Enter an IP address' : ip.trim().length < 2 ? 'That IP address looks too short' : null;

  const ban = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (err || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/players/ban`, {
        player: name.trim(),
        reason: reason.trim() || null,
        durationMinutes: parseDuration(duration) ?? null,
      });
      toast.success(`Banned ${name.trim()}`);
      setName('');
      setReason('');
      setDuration('');
      setTouched(false);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const unban = async (player: string) => {
    setRowBusy(`unban:${player}`);
    try {
      await api.post(`/api/servers/${server.id}/players/unban`, { player });
      toast.success(`Unbanned ${player}`);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setRowBusy(null);
    }
  };

  const banIp = async (e: FormEvent) => {
    e.preventDefault();
    setIpTouched(true);
    if (ipErr || ipBusy) return;
    setIpBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/players/ban-ip`, {
        ip: ip.trim(),
        reason: ipReason.trim() || null,
        durationMinutes: parseDuration(ipDuration) ?? null,
      });
      toast.success(`Banned IP ${ip.trim()}`);
      setIp('');
      setIpReason('');
      setIpDuration('');
      setIpTouched(false);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setIpBusy(false);
    }
  };

  const unbanIpConfirm = async (addr: string) => {
    const ok = await confirm({ title: `Unban IP ${addr}?`, message: 'Players connecting from this address will be allowed to join again.', confirmLabel: 'Unban IP' });
    if (!ok) return;
    setRowBusy(`unban-ip:${addr}`);
    try {
      await api.post(`/api/servers/${server.id}/players/unban-ip`, { ip: addr });
      toast.success(`Unbanned IP ${addr}`);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Ban size={17} /> Banned players &amp; IPs
          <Badge tone="slate">{banned.length} player{banned.length === 1 ? '' : 's'}</Badge>
          <Badge tone="slate">{bannedIps.length} IP{bannedIps.length === 1 ? '' : 's'}</Badge>
        </h2>
        <p className="card-subtitle">Stored in the server&apos;s banned-players.json and banned-ips.json files. A temporary ban is removed automatically after its duration the next time the server reads the list.</p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void ban(e)} className="stack" noValidate>
          <div className="subheading">
            <CircleUser size={14} /> Ban a player
          </div>
          <div className="form-grid">
            <Field label="Player name" htmlFor="ban-name" error={touched ? err : null}>
              <input id="ban-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Griefer123" maxLength={16} autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field label="Reason (optional)" htmlFor="ban-reason">
              <input id="ban-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Shown when they try to join" maxLength={200} />
            </Field>
            <Field label="Duration in minutes (optional)" htmlFor="ban-duration">
              <input id="ban-duration" className="input" type="number" min={1} max={525600} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="Permanent" />
            </Field>
          </div>
          <div className="row">
            <Button type="submit" variant="danger-outline" loading={busy} disabled={!name.trim()} icon={<Ban size={15} />}>
              Ban player
            </Button>
          </div>
        </form>

        {banned.length === 0 ? (
          <p className="muted small">No players are banned.</p>
        ) : (
          <ul className="list-rows">
            {banned.map((b) => (
              <li key={b.uuid || b.name} className="list-row list-row-stack">
                <div>
                  <span className="mono">{b.name || b.uuid}</span>
                  {b.expires && b.expires !== 'forever' && <Badge tone="amber">until {formatDateTime(b.expires)}</Badge>}
                  {b.reason && <div className="muted small">Reason: {b.reason}</div>}
                  <div className="muted small">
                    by {b.source || 'Server'}
                    {b.created ? ` · ${timeAgo(b.created)}` : ''}
                  </div>
                </div>
                <Button size="sm" variant="outline" disabled={rowBusy !== null} loading={rowBusy === `unban:${b.name}`} onClick={() => void unban(b.name)}>
                  Unban
                </Button>
              </li>
            ))}
          </ul>
        )}

        <hr className="divider" />

        <form onSubmit={(e) => void banIp(e)} className="stack" noValidate>
          <div className="subheading">
            <Ban size={14} /> Ban an IP address
          </div>
          <div className="form-grid">
            <Field label="IP address" htmlFor="ban-ip" error={ipTouched ? ipErr : null}>
              <input id="ban-ip" className="input mono" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.10" maxLength={64} spellCheck={false} />
            </Field>
            <Field label="Reason (optional)" htmlFor="ban-ip-reason">
              <input id="ban-ip-reason" className="input" value={ipReason} onChange={(e) => setIpReason(e.target.value)} maxLength={200} />
            </Field>
            <Field label="Duration in minutes (optional)" htmlFor="ban-ip-duration">
              <input id="ban-ip-duration" className="input" type="number" min={1} max={525600} value={ipDuration} onChange={(e) => setIpDuration(e.target.value)} placeholder="Permanent" />
            </Field>
          </div>
          <div className="row">
            <Button type="submit" variant="danger-outline" loading={ipBusy} disabled={!ip.trim()} icon={<Ban size={15} />}>
              Ban IP
            </Button>
          </div>
        </form>

        {bannedIps.length === 0 ? (
          <p className="muted small">No IP addresses are banned.</p>
        ) : (
          <ul className="list-rows">
            {bannedIps.map((b) => (
              <li key={b.ip} className="list-row list-row-stack">
                <div>
                  <span className="mono">{b.ip}</span>
                  {b.expires && b.expires !== 'forever' && <Badge tone="amber">until {formatDateTime(b.expires)}</Badge>}
                  {b.reason && <div className="muted small">Reason: {b.reason}</div>}
                </div>
                <Button size="sm" variant="outline" disabled={rowBusy !== null} loading={rowBusy === `unban-ip:${b.ip}`} onClick={() => void unbanIpConfirm(b.ip)}>
                  Unban IP
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Mutes
// ---------------------------------------------------------------------------

function MutesCard({ mutes, rowBusy, onUnmute }: { mutes: PlayerMute[]; rowBusy: string | null; onUnmute: (m: PlayerMute) => void }) {
  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <VolumeX size={17} /> Muted players <Badge tone="slate">{mutes.filter((m) => m.active).length} active</Badge>
        </h2>
        <p className="card-subtitle">
          Mutes are saved by RealmPanel per server. When a muted player types in chat, the server log is watched and the player is reminded they are muted (the vanilla server has no
          built-in mute command). Unmute or wait for the duration to end.
        </p>
      </div>
      <div className="card-body">
        {mutes.length === 0 ? (
          <p className="muted small">No players are muted. Use the Mute button on an online player or “Ban &amp; mute” tools above.</p>
        ) : (
          <ul className="list-rows">
            {mutes.map((m) => (
              <li key={m.id} className={`list-row list-row-stack ${m.active ? '' : 'muted-row'}`}>
                <div>
                  <span className="mono">{m.player}</span> {m.active ? <Badge tone="amber">Active</Badge> : <Badge tone="slate">Expired</Badge>}
                  {m.reason && <div className="muted small">Reason: {m.reason}</div>}
                  <div className="muted small">
                    <Clock size={12} /> {m.created_by ? `by ${m.created_by}` : 'Muted'} {timeAgo(m.created_at)}
                    {m.until ? ` · until ${formatDateTime(m.until)}` : ' · permanent'}
                  </div>
                </div>
                {m.active && (
                  <Button size="sm" variant="outline" disabled={rowBusy !== null} loading={rowBusy === `unmute:${m.player}`} onClick={() => onUnmute(m)}>
                    Unmute
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Shared blacklist (per panel account, across all of the owner's servers)
// ---------------------------------------------------------------------------

function BlacklistCard({ entries, serverName, onChanged }: { entries: BlacklistEntry[]; serverName: string; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [kind, setKind] = useState<'player' | 'ip'>('player');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || busy) return;
    setBusy(true);
    try {
      await api.post<{ entry: BlacklistEntry }>('/api/blacklist', { kind, value: value.trim(), reason: reason.trim() || null });
      toast.success(`${value.trim()} added to your shared blacklist. Players on it are kicked from every server on your account (including ${serverName}).`);
      setValue('');
      setReason('');
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: BlacklistEntry) => {
    const ok = await confirm({ title: `Remove “${entry.value}” from the blacklist?`, message: 'They will be allowed to join your servers again.', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    setRowBusy(entry.id);
    try {
      await api.delete(`/api/blacklist/${encodeURIComponent(entry.id)}`);
      toast.success(`Removed ${entry.value} from the blacklist.`);
      onChanged();
    } catch (e2) {
      toast.error(errorMessage(e2));
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <ShieldAlert size={17} /> Shared blacklist <Badge tone="slate">{entries.length}</Badge>
        </h2>
        <p className="card-subtitle">Players and IP addresses on this list are kicked automatically from every server on your account when they try to join. It works across all of your servers.</p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void add(e)} className="stack" noValidate>
          <div className="form-grid">
            <Field label="Type" htmlFor="bl-kind">
              <select id="bl-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value === 'ip' ? 'ip' : 'player')}>
                <option value="player">Player name</option>
                <option value="ip">IP address</option>
              </select>
            </Field>
            <Field label={kind === 'ip' ? 'IP address' : 'Player name'} htmlFor="bl-value">
              <input
                id="bl-value"
                className="input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={kind === 'ip' ? '203.0.113.10' : 'e.g. Spammer99'}
                maxLength={64}
                spellCheck={false}
                autoCapitalize="none"
              />
            </Field>
            <Field label="Reason (optional)" htmlFor="bl-reason">
              <input id="bl-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Bot account" />
            </Field>
          </div>
          <div className="row">
            <Button type="submit" loading={busy} disabled={!value.trim()} icon={<ShieldAlert size={15} />}>
              Add to blacklist
            </Button>
          </div>
        </form>
        {entries.length === 0 ? (
          <p className="muted small">Your shared blacklist is empty.</p>
        ) : (
          <ul className="list-rows">
            {entries.map((e) => (
              <li key={e.id} className="list-row">
                <div>
                  <span className="mono">{e.value}</span> <Badge tone={e.kind === 'ip' ? 'blue' : 'amber'}>{e.kind === 'ip' ? 'IP' : 'Player'}</Badge>
                  {e.reason && <div className="muted small">Reason: {e.reason}</div>}
                  <div className="muted small">
                    Added {e.created_by ? `by ${e.created_by} ` : ''}
                    {timeAgo(e.created_at)}
                  </div>
                </div>
                <IconButton label={`Remove ${e.value} from blacklist`} className="icon-btn-danger" disabled={rowBusy === e.id} onClick={() => void remove(e)}>
                  <ShieldOff size={15} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// UUID lookup
// ---------------------------------------------------------------------------

function LookupCard() {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ name: string; uuid: string; source: 'mojang' | 'offline' } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lookup = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.get<{ name: string; uuid: string; source: 'mojang' | 'offline' }>('/api/players/lookup', { name: name.trim() });
      setResult(r);
    } catch (e2) {
      setError(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Search size={17} /> Player UUID lookup
        </h2>
        <p className="card-subtitle">Look up the Minecraft UUID for a player name. RealmPanel asks Mojang first; if Mojang cannot be reached it shows the offline-mode UUID instead.</p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void lookup(e)} className="row wrap" noValidate>
          <div className="grow">
            <Field label="Player name" htmlFor="lookup-name">
              <input
                id="lookup-name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Notch"
                maxLength={16}
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          </div>
          <div className="field" style={{ paddingTop: 22 }}>
            <Button type="submit" variant="outline" loading={busy} disabled={!name.trim()} icon={<Search size={15} />}>
              Look up
            </Button>
          </div>
        </form>
        {error && <Notice kind="error">{error}</Notice>}
        {result && (
          <div className="review-box stack" style={{ gap: 6 }}>
            <div className="row wrap">
              <span className="user-name">{result.name}</span>
              <Badge tone={result.source === 'mojang' ? 'green' : 'amber'}>{result.source === 'mojang' ? 'Mojang account' : 'Offline-mode UUID'}</Badge>
            </div>
            <code className="mono break-all">{result.uuid}</code>
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Import / export player lists
// ---------------------------------------------------------------------------

function ImportExportCard({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [lastResult, setLastResult] = useState<{ mode: string; counts: { whitelist: number; bannedPlayers: number; bannedIps: number; ops: number } } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setExporting(true);
    try {
      const data = await api.get<PlayerExportData>(`/api/servers/${server.id}/players/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${server.name.replace(/[^A-Za-z0-9._-]+/g, '-')}-players.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success('Player lists exported as a JSON file.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const doImport = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (mode === 'replace') {
      const ok = await confirm({
        title: 'Replace all player lists?',
        message: 'The whitelist, operators, banned players, banned IPs and mutes on this server are replaced with the contents of the file. This cannot be undone.',
        confirmLabel: 'Replace lists',
        danger: true,
      });
      if (!ok) {
        if (fileRef.current) fileRef.current.value = '';
        return;
      }
    }
    setImporting(true);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('That file is not valid JSON. Choose a file exported from RealmPanel or another server.');
      }
      const r = await api.post<{ ok: boolean; mode: string; counts: { whitelist: number; bannedPlayers: number; bannedIps: number; ops: number } }>(
        `/api/servers/${server.id}/players/import`,
        { mode, data: parsed },
      );
      setLastResult({ mode: r.mode, counts: r.counts });
      toast.success(`Imported player lists (${r.mode}).`);
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Upload size={17} /> Import &amp; export player lists
        </h2>
        <p className="card-subtitle">
          Save this server&apos;s whitelist, operators, bans, IP bans and mutes to a JSON file, or load them into this server from a previous export. “Merge” keeps existing entries and
          adds the missing ones; “Replace” overwrites every list.
        </p>
      </div>
      <div className="card-body stack">
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <Button variant="outline" loading={exporting} onClick={() => void doExport()} icon={<Download size={15} />}>
            Export player lists
          </Button>
          <Field label="Import mode" htmlFor="import-mode">
            <select id="import-mode" className="select" value={mode} onChange={(e) => setMode(e.target.value === 'replace' ? 'replace' : 'merge')}>
              <option value="merge">Merge — add missing entries, keep existing ones</option>
              <option value="replace">Replace — overwrite every list with the file</option>
            </select>
          </Field>
          <Button loading={importing} onClick={() => fileRef.current?.click()} icon={<Upload size={15} />}>
            Import JSON file
          </Button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="sr-only" onChange={(e) => void doImport(e.target.files)} aria-label="Choose a player lists JSON file" />
        </div>
        {lastResult && (
          <Notice kind="success">
            Imported ({lastResult.mode}): {lastResult.counts.whitelist} whitelist, {lastResult.counts.ops} operator{lastResult.counts.ops === 1 ? '' : 's'}, {lastResult.counts.bannedPlayers} banned
            player{lastResult.counts.bannedPlayers === 1 ? '' : 's'}, {lastResult.counts.bannedIps} banned IP{lastResult.counts.bannedIps === 1 ? '' : 's'}.
          </Notice>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Player action history
// ---------------------------------------------------------------------------

function HistoryCard({ serverId }: { serverId: string }) {
  const [player, setPlayer] = useState('');
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState<{ player: string; action: string }>({ player: '', action: '' });
  const res = useResource<{ history: PlayerHistoryEntry[] }>(
    () => api.get<{ history: PlayerHistoryEntry[] }>(`/api/servers/${serverId}/players/history`, { player: applied.player || undefined, action: applied.action || undefined, limit: 200 }),
    [serverId, applied.player, applied.action],
  );
  const history = res.data?.history ?? [];

  const applyFilter = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ player: player.trim(), action: action.trim() });
  };

  return (
    <section className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <History size={18} /> Player action history
            {history.length > 0 && <Badge tone="slate">{history.length}</Badge>}
          </h2>
          <p className="card-subtitle">Every whitelist, operator, ban, IP ban, kick, mute and blacklist action taken from the panel, with who did it and when.</p>
        </div>
        <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading && res.data !== undefined} onClick={() => void res.reload()}>
          Refresh
        </Button>
      </div>
      <div className="card-body stack">
        <form onSubmit={applyFilter} className="row wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Player" htmlFor="hist-player">
            <input id="hist-player" className="input" value={player} onChange={(e) => setPlayer(e.target.value)} placeholder="Any player" maxLength={16} />
          </Field>
          <Field label="Action contains" htmlFor="hist-action">
            <input id="hist-action" className="input" value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. ban, op, whitelist" maxLength={32} />
          </Field>
          <Button type="submit" variant="outline" icon={<Search size={15} />}>
            Filter
          </Button>
          {(applied.player || applied.action) && (
            <Button
              variant="ghost"
              onClick={() => {
                setPlayer('');
                setAction('');
                setApplied({ player: '', action: '' });
              }}
            >
              Clear
            </Button>
          )}
        </form>
        {res.error && !res.data && <Notice kind="error">{res.error}</Notice>}
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading history…" />
        ) : history.length === 0 && !res.error ? (
          <p className="muted small">No actions recorded{(applied.player || applied.action) && ' for this filter'}.</p>
        ) : (
          <div className="list-rows">
            {history.map((h) => (
              <div key={h.id} className="list-row">
                <div className="user-info grow">
                  <div className="user-title-line">
                    <Badge tone={/ban|blacklist|kick|mute/i.test(h.action) ? 'amber' : /whitelist|op/i.test(h.action) ? 'green' : 'slate'}>{h.action.replace(/^player\./, '').replace(/_/g, ' ')}</Badge>
                    <span className="user-name">{h.player}</span>
                    {h.ip && <span className="muted small mono">{h.ip}</span>}
                  </div>
                  {h.detail && <div className="user-meta small">{h.detail}</div>}
                </div>
                <span className="muted small nowrap" title={formatDateTime(h.created_at)}>
                  {timeAgo(h.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
