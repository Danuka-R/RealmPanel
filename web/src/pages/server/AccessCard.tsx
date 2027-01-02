import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Trash2, UserPlus, Users } from 'lucide-react';
import { api, errorMessage, type Server, type ServerAccessEntry, type ServerAccessResponse } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, Field, IconButton, LoadingBlock, Notice, useConfirm, useToast } from '../../ui';

/** Owner-only card for sharing a server with other panel users and changing their per-server role. */
export function ServerAccessCard({ server }: { server: Server }) {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<ServerAccessResponse>(() => api.get<ServerAccessResponse>(`/api/servers/${server.id}/access`), [server.id]);
  const data = res.data;
  const entries = useMemo(() => data?.access ?? data?.entries ?? [], [data]);
  const roles = data?.roles ?? [];
  const candidates = useMemo(() => (data?.users ?? []).filter((u) => !u.hasAccess && !u.isOwner), [data]);
  const [selectedUser, setSelectedUser] = useState('');
  const [selectedRole, setSelectedRole] = useState('moderator');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (roles.length > 0 && !roles.some((r) => r.key === selectedRole)) {
      setSelectedRole(roles[0]!.key);
    }
  }, [roles, selectedRole]);

  useEffect(() => {
    if (candidates.length > 0 && !candidates.some((u) => u.id === selectedUser)) {
      setSelectedUser(candidates[0]!.id);
    }
    if (candidates.length === 0) setSelectedUser('');
  }, [candidates, selectedUser]);

  const addAccess = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedUser || !selectedRole || adding) return;
    setAdding(true);
    try {
      await api.post(`/api/servers/${server.id}/access`, { userId: selectedUser, role: selectedRole });
      const target = candidates.find((u) => u.id === selectedUser);
      toast.success(`${target?.username ?? 'User'} now has ${roles.find((r) => r.key === selectedRole)?.name ?? selectedRole} access`);
      setSelectedUser('');
      await res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const changeRole = async (entry: ServerAccessEntry, role: string) => {
    if (role === entry.role || busy) return;
    setBusy(entry.userId);
    try {
      await api.patch(`/api/servers/${server.id}/access/${entry.userId}`, { role });
      toast.success(`${entry.username} is now ${roles.find((r) => r.key === role)?.name ?? role} on this server`);
      await res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const removeAccess = async (entry: ServerAccessEntry) => {
    const ok = await confirm({
      title: `Remove ${entry.username}'s access?`,
      message: `${entry.username} will lose access to “${server.name}” immediately, including its console, files and settings.`,
      confirmLabel: 'Remove access',
      danger: true,
    });
    if (!ok) return;
    setBusy(entry.userId);
    try {
      await api.delete(`/api/servers/${server.id}/access/${entry.userId}`);
      toast.success(`Removed ${entry.username}'s access`);
      await res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Users size={18} /> Access
        </h2>
        <p className="card-subtitle">
          Share this server with another panel user. Shared servers appear in their My Servers list with the role you choose, and the backend limits them to that role&apos;s permissions.
          Only the server owner can manage access.
        </p>
      </div>
      <div className="card-body stack">
        {res.error && !data && (
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error}
          </Notice>
        )}
        {res.loading && !data ? (
          <LoadingBlock label="Loading server access…" />
        ) : entries.length > 0 ? (
          <div className="user-list">
            {entries.map((entry) => (
              <div key={entry.userId} className="user-row">
                <span className="avatar" aria-hidden="true">
                  {entry.username.slice(0, 1).toUpperCase()}
                </span>
                <div className="user-info">
                  <div className="user-title-line">
                    <span className="user-name">{entry.username}</span>
                    {entry.isOwner ? (
                      <Badge tone="amber">Owner</Badge>
                    ) : (
                      <Badge tone="slate">{entry.roleLabel}</Badge>
                    )}
                  </div>
                  <div className="muted small user-meta">
                    <span>{entry.isOwner ? 'Server owner — cannot be removed' : `Shared access · ${entry.permissions.length} permissions`}</span>
                  </div>
                </div>
                <div className="user-actions">
                  {entry.isOwner ? null : (
                    <>
                      <label className="sr-only" htmlFor={`server-access-role-${entry.userId}`}>
                        Access role for {entry.username}
                      </label>
                      <select
                        id={`server-access-role-${entry.userId}`}
                        className="select select-sm"
                        value={entry.role}
                        disabled={busy === entry.userId}
                        onChange={(e) => void changeRole(entry, e.target.value)}
                      >
                        {!roles.some((r) => r.key === entry.role) && <option value={entry.role}>{entry.roleLabel}</option>}
                        {roles.map((r) => (
                          <option key={r.key} value={r.key}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      <IconButton
                        label={`Remove ${entry.username}'s access`}
                        className="icon-btn-danger"
                        disabled={busy === entry.userId}
                        onClick={() => void removeAccess(entry)}
                      >
                        <Trash2 size={16} />
                      </IconButton>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {data && roles.length > 0 && (
          candidates.length > 0 ? (
            <form className="row wrap" onSubmit={(e) => void addAccess(e)}>
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <Field label="Panel user" htmlFor="server-access-user">
                  <select id="server-access-user" className="select" value={selectedUser} onChange={(e) => setSelectedUser(e.target.value)} disabled={adding}>
                    {!candidates.some((u) => u.id === selectedUser) && <option value="">Choose a user…</option>}
                    {candidates.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.username} ({u.roleLabel})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <Field label="Role on this server" htmlFor="server-access-new-role">
                  <select id="server-access-new-role" className="select" value={selectedRole} onChange={(e) => setSelectedRole(e.target.value)} disabled={adding}>
                    {roles.map((r) => (
                      <option key={r.key} value={r.key}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div style={{ alignSelf: 'flex-end' }}>
                <Button type="submit" loading={adding} disabled={!selectedUser || !selectedRole} icon={<UserPlus size={16} />}>
                  Share server
                </Button>
              </div>
            </form>
          ) : (
            <Notice kind="info">Every panel user already has access to this server. Add a new user from Admin → Users to share it with someone else.</Notice>
          )
        )}
      </div>
    </section>
  );
}
