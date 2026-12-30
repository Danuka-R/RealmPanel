import { useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Button, Field, Notice, PasswordInput, useToast } from '../ui';
import { passwordProblem } from '../pages/SetupPage';

/** Lets the signed-in user change their own password (used on the Account page and in Admin settings). */
export function ChangePasswordForm({ showHeading = true }: { showHeading?: boolean }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nextError = next ? passwordProblem(next) : null;
  const confirmError = confirm && confirm !== next ? 'Passwords do not match' : null;
  const canSubmit = Boolean(current && next && confirm && !nextError && !confirmError);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/password', { currentPassword: current, newPassword: next });
      toast.success('Password changed. Your other sessions have been signed out.');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="stack" noValidate>
      {showHeading && (
        <h3 className="subheading">
          <KeyRound size={16} /> Change your password
        </h3>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <Field label="Current password" htmlFor="cp-current" hint="Your own password. Other users' passwords are reset from the Users tab.">
        <PasswordInput id="cp-current" value={current} onChange={setCurrent} autoComplete="current-password" />
      </Field>
      <div className="form-grid">
        <Field label="New password" htmlFor="cp-new" error={nextError} hint="At least 10 characters with upper and lower case letters and a number.">
          <PasswordInput id="cp-new" value={next} onChange={setNext} autoComplete="new-password" />
        </Field>
        <Field label="Confirm new password" htmlFor="cp-confirm" error={confirmError}>
          <PasswordInput id="cp-confirm" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        </Field>
      </div>
      <div className="row">
        <Button type="submit" loading={busy} disabled={!canSubmit}>
          Update password
        </Button>
      </div>
      <p className="muted small">Changing your password signs out your other devices. You stay signed in here.</p>
    </form>
  );
}
