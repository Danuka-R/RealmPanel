import { useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { KeyRound, LogIn, ShieldCheck } from 'lucide-react';
import { ApiError, errorMessage } from '../api';
import { useAuth } from '../auth';
import { Brand } from '../components/Layout';
import { Button, Field, Notice, PasswordInput } from '../ui';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  const from = (location.state as { from?: string } | null)?.from || '/';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!username.trim() || !password || busy) return;
    if (needsCode && !code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password, needsCode ? code.trim() : undefined);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'TOTP_REQUIRED' || err.code === 'INVALID_TOTP')) {
        setNeedsCode(true);
        if (err.code === 'INVALID_TOTP') {
          setCode('');
          setError(errorMessage(err));
          window.setTimeout(() => codeRef.current?.focus(), 20);
        } else {
          setError(null);
          window.setTimeout(() => codeRef.current?.focus(), 20);
        }
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <Brand />
        </div>
        <h1 className="auth-title">Sign in to your panel</h1>
        <p className="muted auth-subtitle">Manage your Minecraft servers from anywhere.</p>

        {error && <Notice kind="error">{error}</Notice>}
        {needsCode && !error && (
          <Notice kind="info">
            <span className="row">
              <ShieldCheck size={15} /> Two-factor authentication is turned on for this account.
            </span>
          </Notice>
        )}

        <form onSubmit={(e) => void submit(e)} className="stack" noValidate>
          <Field label="Username" htmlFor="login-username" error={touched && !username.trim() ? 'Enter your username' : null}>
            <input
              id="login-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Your username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={64}
              autoFocus={!needsCode}
            />
          </Field>
          <Field label="Password" htmlFor="login-password" error={touched && !password ? 'Enter your password' : null}>
            <PasswordInput id="login-password" value={password} onChange={setPassword} placeholder="Your password" autoComplete="current-password" />
          </Field>
          {needsCode && (
            <Field
              label="Authenticator code"
              htmlFor="login-code"
              error={touched && !code.trim() ? 'Enter the 6-digit code or a recovery code' : null}
              hint="Enter the 6-digit code from your authenticator app, or one of your recovery codes."
            >
              <div className="password-wrap">
                <input
                  ref={codeRef}
                  id="login-code"
                  className="input"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456"
                  autoComplete="one-time-code"
                  inputMode="text"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={32}
                />
                <span className="password-toggle" aria-hidden="true">
                  <KeyRound size={16} />
                </span>
              </div>
            </Field>
          )}
          <Button type="submit" size="lg" block loading={busy} icon={<LogIn size={18} />}>
            Sign in
          </Button>
        </form>

        <p className="auth-footnote muted">Forgot your password? Ask a panel administrator to reset it from the Admin Panel.</p>
      </div>
    </div>
  );
}
