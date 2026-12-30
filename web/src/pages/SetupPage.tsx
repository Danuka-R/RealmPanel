import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ShieldCheck } from 'lucide-react';
import { errorMessage } from '../api';
import { useAuth } from '../auth';
import { Brand } from '../components/Layout';
import { Button, Field, Notice, PasswordInput } from '../ui';

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return 'Password must be at least 10 characters long';
  if (pw.length > 200) return 'Password must be at most 200 characters long';
  if (!/[a-z]/.test(pw)) return 'Password must contain a lowercase letter';
  if (!/[A-Z]/.test(pw)) return 'Password must contain an uppercase letter';
  if (!/[0-9]/.test(pw)) return 'Password must contain a digit';
  return null;
}

export function SetupPage() {
  const { setup } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usernameError = !USERNAME_RE.test(username.trim()) ? '3–32 characters: letters, numbers, dot, dash or underscore' : null;
  const passwordError = passwordProblem(password);
  const confirmError = confirm !== password ? 'Passwords do not match' : null;
  const rules = [
    { ok: password.length >= 10, text: 'At least 10 characters' },
    { ok: /[a-z]/.test(password) && /[A-Z]/.test(password), text: 'Upper and lower case letters' },
    { ok: /[0-9]/.test(password), text: 'At least one number' },
  ];
  const valid = !usernameError && !passwordError && !confirmError;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await setup(username.trim(), password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card auth-card-wide">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="auth-heading">
          <span className="auth-icon">
            <ShieldCheck size={22} />
          </span>
          <div>
            <h1>Welcome! Let&apos;s set up your panel</h1>
            <p className="muted">Create the administrator account. You will use it to sign in from now on.</p>
          </div>
        </div>

        <Notice kind="info">There is no default password. The account you create here is the only administrator account until you add more people from the Admin Panel.</Notice>

        {error && <Notice kind="error">{error}</Notice>}

        <form onSubmit={(e) => void submit(e)} className="stack" noValidate>
          <Field label="Admin username" htmlFor="setup-username" error={touched ? usernameError : null} hint="Letters, numbers, dot, dash or underscore.">
            <input
              id="setup-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. admin"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={32}
              autoFocus
            />
          </Field>
          <Field label="Password" htmlFor="setup-password" error={touched ? passwordError : null}>
            <PasswordInput id="setup-password" value={password} onChange={setPassword} placeholder="Choose a strong password" autoComplete="new-password" />
          </Field>
          <ul className="rule-list" aria-label="Password requirements">
            {rules.map((r) => (
              <li key={r.text} className={r.ok ? 'rule-ok' : ''}>
                <Check size={14} aria-hidden="true" />
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
          <Field label="Confirm password" htmlFor="setup-confirm" error={touched ? confirmError : null}>
            <PasswordInput id="setup-confirm" value={confirm} onChange={setConfirm} placeholder="Type the password again" autoComplete="new-password" />
          </Field>
          <Button type="submit" size="lg" block loading={busy}>
            Create my admin account
          </Button>
        </form>
        <p className="auth-footnote muted">RealmPanel runs on your own server. Your password is stored only as a secure hash.</p>
      </div>
    </div>
  );
}
