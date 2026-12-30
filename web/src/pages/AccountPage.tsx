import { useEffect, useState, type FormEvent } from 'react';
import { Clock, KeyRound, Laptop, LogOut, QrCode, RefreshCw, ShieldCheck, ShieldOff, User as UserIcon } from 'lucide-react';
import {
  api,
  errorMessage,
  type RolesResponse,
  type SessionInfo,
  type TwoFactorStatus,
} from '../api';
import { useAuth } from '../auth';
import { useResource } from '../hooks';
import { Badge, Button, CopyButton, CopyField, Field, LoadingBlock, Notice, PasswordInput, useConfirm, useToast } from '../ui';
import { formatDateTime, timeAgo } from '../format';
import { passwordProblem } from './SetupPage';

const BUILTIN_ROLE_LABELS: Record<string, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  moderator: 'Moderator',
  helper: 'Helper',
  viewer: 'Viewer',
  user: 'Member',
};

interface SetupData {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

export function AccountPage() {
  const { user, health, twoFactor, setTwoFactor, refreshMe, can } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();

  // ---- change password
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ---- two-factor authentication
  const [setup, setSetup] = useState<SetupData | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [enableCode, setEnableCode] = useState('');
  const [enableBusy, setEnableBusy] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);

  // ---- sessions
  const sessionsRes = useResource<{ sessions: SessionInfo[] }>(() => api.get<{ sessions: SessionInfo[] }>('/api/auth/sessions'), []);
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);

  // ---- role display name
  const canListRoles = can('panel.roles') || can('panel.users');
  const rolesRes = useResource<RolesResponse>(() => api.get<RolesResponse>('/api/roles'), [], { enabled: canListRoles });
  const roleName =
    rolesRes.data?.roles.find((r) => r.key === user?.role)?.name ??
    BUILTIN_ROLE_LABELS[user?.role ?? ''] ??
    'Custom role';

  useEffect(() => {
    document.title = 'Profile & security · RealmPanel';
    return () => {
      document.title = 'RealmPanel';
    };
  }, []);

  // Load the latest 2FA status when the page opens.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const s = await api.get<TwoFactorStatus>('/api/auth/2fa/status');
        if (!cancelled) setTwoFactor(s);
      } catch {
        /* the context value from sign-in is still shown */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setTwoFactor]);

  const nextError = next ? passwordProblem(next) : 'Choose a new password';
  const confirmError = confirmPw && confirmPw !== next ? 'Passwords do not match' : null;
  const canSubmitPassword = Boolean(current && next && confirmPw && !nextError && !confirmError);

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmitPassword || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/password', { currentPassword: current, newPassword: next });
      toast.success('Password changed. Your other sessions have been signed out.');
      setCurrent('');
      setNext('');
      setConfirmPw('');
      void sessionsRes.reload({ quiet: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // ---- 2FA actions

  const startSetup = async () => {
    setSetupBusy(true);
    setEnableError(null);
    setRecoveryCodes(null);
    try {
      const data = await api.post<SetupData>('/api/auth/2fa/setup');
      setSetup(data);
      setEnableCode('');
      const s = await api.get<TwoFactorStatus>('/api/auth/2fa/status');
      setTwoFactor(s);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSetupBusy(false);
    }
  };

  const confirmEnable = async (e: FormEvent) => {
    e.preventDefault();
    if (!setup || !enableCode.trim() || enableBusy) return;
    setEnableBusy(true);
    setEnableError(null);
    try {
      const res = await api.post<{ enabled: boolean; recoveryCodes: string[] }>('/api/auth/2fa/enable', { code: enableCode.trim() });
      setRecoveryCodes(res.recoveryCodes);
      setSetup(null);
      setEnableCode('');
      toast.success('Two-factor authentication is now on.');
      await refreshMe();
      try {
        setTwoFactor(await api.get<TwoFactorStatus>('/api/auth/2fa/status'));
      } catch {
        /* ignore */
      }
    } catch (err) {
      setEnableError(errorMessage(err));
    } finally {
      setEnableBusy(false);
    }
  };

  const disableTwoFactor = async (e: FormEvent) => {
    e.preventDefault();
    if (!disableCode.trim() || disableBusy) return;
    const ok = await confirm({
      title: 'Turn off two-factor authentication?',
      message: 'Your account will only be protected by your password until you turn it on again.',
      confirmLabel: 'Turn off 2FA',
      danger: true,
    });
    if (!ok) return;
    setDisableBusy(true);
    setDisableError(null);
    try {
      const res = await api.post<{ ok: boolean } & TwoFactorStatus>('/api/auth/2fa/disable', { code: disableCode.trim() });
      setTwoFactor({ enabled: res.enabled, pending: res.pending, recoveryCodesLeft: res.recoveryCodesLeft });
      setDisableCode('');
      setRecoveryCodes(null);
      setSetup(null);
      toast.success('Two-factor authentication is off.');
    } catch (err) {
      setDisableError(errorMessage(err));
    } finally {
      setDisableBusy(false);
    }
  };

  // ---- session actions

  const revokeSession = async (s: SessionInfo) => {
    setSessionBusy(s.id);
    try {
      const res = await api.delete<{ ok: boolean; sessions: SessionInfo[] }>(`/api/auth/sessions/${encodeURIComponent(s.id)}`);
      sessionsRes.setData({ sessions: res.sessions });
      toast.success('That device has been signed out.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSessionBusy(null);
    }
  };

  const revokeOthers = async () => {
    const ok = await confirm({
      title: 'Sign out all other devices?',
      message: 'Every other browser and device signed in to your account will need to sign in again.',
      confirmLabel: 'Sign out other devices',
      danger: true,
    });
    if (!ok) return;
    setSessionBusy('others');
    try {
      const res = await api.post<{ ok: boolean; sessions: SessionInfo[] }>('/api/auth/sessions/revoke-others');
      sessionsRes.setData({ sessions: res.sessions });
      toast.success('All other sessions have been signed out.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSessionBusy(null);
    }
  };

  const tf: TwoFactorStatus = twoFactor ?? { enabled: false, pending: false, recoveryCodesLeft: 0 };
  const sessions = sessionsRes.data?.sessions ?? [];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Profile &amp; Security</h1>
          <p className="page-subtitle">Your account details, sign-in password, two-factor authentication and active sessions.</p>
        </div>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <UserIcon size={18} /> Account
            </h2>
          </div>
          <div className="card-body stack">
            <div className="kv-list">
              <div className="kv">
                <span className="kv-key">Username</span>
                <span className="kv-value">{user?.username}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Role</span>
                <span className="kv-value">
                  <ShieldCheck size={15} /> {roleName}
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">Two-factor</span>
                <span className="kv-value">
                  {tf.enabled ? <Badge tone="green">On</Badge> : <Badge tone="slate">Off</Badge>}
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">Account created</span>
                <span className="kv-value">{formatDateTime(user?.createdAt)}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Last sign-in</span>
                <span className="kv-value">{formatDateTime(user?.lastLoginAt)}</span>
              </div>
              {health && (
                <div className="kv">
                  <span className="kv-key">Panel version</span>
                  <span className="kv-value">v{health.version}</span>
                </div>
              )}
            </div>
            <p className="muted small">
              Your role decides what you can see and do in RealmPanel. Your servers, files, consoles and backups stay private to you; no other
              account (including administrators) can open them.
            </p>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <KeyRound size={18} /> Change password
            </h2>
          </div>
          <div className="card-body">
            {error && <Notice kind="error">{error}</Notice>}
            <form onSubmit={(e) => void submitPassword(e)} className="stack" noValidate>
              <Field label="Current password" htmlFor="pw-current">
                <PasswordInput id="pw-current" value={current} onChange={setCurrent} autoComplete="current-password" />
              </Field>
              <Field label="New password" htmlFor="pw-new" error={next ? nextError : null} hint="At least 10 characters with upper and lower case letters and a number.">
                <PasswordInput id="pw-new" value={next} onChange={setNext} autoComplete="new-password" />
              </Field>
              <Field label="Confirm new password" htmlFor="pw-confirm" error={confirmError}>
                <PasswordInput id="pw-confirm" value={confirmPw} onChange={setConfirmPw} autoComplete="new-password" />
              </Field>
              <div className="row">
                <Button type="submit" loading={busy} disabled={!canSubmitPassword}>
                  Update password
                </Button>
              </div>
              <p className="muted small">Changing your password signs out your other devices. You will stay signed in here.</p>
            </form>
          </div>
        </section>
      </div>

      {/* ------------------------------------------------------------ two-factor authentication */}
      <section className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <ShieldCheck size={18} /> Two-factor authentication (2FA)
              {tf.enabled ? <Badge tone="green">On</Badge> : tf.pending ? <Badge tone="amber">Setup started</Badge> : <Badge tone="slate">Off</Badge>}
            </h2>
            <p className="card-subtitle">
              Ask for a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password, Microsoft Authenticator…) when signing in. Recovery codes let you get back in if you lose your phone.
            </p>
          </div>
        </div>
        <div className="card-body stack">
          {recoveryCodes && (
            <Notice kind="success">
              <div className="stack">
                <strong>Save these recovery codes now.</strong> They are shown only once. Each code works a single time if you cannot use your authenticator app.
                <div className="copy-field">
                  <code className="copy-field-value mono" style={{ whiteSpace: 'pre-wrap' }}>
                    {recoveryCodes.join('\n')}
                  </code>
                  <CopyButton value={recoveryCodes.join('\n')} label="Copy codes" />
                </div>
                <div>
                  <Button size="sm" variant="outline" onClick={() => setRecoveryCodes(null)}>
                    I have saved these codes
                  </Button>
                </div>
              </div>
            </Notice>
          )}

          {tf.enabled ? (
            <>
              <p className="muted small">
                Two-factor authentication is protecting your account. {tf.recoveryCodesLeft} recovery code{tf.recoveryCodesLeft === 1 ? '' : 's'} left.
              </p>
              {disableError && <Notice kind="error">{disableError}</Notice>}
              <form onSubmit={(e) => void disableTwoFactor(e)} className="stack" noValidate>
                <Field label="Authenticator or recovery code" htmlFor="disable-code" hint="Enter a current code (or a recovery code) to confirm turning 2FA off.">
                  <input
                    id="disable-code"
                    className="input"
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    placeholder="123456"
                    autoComplete="one-time-code"
                    spellCheck={false}
                    maxLength={32}
                  />
                </Field>
                <div className="row">
                  <Button type="submit" variant="danger-outline" loading={disableBusy} disabled={!disableCode.trim()} icon={<ShieldOff size={16} />}>
                    Turn off two-factor authentication
                  </Button>
                </div>
              </form>
            </>
          ) : setup ? (
            <div className="stack">
              <p className="muted">
                <strong>Step 1:</strong> Scan this QR code with your authenticator app, or type the setup key by hand.
              </p>
              <div className="row wrap" style={{ alignItems: 'flex-start', gap: 20 }}>
                <img src={setup.qrDataUrl} alt="Two-factor setup QR code" width={200} height={200} style={{ borderRadius: 12, background: '#fff', padding: 8 }} />
                <div className="stack" style={{ flex: 1, minWidth: 240 }}>
                  <div>
                    <div className="field-label">Setup key</div>
                    <CopyField value={setup.secret} label="Copy key" />
                  </div>
                  <p className="muted small">
                    <strong>Step 2:</strong> Enter the 6-digit code the app shows for RealmPanel to confirm it works.
                  </p>
                  {enableError && <Notice kind="error">{enableError}</Notice>}
                  <form onSubmit={(e) => void confirmEnable(e)} className="stack" noValidate>
                    <Field label="6-digit code" htmlFor="enable-code">
                      <input
                        id="enable-code"
                        className="input"
                        value={enableCode}
                        onChange={(e) => setEnableCode(e.target.value)}
                        placeholder="123456"
                        autoComplete="one-time-code"
                        inputMode="numeric"
                        spellCheck={false}
                        maxLength={8}
                        autoFocus
                      />
                    </Field>
                    <div className="row wrap">
                      <Button type="submit" loading={enableBusy} disabled={!enableCode.trim()} icon={<ShieldCheck size={16} />}>
                        Turn on 2FA
                      </Button>
                      <Button variant="ghost" onClick={() => setSetup(null)} disabled={enableBusy}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          ) : (
            <div className="row wrap">
              <Button loading={setupBusy} onClick={() => void startSetup()} icon={<QrCode size={16} />}>
                Set up two-factor authentication
              </Button>
              {tf.pending && <span className="muted small">A previous setup was started but not finished. Start again to get a fresh QR code.</span>}
            </div>
          )}
        </div>
      </section>

      {/* ------------------------------------------------------------ sessions */}
      <section className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Laptop size={18} /> Active sessions
              {sessions.length > 0 && <Badge tone="slate">{sessions.length}</Badge>}
            </h2>
            <p className="card-subtitle">Devices and browsers currently signed in to your account. Sign out any session you do not recognise.</p>
          </div>
          <div className="row wrap">
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw size={14} />}
              loading={sessionsRes.loading && sessionsRes.data !== null}
              onClick={() => void sessionsRes.reload()}
            >
              Refresh
            </Button>
            {sessions.some((s) => !s.current) && (
              <Button size="sm" variant="danger-outline" icon={<LogOut size={14} />} loading={sessionBusy === 'others'} onClick={() => void revokeOthers()}>
                Sign out other devices
              </Button>
            )}
          </div>
        </div>
        <div className="card-body stack">
          {sessionsRes.error && !sessionsRes.data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void sessionsRes.reload()}>Try again</Button>}>
              {sessionsRes.error}
            </Notice>
          )}
          {sessionsRes.loading && !sessionsRes.data ? (
            <LoadingBlock label="Loading sessions…" />
          ) : sessions.length === 0 && !sessionsRes.error ? (
            <p className="muted">No active sessions.</p>
          ) : (
            <div className="list-rows">
              {sessions.map((s) => (
                <div key={s.id} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <span className="user-name">
                        <Laptop size={14} /> {s.userAgent ? s.userAgent.slice(0, 70) : 'Unknown device'}
                      </span>
                      {s.current && <Badge tone="teal">This device</Badge>}
                    </div>
                    <div className="user-meta muted small">
                      <Clock size={12} /> Signed in {timeAgo(s.createdAt)} · last active {timeAgo(s.lastSeenAt)}
                      {s.ip ? ` · IP ${s.ip}` : ''} · expires {formatDateTime(s.expiresAt)}
                    </div>
                  </div>
                  {!s.current && (
                    <Button size="sm" variant="outline" loading={sessionBusy === s.id} onClick={() => void revokeSession(s)}>
                      Sign out
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
