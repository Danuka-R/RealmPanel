import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, Cpu, Image as ImageIcon, RefreshCw, Save, Send, Trash2, Upload, Webhook } from 'lucide-react';
import { api, errorMessage, type JvmSettings, type MotdIconResponse, type ServerAlerts } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, Field, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';

export function AlertsTab({ serverId }: { serverId: string }) {
  return (
    <div className="stack">
      <DiscordAlertsCard serverId={serverId} />
      <JvmCard serverId={serverId} />
      <MotdIconCard serverId={serverId} />
    </div>
  );
}

function DiscordAlertsCard({ serverId }: { serverId: string }) {
  const toast = useToast();
  const res = useResource<ServerAlerts>(() => api.get<ServerAlerts>(`/api/servers/${serverId}/alerts`), [serverId]);
  const [webhook, setWebhook] = useState('');
  const [alertCrash, setAlertCrash] = useState(true);
  const [alertJoin, setAlertJoin] = useState(false);
  const [alertSecurity, setAlertSecurity] = useState(true);
  const [crashRestartEnabled, setCrashRestartEnabled] = useState(false);
  const [crashRestartMax, setCrashRestartMax] = useState('3');
  const [crashRestartWindowMin, setCrashRestartWindowMin] = useState('10');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    const a = res.data;
    if (!a || initialized) return;
    setAlertCrash(a.alertCrash);
    setAlertJoin(a.alertJoin);
    setAlertSecurity(a.alertSecurity);
    setCrashRestartEnabled(a.crashRestartEnabled);
    setCrashRestartMax(String(a.crashRestartMax));
    setCrashRestartWindowMin(String(a.crashRestartWindowMin));
    setInitialized(true);
  }, [res.data, initialized]);

  const persist = async (body: Record<string, unknown>, quiet = false): Promise<ServerAlerts | null> => {
    try {
      const r = await api.put<ServerAlerts>(`/api/servers/${serverId}/alerts`, body);
      res.setData(r);
      return r;
    } catch (err) {
      if (!quiet) toast.error(errorMessage(err));
      throw err;
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        alertCrash,
        alertJoin,
        alertSecurity,
        crashRestartEnabled,
        crashRestartMax: Number(crashRestartMax) || 3,
        crashRestartWindowMin: Number(crashRestartWindowMin) || 10,
      };
      if (webhook.trim()) body.discordWebhook = webhook.trim();
      await persist(body);
      setWebhook('');
      toast.success('Alert settings saved.');
    } catch {
      /* error toast already shown */
    } finally {
      setSaving(false);
    }
  };

  const removeWebhook = async () => {
    setSaving(true);
    try {
      const r = await persist({ discordWebhook: null });
      if (r) toast.success('Discord webhook removed.');
    } catch {
      /* shown */
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post<{ ok: boolean; status: number }>(`/api/servers/${serverId}/alerts/test`);
      if (r.ok) toast.success('Test message sent to Discord.');
      else toast.error(`Discord answered with HTTP ${r.status}. Check that the webhook URL is still valid.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const a = res.data;

  return (
    <section className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <Bell size={18} /> Discord alerts &amp; crash auto-restart
            {a?.configured ? <Badge tone="green">Discord connected</Badge> : <Badge tone="slate">No Discord webhook</Badge>}
            {a?.crashRestartEnabled && <Badge tone="teal">Auto-restart on</Badge>}
          </h2>
          <p className="card-subtitle">
            Send a message to a Discord channel when the server crashes, when a player joins, or when a security action happens (blacklist kick, anti-bot kick, lockdown). The
            webhook URL is stored encrypted and never shown again.
          </p>
        </div>
        <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading && a !== undefined} onClick={() => void res.reload()}>
          Refresh
        </Button>
      </div>
      <div className="card-body">
        {res.loading && !a ? (
          <LoadingBlock label="Loading alert settings…" />
        ) : res.error && !a ? (
          <Notice kind="error">{res.error}</Notice>
        ) : (
          <form onSubmit={(e) => void save(e)} className="stack">
            <Field
              label={a?.configured ? 'Replace Discord webhook URL (leave empty to keep the current one)' : 'Discord webhook URL'}
              htmlFor="srv-webhook"
              hint="In Discord: Server Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL. Then paste it here."
            >
              <input
                id="srv-webhook"
                className="input"
                value={webhook}
                onChange={(e) => setWebhook(e.target.value)}
                placeholder={a?.configured ? 'A webhook is saved — paste a new one to replace it' : 'https://discord.com/api/webhooks/…'}
                spellCheck={false}
                maxLength={500}
              />
            </Field>
            <div className="stack" style={{ gap: 8 }}>
              <div className="row wrap">
                <Toggle checked={alertCrash} onChange={setAlertCrash} label="Alert when the server crashes" />
                <span>Tell Discord when the server stops unexpectedly</span>
              </div>
              <div className="row wrap">
                <Toggle checked={alertJoin} onChange={setAlertJoin} label="Alert when a player joins" />
                <span>Useful for small private servers (can be noisy on busy servers)</span>
              </div>
              <div className="row wrap">
                <Toggle checked={alertSecurity} onChange={setAlertSecurity} label="Alert on security actions" />
                <span>Blacklist kicks, anti-bot kicks, lockdown and similar events</span>
              </div>
              <div className="row wrap">
                <Toggle checked={crashRestartEnabled} onChange={setCrashRestartEnabled} label="Restart automatically after a crash" />
                <span>Only for unexpected crashes — stopping the server from the panel never triggers a restart</span>
              </div>
            </div>
            {crashRestartEnabled && (
              <div className="form-grid">
                <Field label="Maximum restarts" htmlFor="cr-max" hint="Between 1 and 20 restarts inside the time window.">
                  <input id="cr-max" className="input" type="number" min={1} max={20} value={crashRestartMax} onChange={(e) => setCrashRestartMax(e.target.value)} />
                </Field>
                <Field label="Time window (minutes)" htmlFor="cr-window" hint="Restarts are counted inside this many minutes. After reaching the limit, RealmPanel stops trying until you start the server yourself.">
                  <input
                    id="cr-window"
                    className="input"
                    type="number"
                    min={1}
                    max={1440}
                    value={crashRestartWindowMin}
                    onChange={(e) => setCrashRestartWindowMin(e.target.value)}
                  />
                </Field>
              </div>
            )}
            <div className="row wrap">
              <Button type="submit" loading={saving} icon={<Save size={16} />}>
                Save alerts
              </Button>
              {a?.configured && (
                <>
                  <Button type="button" variant="outline" loading={testing} onClick={() => void test()} icon={<Send size={15} />}>
                    Send test message
                  </Button>
                  <Button type="button" variant="danger-outline" disabled={saving} onClick={() => void removeWebhook()} icon={<Trash2 size={15} />}>
                    Remove webhook
                  </Button>
                </>
              )}
            </div>
            <p className="muted small">
              <Webhook size={13} /> Panel-wide security alerts have their own webhook in Admin Panel → Security.
            </p>
          </form>
        )}
      </div>
    </section>
  );
}

function JvmCard({ serverId }: { serverId: string }) {
  const toast = useToast();
  const res = useResource<JvmSettings>(() => api.get<JvmSettings>(`/api/servers/${serverId}/jvm`), [serverId]);
  const [aikarFlags, setAikarFlags] = useState(false);
  const [customJvmArgs, setCustomJvmArgs] = useState('');
  const [initialized, setInitialized] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (res.data && !initialized) {
      setAikarFlags(res.data.aikarFlags);
      setCustomJvmArgs(res.data.customJvmArgs ?? '');
      setInitialized(true);
    }
  }, [res.data, initialized]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const r = await api.put<JvmSettings>(`/api/servers/${serverId}/jvm`, {
        aikarFlags,
        customJvmArgs: customJvmArgs.trim() || null,
      });
      res.setData(r);
      setCustomJvmArgs(r.customJvmArgs ?? '');
      toast.success('JVM settings saved. They apply the next time the server starts.');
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
          <Cpu size={18} /> Java memory &amp; startup flags (JVM)
          {res.data?.aikarFlags && <Badge tone="green">Aikar flags on</Badge>}
        </h2>
        <p className="card-subtitle">
          Aikar&apos;s flags are well-tested Java settings that reduce lag from garbage collection on Paper-family servers. Custom arguments are added to the Java command line
          and every argument must start with a minus sign, for example <code>-XX:+UseG1GC</code>.
        </p>
      </div>
      <div className="card-body">
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading JVM settings…" />
        ) : (
          <form onSubmit={(e) => void save(e)} className="stack">
            <div className="row wrap">
              <Toggle checked={aikarFlags} onChange={setAikarFlags} label="Use Aikar's flags" />
              <span>Recommended flags based on the server&apos;s memory limit</span>
            </div>
            <Field label="Custom JVM arguments (optional)" htmlFor="jvm-custom" hint="Space-separated, each starting with “-”. Example: -XX:+UseG1GC -XX:MaxGCPauseMillis=200">
              <input
                id="jvm-custom"
                className="input mono"
                value={customJvmArgs}
                onChange={(e) => setCustomJvmArgs(e.target.value)}
                placeholder="-XX:+UseG1GC -XX:MaxGCPauseMillis=200"
                maxLength={500}
                spellCheck={false}
              />
            </Field>
            <div className="row wrap">
              <Button type="submit" loading={saving} icon={<Save size={16} />}>
                Save JVM settings
              </Button>
            </div>
            <p className="muted small">Restart the server after changing these so the new flags take effect.</p>
          </form>
        )}
      </div>
    </section>
  );
}

function MotdIconCard({ serverId }: { serverId: string }) {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<MotdIconResponse>(() => api.get<MotdIconResponse>(`/api/servers/${serverId}/motd-icon`), [serverId]);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (file.size > 64 * 1024) {
      toast.error('The MOTD icon must be a 64x64 PNG smaller than 64 KB.');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('icon', file, file.name);
      const r = await api.form<MotdIconResponse>(`/api/servers/${serverId}/motd-icon`, fd);
      res.setData(r);
      toast.success('Server icon updated. Restart the server so Minecraft shows it in the server list.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async () => {
    const ok = await confirm({ title: 'Remove the server icon?', message: 'server-icon.png is deleted and the server shows the default icon in the multiplayer list.', confirmLabel: 'Remove icon', danger: true });
    if (!ok) return;
    setRemoving(true);
    try {
      const r = await api.delete<MotdIconResponse>(`/api/servers/${serverId}/motd-icon`);
      res.setData(r);
      toast.success('Server icon removed.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <ImageIcon size={18} /> Server icon (MOTD icon)
          {res.data?.configured ? <Badge tone="green">Icon set</Badge> : <Badge tone="slate">Default icon</Badge>}
        </h2>
        <p className="card-subtitle">
          The little picture players see next to your server in their multiplayer list. It must be a square PNG image, exactly 64×64 pixels and under 64 KB. RealmPanel saves
          it as <code>server-icon.png</code>.
        </p>
      </div>
      <div className="card-body stack">
        {res.error && !res.data && <Notice kind="error">{res.error}</Notice>}
        <div className="row wrap" style={{ gap: 18, alignItems: 'center' }}>
          <div
            style={{
              width: 96,
              height: 96,
              borderRadius: 16,
              overflow: 'hidden',
              background: 'var(--surface-2, #1e293b)',
              display: 'grid',
              placeItems: 'center',
              border: '1px solid var(--border, #334155)',
            }}
          >
            {res.data?.icon ? (
              <img src={res.data.icon} alt="Current server icon" width={96} height={96} style={{ imageRendering: 'pixelated' }} />
            ) : (
              <ImageIcon size={32} className="muted" />
            )}
          </div>
          <div className="stack" style={{ flex: 1, minWidth: 240, gap: 10 }}>
            <div className="row wrap">
              <Button loading={uploading} onClick={() => fileRef.current?.click()} icon={<Upload size={15} />}>
                Upload 64×64 PNG
              </Button>
              {res.data?.configured && (
                <Button variant="danger-outline" loading={removing} onClick={() => void remove()} icon={<Trash2 size={15} />}>
                  Remove icon
                </Button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/png,.png"
                className="sr-only"
                onChange={(e) => void upload(e.target.files)}
                aria-label="Choose a 64x64 PNG server icon"
              />
            </div>
            <p className="muted small">No image handy? Any 64×64 PNG works — many free online tools can resize a picture and save it as PNG.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
