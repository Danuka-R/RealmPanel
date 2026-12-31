import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  Ban,
  CircleAlert,
  Globe,
  Lock,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  api,
  errorMessage,
  type BlockedIp,
  type Fail2banSettings,
  type FirewallApplyResult,
  type FirewallPreview,
  type HttpsApplyResult,
  type HttpsStatus,
  type SecurityEvent,
} from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, Field, IconButton, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';
import { formatDateTime, timeAgo } from '../../format';

export function SecurityTab() {
  return (
    <div className="stack">
      <Fail2banCard />
      <BlockedIpsCard />
      <EventsCard />
      <HttpsCard />
      <FirewallCard />
      <WebhookCard />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Fail2ban-style automatic blocking
// ---------------------------------------------------------------------------

function Fail2banCard() {
  const toast = useToast();
  const res = useResource<Fail2banSettings>(() => api.get<Fail2banSettings>('/api/security/fail2ban'), []);
  const [enabled, setEnabled] = useState(false);
  const [maxRetries, setMaxRetries] = useState('5');
  const [bantimeMin, setBantimeMin] = useState('15');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (res.data) {
      setEnabled(res.data.enabled);
      setMaxRetries(String(res.data.maxRetries));
      setBantimeMin(String(res.data.bantimeMin));
    }
  }, [res.data]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.put<Fail2banSettings>('/api/security/fail2ban', {
        enabled,
        maxRetries: Number(maxRetries) || 3,
        bantimeMin: Number(bantimeMin) || 15,
      });
      res.setData({ ...r, windowMinutes: res.data?.windowMinutes });
      toast.success(enabled ? 'Automatic IP blocking is on.' : 'Automatic IP blocking is off.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <ShieldAlert size={18} /> Automatic IP blocking (fail2ban-style)
          {res.data && (res.data.enabled ? <Badge tone="green">On</Badge> : <Badge tone="slate">Off</Badge>)}
        </h2>
        <p className="card-subtitle">
          When someone fails to sign in too many times from one IP address, block that IP at the panel sign-in page for a while. The block is enforced inside
          RealmPanel itself, so it works without installing anything on the VPS.
        </p>
      </div>
      <div className="card-body">
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading automatic blocking settings…" />
        ) : (
          <form onSubmit={(e) => void save(e)} className="stack">
            <div className="row wrap">
              <Toggle checked={enabled} onChange={setEnabled} label="Enable automatic IP blocking" />
              <span>Block an IP automatically after repeated failed sign-ins</span>
            </div>
            <div className="form-grid">
              <Field label="Failed sign-ins before blocking" htmlFor="f2b-max" hint="At least 3. Counted inside the sign-in window.">
                <input id="f2b-max" className="input" type="number" min={3} max={50} value={maxRetries} onChange={(e) => setMaxRetries(e.target.value)} disabled={!enabled} />
              </Field>
              <Field label="Block duration (minutes)" htmlFor="f2b-ban" hint="Between 1 and 1440 minutes (24 hours).">
                <input id="f2b-ban" className="input" type="number" min={1} max={1440} value={bantimeMin} onChange={(e) => setBantimeMin(e.target.value)} disabled={!enabled} />
              </Field>
            </div>
            {res.data?.windowMinutes && <p className="muted small">Failed attempts are counted per IP inside the panel&apos;s sign-in window of {res.data.windowMinutes} minute(s).</p>}
            <div className="row">
              <Button type="submit" loading={saving} icon={<Save size={16} />}>
                Save automatic blocking
              </Button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Manually blocked IPs
// ---------------------------------------------------------------------------

function BlockedIpsCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<{ ips: BlockedIp[] }>(() => api.get<{ ips: BlockedIp[] }>('/api/security/blocked-ips'), []);
  const [ip, setIp] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState('');
  const [busyIp, setBusyIp] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const rows = res.data?.ips ?? [];

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!ip.trim() || adding) return;
    setAdding(true);
    try {
      const body: { ip: string; reason?: string | null; durationMinutes?: number | null } = { ip: ip.trim(), reason: reason.trim() || null };
      if (duration.trim()) body.durationMinutes = Number(duration);
      const r = await api.post<{ entry: BlockedIp }>('/api/security/blocked-ips', body);
      res.setData((cur) => ({ ips: [r.entry, ...(cur?.ips ?? [])] }));
      toast.success(`${r.entry.ip} is now blocked from signing in.`);
      setIp('');
      setReason('');
      setDuration('');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const unblock = async (entry: BlockedIp) => {
    const ok = await confirm({ title: `Unblock ${entry.ip}?`, message: 'This IP address will be allowed to sign in again.', confirmLabel: 'Unblock' });
    if (!ok) return;
    setBusyIp(entry.ip);
    try {
      await api.delete(`/api/security/blocked-ips/${encodeURIComponent(entry.ip)}`);
      res.setData((cur) => ({ ips: (cur?.ips ?? []).filter((x) => x.ip !== entry.ip) }));
      toast.success(`Unblocked ${entry.ip}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyIp(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <Ban size={18} /> Blocked IP addresses
            {rows.length > 0 && <Badge tone="slate">{rows.length}</Badge>}
          </h2>
          <p className="card-subtitle">Blocked addresses cannot sign in to the panel, even with the right password. Leave the duration empty for a permanent block.</p>
        </div>
        <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading && res.data !== null} onClick={() => void res.reload()}>
          Refresh
        </Button>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void add(e)} className="stack">
          <div className="form-grid">
            <Field label="IP address" htmlFor="block-ip">
              <input id="block-ip" className="input" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.10" spellCheck={false} maxLength={64} />
            </Field>
            <Field label="Reason (optional)" htmlFor="block-reason">
              <input id="block-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Repeated attacks" maxLength={300} />
            </Field>
            <Field label="Duration in minutes (optional)" htmlFor="block-duration">
              <input id="block-duration" className="input" type="number" min={0} max={525600} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="Permanent" />
            </Field>
          </div>
          <div className="row">
            <Button type="submit" loading={adding} disabled={!ip.trim()} icon={<Ban size={15} />}>
              Block IP address
            </Button>
          </div>
        </form>

        {res.error && !res.data && (
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>{res.error}</Notice>
        )}
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading blocked IPs…" />
        ) : rows.length === 0 && !res.error ? (
          <p className="muted small">No IP addresses are blocked.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>IP address</th>
                  <th>Reason</th>
                  <th>Source</th>
                  <th>Blocked</th>
                  <th>Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => (
                  <tr key={entry.ip}>
                    <td className="mono">{entry.ip}</td>
                    <td>{entry.reason || <span className="muted">—</span>}</td>
                    <td>
                      <Badge tone={entry.source === 'fail2ban' ? 'amber' : 'slate'}>{entry.source === 'fail2ban' ? 'Automatic' : 'Manual'}</Badge>
                    </td>
                    <td className="small">{timeAgo(entry.created_at)}</td>
                    <td className="small">{entry.expires_at ? formatDateTime(entry.expires_at) : 'Never'}</td>
                    <td>
                      <IconButton label={`Unblock ${entry.ip}`} className="icon-btn-danger" disabled={busyIp === entry.ip} onClick={() => void unblock(entry)}>
                        <Trash2 size={15} />
                      </IconButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Security events
// ---------------------------------------------------------------------------

function EventsCard() {
  const res = useResource<{ events: SecurityEvent[] }>(() => api.get<{ events: SecurityEvent[] }>('/api/security/events', { limit: 100 }), []);
  const events = res.data?.events ?? [];

  return (
    <section className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <Activity size={18} /> Security events
            {events.length > 0 && <Badge tone="slate">{events.length}</Badge>}
          </h2>
          <p className="card-subtitle">Recent blocked sign-ins, automatic IP blocks, lockdowns and anti-bot kicks across the panel.</p>
        </div>
        <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading && res.data !== null} onClick={() => void res.reload()}>
          Refresh
        </Button>
      </div>
      <div className="card-body stack">
        {res.error && !res.data && <Notice kind="error">{res.error}</Notice>}
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading security events…" />
        ) : events.length === 0 && !res.error ? (
          <p className="muted small">No security events have been recorded yet.</p>
        ) : (
          <div className="list-rows">
            {events.map((ev) => (
              <div key={ev.id} className="list-row">
                <div className="user-info grow">
                  <div className="user-title-line">
                    <Badge tone={/autoblock|block|lockdown|kick|failed/i.test(ev.kind) ? 'amber' : 'slate'}>{ev.kind.replace(/_/g, ' ')}</Badge>
                    {ev.username && <span className="small muted">by {ev.username}</span>}
                    {ev.ip && <span className="small mono muted">{ev.ip}</span>}
                  </div>
                  <div className="user-meta small">{ev.detail || '—'}</div>
                </div>
                <span className="muted small nowrap" title={formatDateTime(ev.created_at)}>
                  {timeAgo(ev.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// HTTPS reverse proxy
// ---------------------------------------------------------------------------

function HttpsCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<HttpsStatus>(() => api.get<HttpsStatus>('/api/security/https'), []);
  const [domain, setDomain] = useState('');
  const [email, setEmail] = useState('');
  const [proxyKind, setProxyKind] = useState<'caddy' | 'nginx'>('caddy');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [result, setResult] = useState<HttpsApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (res.data) {
      setDomain(res.data.domain ?? '');
      setEmail(res.data.email ?? '');
      setProxyKind(res.data.proxyKind);
    }
  }, [res.data]);

  const apply = async (e: FormEvent) => {
    e.preventDefault();
    if (!domain.trim() || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.post<HttpsApplyResult>('/api/security/https/apply', {
        domain: domain.trim(),
        email: email.trim() || null,
        proxyKind,
      });
      setResult(r);
      toast.success(res.data?.canApply ? 'HTTPS is configured. The panel now answers on https://' + r.domain : 'HTTPS settings and config preview saved.');
      void res.reload({ quiet: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: 'Remove the HTTPS proxy?',
      message: 'The reverse proxy configuration for this domain will be removed. The panel stays reachable on its plain port.',
      confirmLabel: 'Remove HTTPS',
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    setError(null);
    try {
      await api.post('/api/security/https/remove');
      setResult(null);
      toast.success('HTTPS configuration removed.');
      void res.reload({ quiet: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  const st = res.data;

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Lock size={18} /> HTTPS (secure web address)
          {st && (st.enabled ? <Badge tone="green">Enabled</Badge> : <Badge tone="slate">Not enabled</Badge>)}
          {st && !st.canApply && <Badge tone="amber">Preview only here</Badge>}
        </h2>
        <p className="card-subtitle">
          Put RealmPanel behind a Caddy or nginx reverse proxy with a free Let&apos;s Encrypt certificate, so you can open it at <code>https://your-domain</code>.
        </p>
      </div>
      <div className="card-body stack">
        {res.loading && !st ? (
          <LoadingBlock label="Loading HTTPS settings…" />
        ) : res.error && !st ? (
          <Notice kind="error">{res.error}</Notice>
        ) : st ? (
          <>
            <Notice kind="info">{st.instructions}</Notice>
            {!st.canApply && (
              <Notice kind="warning">
                System changes are turned off in this environment, so applying HTTPS only saves the settings and shows the generated config file. On an installed
                Linux VPS (systemd + helper script) it configures the proxy for you.
              </Notice>
            )}
            {error && <Notice kind="error">{error}</Notice>}
            <form onSubmit={(e) => void apply(e)} className="stack">
              <div className="form-grid">
                <Field label="Domain name" htmlFor="https-domain" hint="For example panel.example.com — the DNS record must already point at this VPS.">
                  <input id="https-domain" className="input" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="panel.example.com" spellCheck={false} maxLength={253} />
                </Field>
                <Field label="Email for Let's Encrypt (optional)" htmlFor="https-email" hint="Used for certificate expiry notices.">
                  <input id="https-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" maxLength={200} />
                </Field>
                <Field label="Proxy software" htmlFor="https-kind">
                  <select id="https-kind" className="select" value={proxyKind} onChange={(e) => setProxyKind(e.target.value === 'nginx' ? 'nginx' : 'caddy')}>
                    <option value="caddy">Caddy (recommended, automatic certificates)</option>
                    <option value="nginx">nginx + certbot</option>
                  </select>
                </Field>
              </div>
              <p className="muted small">
                The panel keeps listening on port <strong>{st.panelPort}</strong>; the proxy forwards <code>https://{domain || 'your-domain'}</code> to it and opens ports 80 and 443.
              </p>
              <div className="row wrap">
                <Button type="submit" loading={busy} disabled={!domain.trim()} icon={<Globe size={16} />}>
                  {st.canApply ? 'Apply HTTPS' : 'Save settings & generate config'}
                </Button>
                {st.enabled && (
                  <Button variant="danger-outline" loading={removing} onClick={() => void remove()} icon={<Trash2 size={15} />}>
                    Remove HTTPS
                  </Button>
                )}
              </div>
            </form>
            {result && (
              <div className="stack">
                <Notice kind="success">{result.output || `Saved ${result.proxyKind} configuration for ${result.domain}.`}</Notice>
                <div className="stack">
                  <div className="subheading">Generated {result.proxyKind === 'nginx' ? 'nginx' : 'Caddy'} configuration</div>
                  <pre className="code-editor" style={{ whiteSpace: 'pre-wrap', padding: 12, margin: 0, overflow: 'auto' }}>{result.preview}</pre>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Firewall
// ---------------------------------------------------------------------------

function FirewallCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<FirewallPreview>(() => api.get<FirewallPreview>('/api/security/firewall'), []);
  const [backend, setBackend] = useState<'ufw' | 'iptables' | 'nftables'>('ufw');
  const [sshPort, setSshPort] = useState('22');
  const [panelPort, setPanelPort] = useState('');
  const [https, setHttps] = useState(false);
  const [preview, setPreview] = useState<FirewallPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<FirewallApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (res.data) {
      setBackend(res.data.spec.backend);
      setSshPort(String(res.data.spec.sshPort));
      setPanelPort(String(res.data.spec.panelPort));
      setHttps(res.data.spec.https);
    }
  }, [res.data]);

  const current = preview ?? res.data;
  const bodyOf = () => ({
    backend,
    sshPort: Number(sshPort) || 22,
    panelPort: Number(panelPort) || undefined,
    https,
  });

  const makePreview = async (overrides: Partial<{ https: boolean }> = {}) => {
    setPreviewing(true);
    setError(null);
    try {
      const r = await api.post<FirewallPreview>('/api/security/firewall/preview', { ...bodyOf(), ...overrides });
      setPreview(r);
      setApplyResult(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };

  const apply = async () => {
    const ok = await confirm({
      title: 'Apply firewall rules on this VPS?',
      message: (
        <>
          RealmPanel will ask the system helper to configure <strong>{backend}</strong>: allow SSH on port {sshPort}, the panel port, the HTTPS ports and your
          Minecraft servers, and block everything else. Make sure the SSH port is correct before continuing or you may lock yourself out.
        </>
      ),
      confirmLabel: 'Apply firewall',
      danger: true,
    });
    if (!ok) return;
    setApplying(true);
    setError(null);
    try {
      const r = await api.post<FirewallApplyResult>('/api/security/firewall/apply', bodyOf());
      setApplyResult(r);
      setPreview(null);
      toast.success(r.applied ? 'Firewall rules applied on the VPS.' : 'Firewall rules generated and saved (not applied in this environment).');
      void res.reload({ quiet: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setApplying(false);
    }
  };

  if (res.loading && !res.data) {
    return (
      <section className="card">
        <LoadingBlock label="Loading firewall settings…" />
      </section>
    );
  }
  if (res.error && !res.data) {
    return (
      <section className="card">
        <div className="card-body">
          <Notice kind="error">{res.error}</Notice>
        </div>
      </section>
    );
  }
  if (!current) return null;

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <ShieldCheck size={18} /> VPS firewall
          {res.data?.enabled ? <Badge tone="green">Managed</Badge> : <Badge tone="slate">Not applied yet</Badge>}
          {!current.canApply && <Badge tone="amber">Preview only here</Badge>}
        </h2>
        <p className="card-subtitle">
          Build firewall rules for ufw, iptables or nftables that allow only SSH, the panel, HTTPS and your Minecraft server ports. Preview the exact rules before
          applying anything.
        </p>
      </div>
      <div className="card-body stack">
        {error && <Notice kind="error">{error}</Notice>}
        <div className="form-grid">
          <Field label="Firewall backend" htmlFor="fw-backend">
            <select id="fw-backend" className="select" value={backend} onChange={(e) => { setBackend(e.target.value as 'ufw' | 'iptables' | 'nftables'); setPreview(null); }}>
              <option value="ufw">ufw (Ubuntu/Debian, easiest)</option>
              <option value="iptables">iptables</option>
              <option value="nftables">nftables</option>
            </select>
          </Field>
          <Field label="SSH port" htmlFor="fw-ssh" hint="Keep this correct or you may lock yourself out of the VPS.">
            <input id="fw-ssh" className="input" type="number" min={1} max={65535} value={sshPort} onChange={(e) => { setSshPort(e.target.value); setPreview(null); }} />
          </Field>
          <Field label="Panel port" htmlFor="fw-panel" hint="Defaults to the panel's own port setting.">
            <input id="fw-panel" className="input" type="number" min={1} max={65535} value={panelPort} onChange={(e) => { setPanelPort(e.target.value); setPreview(null); }} />
          </Field>
        </div>
        <div className="row wrap">
          <Toggle
            checked={https}
            onChange={(v) => {
              setHttps(v);
              setPreview(null);
              void makePreview({ https: v });
            }}
            label="Allow HTTPS ports 80 and 443"
          />
          <span>Also allow HTTP/HTTPS (ports 80 and 443) for the reverse proxy</span>
        </div>

        <div className="row wrap">
          <Button variant="outline" loading={previewing} onClick={() => void makePreview()} icon={<RefreshCw size={15} />}>
            Preview rules
          </Button>
          <Button variant="danger-outline" loading={applying} onClick={() => void apply()} icon={<ShieldCheck size={15} />}>
            {current.canApply ? 'Apply firewall' : 'Generate & save firewall rules'}
          </Button>
        </div>

        {applyResult && (
          <Notice kind="success">
            {applyResult.output || (applyResult.applied ? 'Firewall applied.' : 'Rules saved.')} {applyResult.applied ? 'Applied on the VPS.' : 'Nothing was changed on this machine.'}
          </Notice>
        )}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Action</th>
                <th>Port</th>
                <th>Protocol</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {(preview ?? res.data)?.rules.map((r, i) => (
                <tr key={`${r.protocol}-${r.port}-${i}`}>
                  <td>
                    <Badge tone="green">{r.action}</Badge>
                  </td>
                  <td className="mono">{r.port}</td>
                  <td>{r.protocol}</td>
                  <td>{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {preview && (
          <div className="stack">
            <div className="subheading">Commands that would run ({preview.spec.backend})</div>
            <pre className="code-editor" style={{ whiteSpace: 'pre-wrap', padding: 12, margin: 0, overflow: 'auto' }}>
              {preview.ufw
                ? preview.ufw.map((cmd) => cmd.join(' ')).join('\n')
                : preview.iptables
                  ? preview.iptables.map((cmd) => cmd.join(' ')).join('\n')
                  : preview.nftables ?? ''}
            </pre>
          </div>
        )}
        {!current.canApply && (
          <p className="muted small">
            <CircleAlert size={13} /> System changes are disabled here. On an installed VPS the helper script applies these rules for you.
          </p>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Panel Discord webhook
// ---------------------------------------------------------------------------

function WebhookCard() {
  const toast = useToast();
  const res = useResource<{ configured: boolean }>(() => api.get<{ configured: boolean }>('/api/security/webhook'), []);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.put<{ ok: boolean; configured: boolean }>('/api/security/webhook', { url: url.trim() || null });
      res.setData({ configured: r.configured });
      toast.success(r.configured ? 'Panel alert webhook saved.' : 'Panel alert webhook removed.');
      setUrl('');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post<{ ok: boolean; status: number }>('/api/security/webhook/test');
      if (r.ok) toast.success('Test alert sent to Discord.');
      else toast.error(`Discord answered with HTTP ${r.status}. Check that the webhook URL is still valid.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const configured = res.data?.configured ?? false;

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Webhook size={18} /> Panel Discord alerts
          {configured ? <Badge tone="green">Configured</Badge> : <Badge tone="slate">Not configured</Badge>}
        </h2>
        <p className="card-subtitle">
          Send panel security alerts (automatic IP blocks, failed sign-ins, lockdowns) to a Discord channel using a webhook. In Discord: Server Settings →
          Integrations → Webhooks → New Webhook → Copy Webhook URL. The URL is stored encrypted and never shown again.
        </p>
      </div>
      <div className="card-body stack">
        <form onSubmit={(e) => void save(e)} className="stack">
          <Field label={configured ? 'Replace webhook URL (leave empty to remove)' : 'Discord webhook URL'} htmlFor="panel-webhook">
            <input
              id="panel-webhook"
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://discord.com/api/webhooks/…"
              spellCheck={false}
              maxLength={500}
            />
          </Field>
          <div className="row wrap">
            <Button type="submit" loading={saving} icon={<Save size={15} />}>
              {url.trim() ? 'Save webhook' : configured ? 'Remove webhook' : 'Save webhook'}
            </Button>
            {configured && (
              <Button variant="outline" loading={testing} onClick={() => void test()} icon={<Send size={15} />}>
                Send test alert
              </Button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
