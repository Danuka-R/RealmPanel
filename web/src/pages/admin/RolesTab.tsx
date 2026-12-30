import { useMemo, useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, UserCog } from 'lucide-react';
import { api, errorMessage, type PermissionEntry, type RoleView, type RolesResponse } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, useConfirm, useToast } from '../../ui';
import { formatDateTime } from '../../format';

interface Draft {
  id: string | null;
  name: string;
  description: string;
  permissions: string[];
}

function groupOf(perm: string): 'panel' | 'server' {
  return perm.startsWith('panel.') ? 'panel' : 'server';
}

export function RolesTab() {
  const { can, user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const canEdit = can('panel.roles');

  const res = useResource<RolesResponse>(() => api.get<RolesResponse>('/api/roles'), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const roles = res.data?.roles ?? [];
  const catalog = res.data?.catalog;
  const groups = useMemo(() => {
    const panel = catalog?.groups.panel ?? [];
    const server = catalog?.groups.server ?? [];
    return { panel, server };
  }, [catalog]);

  const openCreate = () => {
    setFormError(null);
    setDraft({ id: null, name: '', description: '', permissions: ['server.view'] });
  };

  const openEdit = (role: RoleView) => {
    setFormError(null);
    setDraft({ id: role.id, name: role.name, description: role.description ?? '', permissions: [...role.permissions] });
  };

  const togglePerm = (key: string) => {
    setDraft((d) => {
      if (!d) return d;
      return { ...d, permissions: d.permissions.includes(key) ? d.permissions.filter((p) => p !== key) : [...d.permissions, key] };
    });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;
    const name = draft.name.trim();
    if (name.length < 2) {
      setFormError('Role name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const body = { name, description: draft.description.trim() || null, permissions: draft.permissions };
      if (draft.id) {
        const r = await api.patch<{ role: RoleView }>(`/api/roles/${encodeURIComponent(draft.id)}`, body);
        res.setData((cur) => (cur ? { ...cur, roles: cur.roles.map((x) => (x.id === r.role.id ? r.role : x)) } : cur));
        toast.success(`Role "${r.role.name}" updated.`);
      } else {
        const r = await api.post<{ role: RoleView }>('/api/roles', body);
        res.setData((cur) => (cur ? { ...cur, roles: [...cur.roles, r.role] } : cur));
        toast.success(`Custom role "${r.role.name}" created.`);
      }
      setDraft(null);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (role: RoleView) => {
    const ok = await confirm({
      title: `Delete role "${role.name}"?`,
      message:
        role.userCount > 0
          ? `${role.userCount} user(s) still have this role. They will keep it until you assign another role, and it will no longer grant any permissions.`
          : 'This custom role will be removed. This cannot be undone.',
      confirmLabel: 'Delete role',
      danger: true,
    });
    if (!ok) return;
    setBusyId(role.id);
    try {
      await api.delete(`/api/roles/${encodeURIComponent(role.id)}`);
      res.setData((cur) => (cur ? { ...cur, roles: cur.roles.filter((x) => x.id !== role.id) } : cur));
      toast.success(`Deleted role "${role.name}"`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const labelFor = (key: string) => catalog?.labels[key] ?? key;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <UserCog size={18} /> Roles &amp; permissions
              {roles.length > 0 && <Badge tone="slate">{roles.length} roles</Badge>}
            </h2>
            <p className="card-subtitle">
              A role is a set of permissions. Built-in roles cover the usual jobs (Owner, Admin, Moderator, Helper, Viewer, Member). Create custom roles to
              give exactly the permissions you want. The backend checks every permission on every request.
            </p>
          </div>
          <div className="row wrap">
            <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && res.data !== null}>
              Refresh
            </Button>
            {canEdit && (
              <Button size="sm" icon={<Plus size={15} />} onClick={openCreate}>
                New custom role
              </Button>
            )}
          </div>
        </div>
        <div className="card-body stack">
          {!canEdit && (
            <Notice kind="info">You can view roles, but only a role with the &quot;Create and edit custom roles&quot; permission can change them.</Notice>
          )}
          {res.error && !res.data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {res.loading && !res.data ? (
            <LoadingBlock label="Loading roles…" />
          ) : roles.length === 0 && !res.error ? (
            <EmptyState icon={<UserCog size={30} />} title="No roles" text="No roles were found." />
          ) : (
            <div className="list-rows">
              {roles.map((role) => {
                const busy = busyId === role.id;
                const editable = !role.builtin && canEdit;
                return (
                  <div key={role.key} className="list-row">
                    <div className="user-info grow">
                      <div className="user-title-line">
                        <span className="user-name">{role.name}</span>
                        <Badge tone={role.builtin ? 'slate' : 'teal'}>{role.builtin ? 'Built-in' : 'Custom'}</Badge>
                        {role.panelAdmin && <Badge tone="amber">Panel admin</Badge>}
                        <Badge tone="blue">{role.permissions.length} permission{role.permissions.length === 1 ? '' : 's'}</Badge>
                        <Badge tone="slate">{role.userCount} user{role.userCount === 1 ? '' : 's'}</Badge>
                        {role.key === user?.role && <Badge tone="green">Your role</Badge>}
                      </div>
                      {role.description && <div className="user-meta muted small">{role.description}</div>}
                      <div className="user-meta muted small">
                        <code>{role.key}</code>
                        {!role.builtin && role.updatedAt ? ` · updated ${formatDateTime(role.updatedAt)}` : ''}
                      </div>
                      <details className="review-box" style={{ marginTop: 8 }}>
                        <summary className="muted small" style={{ cursor: 'pointer' }}>
                          Show {role.permissions.length} permission{role.permissions.length === 1 ? '' : 's'}
                        </summary>
                        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          {role.permissions.length === 0 ? (
                            <span className="muted small">No permissions — this role cannot do anything.</span>
                          ) : (
                            [...role.permissions]
                              .sort((a, b) => (groupOf(a) === groupOf(b) ? a.localeCompare(b) : groupOf(a) === 'panel' ? -1 : 1))
                              .map((p) => (
                                <span key={p} className={`tag ${groupOf(p) === 'panel' ? 'summary-chip' : ''}`} title={p}>
                                  {labelFor(p)}
                                </span>
                              ))
                          )}
                        </div>
                      </details>
                    </div>
                    {editable && (
                      <div className="user-actions">
                        <IconButton label={`Edit role ${role.name}`} disabled={busy} onClick={() => openEdit(role)}>
                          <Pencil size={15} />
                        </IconButton>
                        <IconButton label={`Delete role ${role.name}`} className="icon-btn-danger" disabled={busy} onClick={() => void remove(role)}>
                          <Trash2 size={15} />
                        </IconButton>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {draft && (
        <Modal
          title={draft.id ? 'Edit custom role' : 'New custom role'}
          onClose={() => !saving && setDraft(null)}
          size="lg"
          busy={saving}
          icon={<ShieldCheck size={18} />}
          footer={
            <>
              <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" form="role-form" loading={saving}>
                {draft.id ? 'Save role' : 'Create role'}
              </Button>
            </>
          }
        >
          <form id="role-form" onSubmit={(e) => void save(e)} className="stack" noValidate>
            {formError && <Notice kind="error">{formError}</Notice>}
            <Field label="Role name" htmlFor="role-name">
              <input
                id="role-name"
                className="input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="For example: Server Moderator"
                maxLength={40}
                autoFocus
              />
            </Field>
            <Field label="Description (optional)" htmlFor="role-desc">
              <input
                id="role-desc"
                className="input"
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="What is this role for?"
                maxLength={300}
              />
            </Field>

            <div className="row wrap" style={{ gap: 8 }}>
              <span className="muted small">
                Selected: <strong>{draft.permissions.length}</strong> of {groups.panel.length + groups.server.length} permissions
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDraft({ ...draft, permissions: [...groups.panel, ...groups.server].map((p) => p.key) })}
              >
                Select all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, permissions: [] })}>
                Clear all
              </Button>
            </div>

            <PermissionGroup title="Panel permissions (whole panel)" entries={groups.panel} selected={draft.permissions} onToggle={togglePerm} />
            <PermissionGroup title="Server permissions (own servers only)" entries={groups.server} selected={draft.permissions} onToggle={togglePerm} />
          </form>
        </Modal>
      )}
    </div>
  );
}

function PermissionGroup({
  title,
  entries,
  selected,
  onToggle,
}: {
  title: string;
  entries: PermissionEntry[];
  selected: string[];
  onToggle: (key: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="review-box stack">
      <div className="subheading">{title}</div>
      <div className="stack" style={{ gap: 6 }}>
        {entries.map((p) => {
          const on = selected.includes(p.key);
          return (
            <label key={p.key} className="toggle-line" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
              <input type="checkbox" checked={on} onChange={() => onToggle(p.key)} style={{ marginTop: 3 }} />
              <span className="grow">
                <span>{p.label}</span>
                <span className="muted small mono" style={{ marginLeft: 8 }}>
                  {p.key}
                </span>
              </span>
              {on && <Check size={15} className="text-icon" />}
            </label>
          );
        })}
      </div>
    </div>
  );
}
