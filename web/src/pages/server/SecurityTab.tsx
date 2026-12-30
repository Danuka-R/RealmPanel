import { useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Lock, RefreshCw, Save, ShieldAlert, ShieldCheck, UserCheck } from 'lucide-react';
import { api, errorMessage, type ProxyMode, type Server, type ServerSecuritySettings } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, CopyButton, Field, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';

const PROXY_MODES: Array<{ value: ProxyMode; label: string; hint: string }> = [
  { value: 'none', label: 'Direct connections (no proxy)', hint: 'Players connect straight to this server port.' },
  { value: 'velocity', label: 'Velocity / modern forwarding', hint: 'Runs behind a Velocity proxy. Writes config/paper-global.yml with the forwarding secret.' },
  { value: 'tcpShield', label: 'TCPShield (modern forwarding)', hint: 'Runs behind TCPShield. Writes config/paper-global.yml with the forwarding secret.' },
  { value: 'bungeeguard', label: 'BungeeGuard', hint: 'Runs behind BungeeCord/Waterfall with the BungeeGuard plugin checking tokens.' },
];

export function ServerSecurityTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<ServerSecuritySettings>(() => api.get<ServerSecuritySettings>(`/api/servers/${server.id}/security`), [server.id]);
  const [form, setForm] = useState<{
    antiBotEnabled: boolean;
    antiBotMaxJoinsPerMinute: string;
    antiBotMinPlaytimeSec: string;
    antiBotWhitelistOnly: boolean;
    proxyMode: ProxyMode;
    maxConnectionsPerIp: string;
    connectionThrottleMs: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [lockdownBusy, setLockdownBusy] = useState(false);
  const [whitelistBusy, setWhitelistBusy] = useState(false);
  const [secretBusy, setSecretBusy] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const s = res.data;

  useEffect(() => {
    if (s && !form) {
      setForm({
        antiBotEnabled: s.antiBotEnabled,
        antiBotMaxJoinsPerMinute: String(s.antiBotMaxJoinsPerMinute),
        antiBotMinPlaytimeSec: String(s.antiBotMinPlaytimeSec),
        antiBotWhitelistOnly: s.antiBotWhitelistOnly,
        proxyMode: s.proxyMode,
        maxConnectionsPerIp: String(s.maxConnectionsPerIp),
        connectionThrottleMs: String(s.connectionThrottleMs),
      });
    }
  }, [s, form]);

  if (res.loading && !s) {
    return (
      <div className="card">
        <LoadingBlock label="Loading security settings…" />
      </div>
    );
  }
  if (!s || !form) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error || 'Could not load security settings.'}
          </Notice>
        </div>
      </div>
    );
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const r = await api.put<ServerSecuritySettings & { proxySecret?: string; proxySecretGenerated?: boolean }>(`/api/servers/${server.id}/security`, {
        antiBotEnabled: form.antiBotEnabled,
        antiBotMaxJoinsPerMinute: Number(form.antiBotMaxJoinsPerMinute) || 8,
        antiBotMinPlaytimeSec: Number(form.antiBotMinPlaytimeSec) || 0,
        antiBotWhitelistOnly: form.antiBotWhitelistOnly,
        proxyMode: form.proxyMode,
        maxConnectionsPerIp: Number(form.maxConnectionsPerIp) || 0,
        connectionThrottleMs: Number(form.connectionThrottleMs) || 0,
      });
      res.setData({ ...s, ...r });
      onServerChange({
        ...server,
        antiBotEnabled: r.antiBotEnabled,
        antiBotMaxJoinsPerMinute: r.antiBotMaxJoinsPerMinute,
        antiBotMinPlaytimeSec: r.antiBotMinPlaytimeSec,
        antiBotWhitelistOnly: r.antiBotWhitelistOnly,
        proxyMode: r.proxyMode,
        proxySecretConfigured: r.proxySecretConfigured,
        maxConnectionsPerIp: r.maxConnectionsPerIp,
        connectionThrottleMs: r.connectionThrottleMs,
      });
      if (r.proxySecret) {
        setRevealedSecret(r.proxySecret);
        toast.success('Saved. A new proxy forwarding secret was generated — copy it now, it is shown only once.');
      } else {
        toast.success('Server security settings saved.');
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleLockdown = async () => {
    const next = !s.lockdownMode;
    if (next) {
      const ok = await confirm({
        title: 'Turn on lockdown mode?',
        message: 'Every new player who tries to join will be kicked until you turn lockdown off. Players already online stay connected. Use it during a bot attack or griefing incident.',
        confirmLabel: 'Turn on lockdown',
        danger: true,
      });
      if (!ok) return;
    }
    setLockdownBusy(true);
    try {
      const r = await api.post<{ ok: boolean; lockdownMode: boolean }>(`/api/servers/${server.id}/lockdown`, { enabled: next });
      res.setData({ ...s, lockdownMode: r.lockdownMode });
      onServerChange({ ...server, lockdownMode: r.lockdownMode });
      toast.success(r.lockdownMode ? 'Lockdown mode is ON — new joins are blocked.' : 'Lockdown mode is off.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLockdownBusy(false);
    }
  };

  const toggleWhitelistEnforce = async () => {
    const next = !s.whitelistEnforced;
    setWhitelistBusy(true);
    try {
      const r = await api.post<{ ok: boolean; whitelistEnforced: boolean }>(`/api/servers/${server.id}/whitelist-enforce`, { enabled: next });
      res.setData({ ...s, whitelistEnforced: r.whitelistEnforced });
      onServerChange({ ...server, whitelistEnforced: r.whitelistEnforced });
      toast.success(r.whitelistEnforced ? 'Whitelist is now enforced in server.properties.' : 'Whitelist is no longer enforced.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setWhitelistBusy(false);
    }
  };

  const regenerateSecret = async () => {
    const ok = await confirm({
      title: 'Generate a new proxy forwarding secret?',
      message: 'The old secret stops working immediately. You must update the proxy (Velocity, TCPShield) with the new secret before players can join again.',
      confirmLabel: 'Generate new secret',
      danger: true,
    });
    if (!ok) return;
    setSecretBusy(true);
    try {
      const r = await api.post<{ secret: string; proxyMode: ProxyMode; proxySecretConfigured: boolean }>(`/api/servers/${server.id}/security/proxy-secret`);
      res.setData({ ...s, proxySecretConfigured: true, proxyMode: r.proxyMode });
      setRevealedSecret(r.secret);
      toast.success('New proxy secret generated — copy it now, it is shown only once.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSecretBusy(false);
    }
  };

  const mode = PROXY_MODES.find((m) => m.value === form.proxyMode) ?? PROXY_MODES[0]!;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <ShieldCheck size={18} /> Server protection
              {s.lockdownMode && <Badge tone="red">Lockdown on</Badge>}
              {s.whitelistEnforced && <Badge tone="green">Whitelist enforced</Badge>}
            </h2>
            <p className="card-subtitle">
              Quick switches to protect the server when it is under attack: lockdown kicks every new join, and whitelist enforcement uses Minecraft&apos;s own whitelist
              (manage who is on it in the Players tab).
            </p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading} onClick={() => void res.reload()}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          <div className="row wrap" style={{ gap: 12 }}>
            <Button
              variant={s.lockdownMode ? 'danger-outline' : 'outline'}
              loading={lockdownBusy}
              onClick={() => void toggleLockdown()}
              icon={<Lock size={15} />}
            >
              {s.lockdownMode ? 'Turn off lockdown mode' : 'Turn on lockdown mode'}
            </Button>
            <Button variant="outline" loading={whitelistBusy} onClick={() => void toggleWhitelistEnforce()} icon={<UserCheck size={15} />}>
              {s.whitelistEnforced ? 'Stop enforcing whitelist' : 'Enforce whitelist'}
            </Button>
            <span className="muted small">
              {s.lockdownMode ? 'New players are being kicked right now.' : 'New players can join normally.'}
            </span>
          </div>
        </div>
      </div>

      <form onSubmit={(e) => void save(e)} className="stack">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ShieldAlert size={18} /> Anti-bot &amp; join protection
              {s.antiBotEnabled ? <Badge tone="green">On</Badge> : <Badge tone="slate">Off</Badge>}
            </h2>
            <p className="card-subtitle">
              RealmPanel watches join messages in the console. When bots flood the server, it blocks them automatically before they can fill it up.
            </p>
          </div>
          <div className="card-body stack">
            <div className="row wrap">
              <Toggle checked={form.antiBotEnabled} onChange={(v) => setForm({ ...form, antiBotEnabled: v })} label="Enable anti-bot protection" />
              <span>Turn on join-rate limits and optional whitelist-only kicks</span>
            </div>
            <div className="form-grid">
              <Field label="Max joins per minute" htmlFor="ab-joins" hint="If more players than this try to join in 60 seconds, the extra joins are kicked.">
                <input
                  id="ab-joins"
                  className="input"
                  type="number"
                  min={1}
                  max={1000}
                  value={form.antiBotMaxJoinsPerMinute}
                  onChange={(e) => setForm({ ...form, antiBotMaxJoinsPerMinute: e.target.value })}
                  disabled={!form.antiBotEnabled}
                />
              </Field>
              <Field label="Minimum playtime before kick check (seconds)" htmlFor="ab-playtime" hint="Players who stay at least this long are treated as real players. 0 disables this check.">
                <input
                  id="ab-playtime"
                  className="input"
                  type="number"
                  min={0}
                  max={3600}
                  value={form.antiBotMinPlaytimeSec}
                  onChange={(e) => setForm({ ...form, antiBotMinPlaytimeSec: e.target.value })}
                  disabled={!form.antiBotEnabled}
                />
              </Field>
            </div>
            <div className="row wrap">
              <Toggle
                checked={form.antiBotWhitelistOnly}
                onChange={(v) => setForm({ ...form, antiBotWhitelistOnly: v })}
                label="Whitelist-only mode"
              />
              <span>Kick anyone who is not on the whitelist while anti-bot protection is on (strongest protection during an attack)</span>
            </div>
            {form.antiBotWhitelistOnly && !s.whitelistEnforced && (
              <Notice kind="info">Whitelist-only mode checks the whitelist itself; you can also click “Enforce whitelist” above so Minecraft rejects them before they even finish joining.</Notice>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <UserCheck size={18} /> Connection limits
              {s.proxyMode !== 'none' && <Badge tone="teal">{s.proxyMode}</Badge>}
            </h2>
            <p className="card-subtitle">Limit how many connections one IP address can open and how quickly it can reconnect, to stop connection floods.</p>
          </div>
          <div className="card-body stack">
            <div className="form-grid">
              <Field label="Proxy mode" htmlFor="sec-proxy" hint={mode.hint}>
                <select id="sec-proxy" className="select" value={form.proxyMode} onChange={(e) => setForm({ ...form, proxyMode: e.target.value as ProxyMode })}>
                  {PROXY_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Max connections per IP" htmlFor="sec-maxconn" hint="0 = no limit. Applied through the server connection throttle settings.">
                <input
                  id="sec-maxconn"
                  className="input"
                  type="number"
                  min={0}
                  max={1000}
                  value={form.maxConnectionsPerIp}
                  onChange={(e) => setForm({ ...form, maxConnectionsPerIp: e.target.value })}
                />
              </Field>
              <Field label="Connection throttle (milliseconds)" htmlFor="sec-throttle" hint="Written to bukkit.yml as connection-throttle (4000 = 4 seconds). 0 disables it.">
                <input
                  id="sec-throttle"
                  className="input"
                  type="number"
                  min={0}
                  max={60000}
                  step={500}
                  value={form.connectionThrottleMs}
                  onChange={(e) => setForm({ ...form, connectionThrottleMs: e.target.value })}
                />
              </Field>
            </div>

            {form.proxyMode === 'velocity' || form.proxyMode === 'tcpShield' ? (
              <div className="review-box stack">
                <div className="row wrap">
                  <KeyRound size={15} />
                  <strong>Proxy forwarding secret</strong>
                  {s.proxySecretConfigured ? <Badge tone="green">Configured</Badge> : <Badge tone="amber">Not generated yet</Badge>}
                </div>
                <p className="muted small">
                  When you save with Velocity or TCPShield forwarding, RealmPanel generates a secret (if there is none) and writes it to{' '}
                  <code>config/paper-global.yml</code>. Copy the same secret into your proxy&apos;s forwarding configuration.
                </p>
                <div className="row wrap">
                  <Button type="button" variant="outline" size="sm" loading={secretBusy} onClick={() => void regenerateSecret()} icon={<KeyRound size={14} />}>
                    Generate new secret
                  </Button>
                </div>
                {revealedSecret && (
                  <Notice kind="warning">
                    <div className="stack">
                      <strong>Copy this secret now — it will not be shown again.</strong>
                      <div className="copy-field">
                        <code className="copy-field-value mono">{revealedSecret}</code>
                        <CopyButton value={revealedSecret} label="Copy secret" />
                      </div>
                      <div className="row">
                        <Button type="button" size="sm" variant="outline" icon={<Copy size={13} />} onClick={() => setRevealedSecret(null)}>
                          I have copied it
                        </Button>
                      </div>
                    </div>
                  </Notice>
                )}
              </div>
            ) : (
              <p className="muted small">Using direct connections. Switch to Velocity or TCPShield if you put a proxy in front of this server.</p>
            )}

            <div className="row wrap">
              <Button type="submit" loading={saving} icon={<Save size={16} />}>
                Save server security
              </Button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
