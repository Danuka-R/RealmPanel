import { useMemo, useState, type FormEvent } from 'react';
import { Check, Crown, KeyRound, RefreshCw, ShieldCheck, ShieldOff, User as UserIcon, UserPlus, Users as UsersIcon, Trash2, Wand2 } from 'lucide-react';
import { api, errorMessage, type AdminUser, type Role, type RolesResponse, type UsersResponse } from '../../api';
import { useAuth } from '../../auth';
import { roleDisplayName } from '../../components/Layout';
import { useResource } from '../../hooks';
import { Badge, Button, CopyButton, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, PasswordInput, useConfirm, useToast } from '../../ui';
import { formatDateTime, timeAgo } from '../../format';
import { passwordProblem } from '../SetupPage';

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! % max;
}

/** Generates a 16-character password with upper case, lower case, digits and symbols. */
export function generateStrongPassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_=+';
  const all = upper + lower + digits + symbols;
  const chars: string[] = [upper[randomIndex(upper.length)]!, lower[randomIndex(lower.length)]!, digits[randomIndex(digits.length)]!, symbols[randomIndex(symbols.length)]!];
  while (chars.length < Math.max(length, 12)) chars.push(all[randomIndex(all.length)]!);
  // Fisher–Yates shuffle so the guaranteed characters are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

export function UsersTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user: me, can } = useAuth();
  const res = useResource<UsersResponse>(() => api.get<UsersResponse>('/api/users'), []);
  // Rich role list (names, permission counts) — allowed because this page requires panel.users and /api/roles accepts panel.users too.
  const rolesRes = useResource<RolesResponse>(() => api.get<RolesResponse>('/api/roles'), []);
  const users = res.data?.users ?? [];
  const roles = useMemo(() => rolesRes.data?.roles ?? [], [rolesRes.data]);
  const roleOptions = useMemo(() => {
    if (roles.length > 0) return roles.map((r) => ({ key: r.key, name: r.name, panelAdmin: r.panelAdmin, builtin: r.builtin }));
    return (res.data?.roles ?? []).map((r) => ({ key: r.key, name: r.name, panelAdmin: r.key === 'owner' || r.key === 'admin', builtin: r.builtin }));
  }, [roles, res.data]);
  const isOwner = me?.role === 'owner';
  const canReset2fa = can('panel.security');

  // Create user modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<Role>('user');
  const [createTouched, setCreateTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Reset password modal
  const [resetUser, setResetUser] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetTouched, setResetTouched] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);

  const openCreate = () => {
    setNewUsername('');
    setNewPassword('');
    setNewRole('user');
    setCreateTouched(false);
    setCreateError(null);
    setCreateOpen(true);
  };

  const usernameError = !USERNAME_RE.test(newUsername.trim()) ? '3–32 characters: letters, numbers, dot, dash or underscore' : null;
  const passwordError = newPassword ? passwordProblem(newPassword) : 'Choose a password';
  const createValid = !usernameError && !passwordError;

  const createUser = async (e: FormEvent) => {
    e.preventDefault();
    setCreateTouched(true);
    if (!createValid || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const r = await api.post<{ user: AdminUser }>('/api/users', { username: newUsername.trim(), password: newPassword, role: newRole });
      res.setData((cur) => ({
        users: [
          ...(cur?.users ?? []),
          { ...r.user, serverCount: 0, ownedServerCount: 0, sharedServerCount: 0, accessibleServerCount: 0, twoFactorEnabled: false },
        ],
        roles: cur?.roles ?? [],
      }));
      toast.success(`User “${r.user.username}” created. Share the username and password with them securely.`);
      setCreateOpen(false);
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const changeRole = async (target: AdminUser, role: Role) => {
    if (role === target.role) return;
    setBusyId(target.id);
    try {
      const r = await api.patch<{ user: AdminUser }>(`/api/users/${target.id}`, { role });
      res.setData((cur) =>
        cur ? { ...cur, users: cur.users.map((u) => (u.id === target.id ? { ...u, role: r.user.role, permissions: r.user.permissions } : u)) } : cur,
      );
      toast.success(`“${target.username}” is now ${roleDisplayName(role, roles)}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const reset2fa = async (target: AdminUser) => {
    const ok = await confirm({
      title: `Reset two-factor authentication for “${target.username}”?`,
      message: 'Their authenticator app and recovery codes will stop working. They will be able to sign in with just their password until they set up 2FA again.',
      confirmLabel: 'Reset 2FA',
      danger: true,
    });
    if (!ok) return;
    setBusyId(target.id);
    try {
      await api.post(`/api/users/${target.id}/2fa/reset`);
      res.setData((cur) => (cur ? { ...cur, users: cur.users.map((u) => (u.id === target.id ? { ...u, twoFactorEnabled: false } : u)) } : cur));
      toast.success(`Two-factor authentication was reset for “${target.username}”.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const openReset = (target: AdminUser) => {
    setResetUser(target);
    setResetPassword(generateStrongPassword());
    setResetTouched(false);
    setResetError(null);
  };

  const resetPasswordError = resetPassword ? passwordProblem(resetPassword) : 'Choose a password';

  const doReset = async () => {
    if (!resetUser || resetting) return;
    setResetTouched(true);
    if (resetPasswordError) return;
    setResetting(true);
    setResetError(null);
    try {
      await api.patch(`/api/users/${resetUser.id}`, { password: resetPassword });
      toast.success(`Password for “${resetUser.username}” was reset. Tell them the new password — they are signed out everywhere.`);
      setResetUser(null);
    } catch (err) {
      setResetError(errorMessage(err));
    } finally {
      setResetting(false);
    }
  };

  const removeUser = async (target: AdminUser) => {
    const owned = target.ownedServerCount ?? target.serverCount;
    const shared = target.sharedServerCount ?? 0;
    const ok = await confirm({
      title: `Delete user “${target.username}”?`,
      message: (
        <>
          <p>
            The account will be removed immediately and {target.username} will be signed out.
            {owned > 0 ? ` Their ${owned} server${owned === 1 ? '' : 's'} will be stopped and deleted, including files, local backups and Google Drive backups.` : ' They do not own any servers.'}
            {shared > 0 ? ` Their access to ${shared} shared server${shared === 1 ? '' : 's'} will also be removed.` : ''}
          </p>
          <p className="muted small">This cannot be undone.</p>
        </>
      ),
      confirmLabel: owned > 0 ? `Delete user and ${owned} server${owned === 1 ? '' : 's'}` : 'Delete user',
      danger: true,
    });
    if (!ok) return;
    setBusyId(target.id);
    try {
      const r = await api.delete<{ ok: boolean; deletedServers: number }>(`/api/users/${target.id}`);
      res.setData((cur) => (cur ? { ...cur, users: cur.users.filter((u) => u.id !== target.id) } : cur));
      toast.success(`Deleted “${target.username}”${r.deletedServers ? ` and ${r.deletedServers} server(s)` : ''}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <UsersIcon size={18} /> Users
              {users.length > 0 && <Badge tone="slate">{users.length}</Badge>}
            </h2>
            <p className="card-subtitle">
              Create accounts for the people who should use this panel. Users manage their own servers and any servers shared with them — sharing is explicit per server, so administrators do not get access to other people&apos;s servers unless the owner shares it.
            </p>
          </div>
          <div className="row wrap">
            <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && res.data !== null}>
              Refresh
            </Button>
            <Button size="sm" icon={<UserPlus size={15} />} onClick={openCreate}>
              Add user
            </Button>
          </div>
        </div>
        <div className="card-body stack">
          {res.error && !res.data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {res.loading && !res.data ? (
            <LoadingBlock label="Loading users…" />
          ) : users.length === 0 && !res.error ? (
            <EmptyState icon={<UsersIcon size={30} />} title="No users yet" text="Add a user to let someone else run their own Minecraft servers on this VPS." action={<Button icon={<UserPlus size={15} />} onClick={openCreate}>Add user</Button>} />
          ) : (
            <div className="user-list">
              {users.map((u) => {
                const self = u.id === me?.id;
                const busy = busyId === u.id;
                return (
                  <div key={u.id} className="user-row">
                    <span className={`avatar ${u.role === 'admin' ? 'avatar-admin' : ''}`} aria-hidden="true">
                      {u.username.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="user-info">
                      <div className="user-title-line">
                        <span className="user-name">{u.username}</span>
                        {self && <Badge tone="teal">You</Badge>}
                        {roleOptions.find((r) => r.key === u.role)?.panelAdmin ? (
                          <Badge tone="amber">
                            <Crown size={11} /> {roleDisplayName(u.role, roles.length ? roles : res.data?.roles)}
                          </Badge>
                        ) : (
                          <Badge tone="slate">
                            <UserIcon size={11} /> {roleDisplayName(u.role, roles.length ? roles : res.data?.roles)}
                          </Badge>
                        )}
                        {u.twoFactorEnabled && (
                          <Badge tone="green">
                            <ShieldCheck size={11} /> 2FA on
                          </Badge>
                        )}
                        {self && <Badge tone="slate">{u.permissions?.length ?? 0} permissions</Badge>}
                      </div>
                      <div className="muted small user-meta">
                        <span>
                          {u.serverCount} accessible server{u.serverCount === 1 ? '' : 's'}
                        </span>
                        {(u.sharedServerCount ?? 0) > 0 && (
                          <span>
                            {u.ownedServerCount ?? 0} owned · {u.sharedServerCount} shared
                          </span>
                        )}
                        <span>Created {formatDateTime(u.createdAt)}</span>
                        <span>Last sign-in: {u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'never'}</span>
                      </div>
                    </div>
                    <div className="user-actions">
                      <label className="sr-only" htmlFor={`role-${u.id}`}>
                        Role for {u.username}
                      </label>
                      <select
                        id={`role-${u.id}`}
                        className="select select-sm"
                        value={u.role}
                        disabled={self || busy || (u.role === 'owner' && !isOwner)}
                        title={self ? 'You cannot change your own role' : 'Change role'}
                        onChange={(e) => void changeRole(u, e.target.value as Role)}
                      >
                        {!roleOptions.some((r) => r.key === u.role) && <option value={u.role}>{roleDisplayName(u.role, roles)}</option>}
                        {roleOptions.map((r) => (
                          <option key={r.key} value={r.key} disabled={r.key === 'owner' && !isOwner}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<KeyRound size={14} />}
                        onClick={() => openReset(u)}
                        disabled={busy || self || (u.role === 'owner' && !isOwner)}
                        title={self ? 'Change your own password in Panel settings or on your Account page' : `Reset password for ${u.username}`}
                      >
                        Reset password
                      </Button>
                      {canReset2fa && u.twoFactorEnabled && !self && !(u.role === 'owner' && !isOwner) && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<ShieldOff size={14} />}
                          onClick={() => void reset2fa(u)}
                          disabled={busy}
                          title={`Reset two-factor authentication for ${u.username}`}
                        >
                          Reset 2FA
                        </Button>
                      )}
                      <IconButton
                        label={self ? 'You cannot delete your own account' : `Delete ${u.username}`}
                        className="icon-btn-danger"
                        onClick={() => void removeUser(u)}
                        disabled={self || busy || (u.role === 'owner' && !isOwner)}
                      >
                        <Trash2 size={16} />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <Notice kind="info">
            <ShieldCheck size={14} /> <strong>Roles</strong> decide what each person may do. Panel roles (Owner, Admin) can manage the panel and users; server roles
            (Moderator, Helper, Viewer, custom roles) grant permissions on the user&apos;s own servers or servers shared with them. A server owner can share a server from its
            Settings tab; nobody else can open another user&apos;s console, files, backups or settings without a share, and only an Owner can create or change another Owner.
          </Notice>
        </div>
      </div>

      {createOpen && (
        <Modal
          title={
            <span className="row">
              <UserPlus size={18} /> Add a user
            </span>
          }
          onClose={() => !creating && setCreateOpen(false)}
          busy={creating}
          footer={
            <>
              <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
                Cancel
              </Button>
              <Button type="submit" form="create-user-form" loading={creating} disabled={!createValid} icon={<UserPlus size={15} />}>
                Create user
              </Button>
            </>
          }
        >
          <form id="create-user-form" className="stack" onSubmit={(e) => void createUser(e)} noValidate>
            {createError && <Notice kind="error">{createError}</Notice>}
            <Field label="Username" htmlFor="new-username" error={createTouched ? usernameError : null} hint="3–32 characters: letters, numbers, dot, dash or underscore. They use it to sign in.">
              <input
                id="new-username"
                className="input"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={32}
                placeholder="e.g. alex"
              />
            </Field>
            <Field label="Password" htmlFor="new-user-password" error={createTouched ? passwordError : null} hint="At least 10 characters with upper and lower case letters and a number. Share it with the user securely; they can change it later.">
              <div className="row">
                <div className="grow">
                  <PasswordInput id="new-user-password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" />
                </div>
                <Button variant="outline" icon={<Wand2 size={15} />} onClick={() => setNewPassword(generateStrongPassword())}>
                  Generate
                </Button>
              </div>
            </Field>
            {newPassword && !passwordProblem(newPassword) && (
              <div className="generated-password">
                <span className="muted small">Suggested password (copy it before creating the user):</span>
                <code className="mono">{newPassword}</code>
                <CopyButton value={newPassword} label="Copy password" compact />
              </div>
            )}
            <Field
              label="Role"
              htmlFor="new-role"
              hint="The role decides which buttons and pages this user gets. You can change it at any time from the user list, and fine-tune permissions in the Roles tab."
            >
              <select id="new-role" className="select" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)}>
                {roleOptions.length === 0 && (
                  <>
                    <option value="user">Member — manages their own servers</option>
                    <option value="admin">Administrator — also manages the panel</option>
                  </>
                )}
                {!roleOptions.some((r) => r.key === newRole) && roleOptions.length > 0 && <option value={newRole}>{roleDisplayName(newRole, roles)}</option>}
                {roleOptions.map((r) => (
                  <option key={r.key} value={r.key} disabled={r.key === 'owner' && !isOwner}>
                    {r.name}
                    {r.key === 'owner' ? ' — full control, only Owners can assign it' : r.panelAdmin ? ' — panel administrator' : ''}
                  </option>
                ))}
              </select>
            </Field>
          </form>
        </Modal>
      )}

      {resetUser && (
        <Modal
          title={
            <span className="row">
              <KeyRound size={18} /> Reset password for “{resetUser.username}”
            </span>
          }
          onClose={() => !resetting && setResetUser(null)}
          busy={resetting}
          footer={
            <>
              <Button variant="outline" onClick={() => setResetUser(null)} disabled={resetting}>
                Cancel
              </Button>
              <Button variant="danger" loading={resetting} disabled={Boolean(resetPasswordError)} onClick={() => void doReset()} icon={<Check size={15} />}>
                Set new password
              </Button>
            </>
          }
        >
          <div className="stack">
            {resetError && <Notice kind="error">{resetError}</Notice>}
            <Notice kind="warning">The user will be signed out of all devices and must sign in with the new password. You cannot see their old password — it is only stored as a secure hash.</Notice>
            <Field label="New password for this user" htmlFor="reset-password" error={resetTouched ? resetPasswordError : null} hint="At least 10 characters with upper and lower case letters and a number. Copy it and give it to the user securely.">
              <div className="row">
                <div className="grow">
                  <input id="reset-password" className="input mono" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} autoComplete="off" spellCheck={false} maxLength={200} />
                </div>
                <Button variant="outline" icon={<Wand2 size={15} />} onClick={() => setResetPassword(generateStrongPassword())}>
                  Generate
                </Button>
                <CopyButton value={resetPassword} label="Copy" compact />
              </div>
            </Field>
            <p className="muted small">After resetting, tell the user their new password through a private channel. Passwords are stored only as bcrypt hashes and can never be viewed.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
