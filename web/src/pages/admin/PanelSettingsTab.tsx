import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  CircleAlert,
  Cloud,
  CloudOff,
  ExternalLink,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Plug,
  Save,
  ServerCog,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
import { api, errorMessage, type DriveStatus, type Settings, type SettingsUpdateResult } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, CopyField, Field, LoadingBlock, Notice, PasswordInput, useConfirm, useToast } from '../../ui';
import { formatDateTime } from '../../format';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';

export function PanelSettingsTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user, health } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const settingsRes = useResource<Settings>(() => api.get<Settings>('/api/settings'), []);
  const driveRes = useResource<DriveStatus>(() => api.get<DriveStatus>('/api/drive/status'), []);
  const settings = settingsRes.data;
  const drive = driveRes.data;

  // ---- panel port ----
  const [port, setPort] = useState('');
  const [portTouched, setPortTouched] = useState(false);
  const [savingPort, setSavingPort] = useState(false);
  const [portResult, setPortResult] = useState<SettingsUpdateResult | null>(null);

  useEffect(() => {
    if (settings) setPort(String(settings.panelPort));
  }, [settings]);

  const portNum = Number(port);
  const portError = !port || !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535 ? 'Port must be a whole number between 1024 and 65535' : null;
  const portDirty = Boolean(settings) && portNum !== settings?.panelPort;

  const savePort = async (e: FormEvent) => {
    e.preventDefault();
    setPortTouched(true);
    if (portError || !portDirty || savingPort) return;
    setSavingPort(true);
    setPortResult(null);
    try {
      const r = await api.put<SettingsUpdateResult>('/api/settings', { panelPort: portNum });
      setPortResult(r);
      toast.success(r.restartRequired ? 'Panel port saved' : 'Settings saved');
      if (r.restartRequired) {
        setPort(String(r.panelPort));
        void settingsRes.reload({ quiet: true });
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingPort(false);
    }
  };

  // ---- public URL ----
  const [publicUrl, setPublicUrl] = useState('');
  const [savingUrl, setSavingUrl] = useState(false);

  useEffect(() => {
    if (settings) setPublicUrl(settings.publicUrl ?? '');
  }, [settings]);

  const urlDirty = Boolean(settings) && publicUrl.trim() !== (settings?.publicUrl ?? '');

  const savePublicUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (savingUrl || !urlDirty) return;
    setSavingUrl(true);
    try {
      await api.put<SettingsUpdateResult>('/api/settings', { publicUrl: publicUrl.trim() || null });
      toast.success(publicUrl.trim() ? 'Public URL saved. The Google Drive redirect URI now uses this address.' : 'Public URL cleared.');
      await settingsRes.reload({ quiet: true });
      await driveRes.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingUrl(false);
    }
  };

  // ---- Google Drive OAuth ----
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [savingClient, setSavingClient] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (drive) setClientId(drive.clientId ?? '');
  }, [drive]);

  // Show the result when Google redirects back to the panel in the same tab (no popup / popup blocked).
  useEffect(() => {
    const result = searchParams.get('drive');
    if (!result) return;
    if (result === 'connected') {
      toast.success('Google Drive connected');
      setConnecting(false);
      void driveRes.reload({ quiet: true });
    } else if (result === 'error') {
      toast.error(searchParams.get('message') || 'Google Drive connection failed');
      setConnecting(false);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('drive');
    next.delete('message');
    setSearchParams(next, { replace: true });
  }, [searchParams]);

  // Listen for the OAuth popup finishing (the callback page posts a message to this window).
  useEffect(() => {
    const onMessage = (evt: MessageEvent) => {
      if (evt.origin !== window.location.origin) return;
      const data = evt.data as { type?: string; ok?: boolean; message?: string } | null;
      if (!data || data.type !== 'realmpanel-drive') return;
      setConnecting(false);
      if (data.ok) toast.success(data.message || 'Google Drive connected');
      else toast.error(data.message || 'Google Drive connection failed');
      void driveRes.reload({ quiet: true });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [driveRes]);

  // While the popup is open, poll the status as a fallback in case the browser blocks postMessage.
  useEffect(() => {
    if (!connecting) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        window.clearInterval(timer);
        setConnecting(false);
        return;
      }
      if (Date.now() - started > 5 * 60 * 1000) {
        window.clearInterval(timer);
        setConnecting(false);
        return;
      }
      void driveRes.reload({ quiet: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [connecting, driveRes]);

  useEffect(() => {
    if (connecting && drive?.connected) setConnecting(false);
  }, [connecting, drive?.connected]);

  const saveClient = async (e: FormEvent) => {
    e.preventDefault();
    if (savingClient) return;
    const id = clientId.trim();
    if (!/^[A-Za-z0-9_-]{8,}\.apps\.googleusercontent\.com$/.test(id)) {
      toast.error('That does not look like a Google OAuth Client ID. It normally ends with .apps.googleusercontent.com');
      return;
    }
    if (!drive?.hasClientSecret && !clientSecret.trim()) {
      toast.error('Enter the Google OAuth Client secret as well.');
      return;
    }
    setSavingClient(true);
    try {
      const r = await api.put<{ status: DriveStatus; message: string }>('/api/drive/config', {
        clientId: id,
        clientSecret: clientSecret.trim() || undefined,
      });
      driveRes.setData(r.status);
      setClientSecret('');
      toast.success(`${r.message}${r.status.hasClientSecret ? ' Client secret is stored encrypted.' : ''}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingClient(false);
    }
  };

  const clearSecret = async () => {
    if (!drive?.clientId) return;
    const ok = await confirm({
      title: 'Remove the saved client secret?',
      message: 'Google Drive connections will stop working until you save a new client secret. Existing backups stay in your Google Drive.',
      confirmLabel: 'Remove secret',
      danger: true,
    });
    if (!ok) return;
    setSavingClient(true);
    try {
      const r = await api.put<{ status: DriveStatus; message: string }>('/api/drive/config', { clientId: drive.clientId, clearClientSecret: true });
      driveRes.setData(r.status);
      toast.success('Saved client secret removed');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingClient(false);
    }
  };

  const connectDrive = async () => {
    if (connecting) return;
    setConnecting(true);
    try {
      const r = await api.get<{ url: string; redirectUri: string }>('/api/drive/auth-url');
      const popup = window.open(r.url, 'realmpanel-drive', 'width=540,height=700');
      if (!popup) {
        // Popup blocked: continue in this tab. Google redirects back here afterwards.
        window.location.assign(r.url);
        return;
      }
      popupRef.current = popup;
      popup.focus();
      toast.info('Finish signing in with Google in the popup window.');
    } catch (err) {
      setConnecting(false);
      toast.error(errorMessage(err));
      void driveRes.reload({ quiet: true });
    }
  };

  const disconnectDrive = async () => {
    const ok = await confirm({
      title: 'Disconnect Google Drive?',
      message: 'RealmPanel will revoke its Google token and stop uploading backups to Google Drive. Backups that are already in Google Drive stay there — you can delete them in Google Drive or reconnect later. No new uploads happen until you connect again; existing per-server Drive backup toggles stay as they are.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    setDisconnecting(true);
    try {
      const r = await api.delete<{ ok: boolean; status: DriveStatus }>('/api/drive/connection');
      driveRes.setData(r.status);
      toast.success('Google Drive disconnected');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDisconnecting(false);
    }
  };

  const reloadAll = () => {
    void settingsRes.reload();
    void driveRes.reload();
  };

  if (settingsRes.loading && !settings) {
    return (
      <div className="card">
        <LoadingBlock label="Loading panel settings…" />
      </div>
    );
  }

  if (settingsRes.error && !settings) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={reloadAll}>Try again</Button>}>
            Could not load panel settings: {settingsRes.error}
          </Notice>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="grid-2">
        {/* ---------------------------------------------------------- Panel port */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Plug size={18} /> Panel port
            </h2>
            <p className="card-subtitle">The port you type in your browser to open RealmPanel. This is separate from the Minecraft server ports (25565, …).</p>
          </div>
          <form className="card-body stack" onSubmit={(e) => void savePort(e)} noValidate>
            {portError && portTouched && <Notice kind="error">{portError}</Notice>}
            {portResult && (
              <Notice kind={portResult.restartRequired ? 'warning' : 'success'}>
                {portResult.message}
                {portResult.restartRequired && (
                  <>
                    {' '}
                    Allow the new port in the firewall too: <code>sudo ufw allow {portResult.panelPort}/tcp</code>. If you use a reverse proxy or a cloud firewall, update it as well.
                  </>
                )}
              </Notice>
            )}
            <Field
              label="RealmPanel port"
              htmlFor="panel-port"
              error={portTouched ? portError : null}
              hint={`Currently ${settings?.panelPort}. Default is ${settings?.defaultPort}. Choose any port between 1024 and 65535 that is not used by a Minecraft server.`}
            >
              <input
                id="panel-port"
                className="input"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
                maxLength={5}
                disabled={savingPort}
              />
            </Field>
            <div className="row wrap">
              <Button type="submit" loading={savingPort} disabled={!portDirty || Boolean(portError)} icon={<Save size={15} />}>
                Save panel port
              </Button>
              {portDirty && (
                <Button variant="outline" onClick={() => { setPort(String(settings?.panelPort ?? '')); setPortTouched(false); }} disabled={savingPort}>
                  Cancel
                </Button>
              )}
            </div>
            <p className="muted small">
              <CircleAlert size={13} /> Changing the port needs a panel restart. {settings?.allowSelfRestart ? 'RealmPanel restarts itself automatically after saving.' : 'Restart it with: '}
              {!settings?.allowSelfRestart && <code>sudo systemctl restart realmpanel</code>}
            </p>
          </form>
        </section>

        {/* ---------------------------------------------------------- Public URL */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Globe size={18} /> Public URL
            </h2>
            <p className="card-subtitle">The address people use to open the panel, for example <code>https://panel.example.com</code>. Leave empty to use whatever address is in your browser.</p>
          </div>
          <form className="card-body stack" onSubmit={(e) => void savePublicUrl(e)} noValidate>
            <Field
              label="Public address of this panel (optional)"
              htmlFor="public-url"
              hint="Used to build the Google Drive sign-in redirect address and the address shown after a restart. No path, query or trailing details."
            >
              <input
                id="public-url"
                className="input"
                value={publicUrl}
                onChange={(e) => setPublicUrl(e.target.value)}
                placeholder="e.g. https://panel.example.com"
                maxLength={300}
                spellCheck={false}
                autoCapitalize="none"
              />
            </Field>
            <div className="row wrap">
              <Button type="submit" loading={savingUrl} disabled={!urlDirty} icon={<Save size={15} />}>
                Save public URL
              </Button>
              {urlDirty && (
                <Button variant="outline" onClick={() => setPublicUrl(settings?.publicUrl ?? '')} disabled={savingUrl}>
                  Cancel
                </Button>
              )}
            </div>
            {!settings?.publicUrl && (
              <p className="muted small">
                <CircleAlert size={13} /> No public URL is set. The Google Drive redirect URI below follows the address in your browser, so it changes if you open the panel by IP instead of domain, or switch between http and https.
              </p>
            )}
          </form>
        </section>
      </div>

      {/* ---------------------------------------------------------- Google Drive */}
      <section className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Cloud size={18} /> Google Drive backups
              {drive?.connected ? (
                <Badge tone="green">
                  <ShieldCheck size={11} /> Connected
                </Badge>
              ) : drive?.configured ? (
                <Badge tone="amber">Ready to connect</Badge>
              ) : (
                <Badge tone="slate">Not set up</Badge>
              )}
            </h2>
            <p className="card-subtitle">
              Lets every user keep a second copy of their backups in their Google Drive, inside a folder called “RealmPanel Backups”. Uploads happen on this VPS with a single connected Google account.
            </p>
          </div>
          <Button variant="outline" size="sm" icon={<Activity size={15} />} onClick={reloadAll} loading={driveRes.loading && drive !== null}>
            Refresh status
          </Button>
        </div>
        <div className="card-body stack">
          {driveRes.error && !drive && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void driveRes.reload()}>Try again</Button>}>
              Could not load Google Drive status: {driveRes.error}
            </Notice>
          )}
          {!drive && driveRes.loading ? (
            <LoadingBlock label="Checking Google Drive status…" />
          ) : drive ? (
            <>
              {drive.connected ? (
                <div className="drive-connected">
                  <div className="drive-connected-main">
                    <span className="drive-icon drive-icon-on">
                      <Cloud size={22} />
                    </span>
                    <div>
                      <div className="drive-connected-title">Google Drive is connected{drive.email ? ` as ${drive.email}` : ''}</div>
                      <div className="muted small">
                        Connected {drive.connectedAt ? formatDateTime(drive.connectedAt) : 'recently'} · Access: only files RealmPanel creates ({drive.scope})
                      </div>
                    </div>
                  </div>
                  <div className="row wrap">
                    <Button variant="outline" size="sm" icon={<ExternalLink size={14} />} onClick={() => void connectDrive()} loading={connecting}>
                      Reconnect
                    </Button>
                    <Button variant="danger-outline" size="sm" icon={<Unlink size={14} />} onClick={() => void disconnectDrive()} loading={disconnecting}>
                      Disconnect
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="drive-connected">
                  <div className="drive-connected-main">
                    <span className="drive-icon">
                      <CloudOff size={22} />
                    </span>
                    <div>
                      <div className="drive-connected-title">{drive.configured ? 'OAuth client saved — now connect your Google account' : 'Google Drive is not set up yet'}</div>
                      <div className="muted small">
                        {drive.configured
                          ? 'Click “Connect Google Drive”, sign in with Google and allow access. After that, each user can turn on Google Drive backups for their servers in the Backups tab.'
                          : 'Follow the five steps below to create a free Google OAuth client, paste its ID and secret here, then connect your Google account.'}
                      </div>
                    </div>
                  </div>
                  {drive.configured && (
                    <Button size="sm" icon={<Link2 size={15} />} onClick={() => void connectDrive()} loading={connecting}>
                      {connecting ? 'Waiting for Google…' : 'Connect Google Drive'}
                    </Button>
                  )}
                </div>
              )}

              <div className="drive-grid">
                <div className="stack">
                  <div className="drive-steps">
                    <h3 className="subheading">
                      <Plug size={16} /> {drive.configured ? 'Setup steps (for reference)' : 'How to set it up (about 5 minutes)'}
                    </h3>
                    <ol className="step-list">
                      <li>
                        Open the{' '}
                        <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer noopener">
                          Google Drive API page <ExternalLink size={11} />
                        </a>{' '}
                        in Google Cloud Console (create a project if asked) and click <strong>Enable</strong>.
                      </li>
                      <li>
                        Go to{' '}
                        <a href="https://console.cloud.google.com/apis/credentials/consent" target="_blank" rel="noreferrer noopener">
                          OAuth consent screen <ExternalLink size={11} />
                        </a>
                        . Choose <strong>External</strong> (or Internal on Google Workspace), enter an app name and your e-mail, and save. While the app is in <em>Testing</em>, add your own Google account under <strong>Test users</strong>.
                      </li>
                      <li>
                        Go to{' '}
                        <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer noopener">
                          Credentials <ExternalLink size={11} />
                        </a>{' '}
                        → <strong>Create credentials</strong> → <strong>OAuth client ID</strong> → application type <strong>Web application</strong>. Under <strong>Authorized redirect URIs</strong> add the exact address shown on the right, then create it.
                      </li>
                      <li>Copy the Client ID and Client secret Google shows you into the fields on the right and click “Save OAuth client”. The secret is encrypted before it is stored and is never shown again.</li>
                      <li>Click “Connect Google Drive”, choose the Google account where backups should live, and approve access. Done!</li>
                    </ol>
                  </div>
                  <Notice kind="info">
                    <Lock size={14} /> RealmPanel asks only for the <code>drive.file</code> permission, so it can only see files it created itself — never the rest of your Google Drive. The access token is stored encrypted on this VPS and is never sent to the browser.
                  </Notice>
                </div>

                <div className="stack">
                  <div className="redirect-box">
                    <div className="redirect-label">Authorized redirect URI</div>
                    <CopyField value={drive.redirectUri} label="Copy redirect URI" />
                    <p className="muted small">
                      Paste this exact address into “Authorized redirect URIs” for your Google OAuth client.
                      {drive.publicUrl ? (
                        <>
                          {' '}
                          Based on your public URL <code>{drive.publicUrl}</code>.
                        </>
                      ) : (
                          <>
                            {' '}
                            Based on the address in your browser. Set a Public URL above to keep it stable if you use a different domain or https.
                          </>
                      )}
                    </p>
                  </div>

                  <form className="stack" onSubmit={(e) => void saveClient(e)} noValidate>
                    <h3 className="subheading">
                      <KeyRound size={16} /> OAuth client
                    </h3>
                    <Field label="Client ID" htmlFor="drive-client-id" hint="Ends with .apps.googleusercontent.com">
                      <input
                        id="drive-client-id"
                        className="input mono"
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="1234567890-abc123.apps.googleusercontent.com"
                        spellCheck={false}
                        autoComplete="off"
                        autoCapitalize="none"
                        maxLength={250}
                      />
                    </Field>
                    <Field
                      label="Client secret"
                      htmlFor="drive-client-secret"
                      hint={drive.hasClientSecret ? 'A secret is already saved (encrypted). Leave this empty to keep it, or type a new one to replace it.' : 'Shown only once by Google when you create the OAuth client.'}
                    >
                      <PasswordInput
                        id="drive-client-secret"
                        value={clientSecret}
                        onChange={setClientSecret}
                        placeholder={drive.hasClientSecret ? '•••••••••••• (saved — leave empty to keep)' : 'Paste the client secret'}
                        autoComplete="off"
                      />
                    </Field>
                    <div className="row wrap">
                      <Button type="submit" loading={savingClient} icon={<Save size={15} />}>
                        Save OAuth client
                      </Button>
                      {drive.hasClientSecret && (
                        <Button variant="ghost" size="sm" onClick={() => void clearSecret()} disabled={savingClient}>
                          Remove saved secret
                        </Button>
                      )}
                    </div>
                  </form>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>

      {/* ---------------------------------------------------------- Own password */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <KeyRound size={18} /> Your password
          </h2>
          <p className="card-subtitle">Change the password for your own account ({user?.username}).</p>
        </div>
        <div className="card-body">
          <ChangePasswordForm showHeading={false} />
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ServerCog size={18} /> Panel information
          </h2>
        </div>
        <div className="card-body">
          <div className="kv-list kv-list-2col">
            <div className="kv">
              <span className="kv-key">Panel version</span>
              <span className="kv-value">v{settings?.appVersion}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Panel port</span>
              <span className="kv-value">{settings?.panelPort}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Data folder</span>
              <span className="kv-value mono small">{settings?.dataDir}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Container runtime</span>
              <span className="kv-value">{settings?.runtime === 'docker' ? 'Docker' : 'Simulation (no Docker)'}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Session lifetime</span>
              <span className="kv-value">{settings?.sessionTtlDays} days</span>
            </div>
            <div className="kv">
              <span className="kv-key">Login protection</span>
              <span className="kv-value">
                {settings?.loginMaxAttempts} attempts / {settings?.loginWindowMinutes} min
              </span>
            </div>
            <div className="kv">
              <span className="kv-key">Max upload size</span>
              <span className="kv-value">{settings?.maxUploadMb} MB</span>
            </div>
            <div className="kv">
              <span className="kv-key">Health</span>
              <span className="kv-value">{health?.ok ? 'OK' : 'Unknown'}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
