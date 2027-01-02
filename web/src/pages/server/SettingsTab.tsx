import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Copy, Info, Pencil, Save, Server as ServerIcon, Trash2 } from 'lucide-react';
import { api, errorMessage, type Server } from '../../api';
import { useCan } from '../../auth';
import { Button, Field, Modal, Notice, useToast } from '../../ui';
import { formatDateTime, formatMb } from '../../format';
import { ServerAccessCard } from './AccessCard';

export function ServerSettingsTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const can = useCan();
  const canRename = can('server.properties');
  const canDelete = can('server.delete');
  const canClone = can('server.clone');
  const [name, setName] = useState(server.name);
  const [savingName, setSavingName] = useState(false);
  const [touched, setTouched] = useState(false);

  // ---- clone
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneName, setCloneName] = useState('');
  const [clonePort, setClonePort] = useState('');
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setName(server.name);
  }, [server.name]);

  const trimmed = name.trim();
  const nameError = !trimmed ? 'Server name is required' : trimmed.length > 60 ? 'Keep the name under 60 characters' : null;
  const dirty = trimmed !== server.name;

  const saveName = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (nameError || !dirty || savingName) return;
    setSavingName(true);
    try {
      const r = await api.patch<{ server: Server }>(`/api/servers/${server.id}`, { name: trimmed });
      onServerChange(r.server);
      toast.success('Server renamed');
      setTouched(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingName(false);
    }
  };

  const openDelete = () => {
    setDeleteText('');
    setDeleteError(null);
    setDeleteOpen(true);
  };

  const doDelete = async () => {
    if (deleting) return;
    if (deleteText.trim() !== server.name) {
      setDeleteError('Type the server name exactly as shown to confirm.');
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.delete(`/api/servers/${server.id}`);
      toast.success(`${server.name} was deleted`);
      navigate('/', { replace: true });
    } catch (err) {
      setDeleteError(errorMessage(err));
      setDeleting(false);
    }
  };

  const running = server.status.state === 'online' || server.status.state === 'starting' || server.status.state === 'stopping';

  const openClone = () => {
    setCloneName(`${server.name} copy`.slice(0, 60));
    setClonePort('');
    setCloneError(null);
    setCloneOpen(true);
  };

  const doClone = async (e: FormEvent) => {
    e.preventDefault();
    if (cloning) return;
    const n = cloneName.trim();
    const p = Number(clonePort);
    if (n.length < 1) {
      setCloneError('Enter a name for the new server.');
      return;
    }
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      setCloneError('Enter a port number between 1024 and 65535 that no other server uses.');
      return;
    }
    setCloning(true);
    setCloneError(null);
    try {
      const r = await api.post<{ server: Server }>(`/api/servers/${server.id}/clone`, { name: n, port: p });
      toast.success(`Cloned “${server.name}” into “${r.server.name}”. Start the copy when you are ready.`);
      setCloneOpen(false);
      navigate(`/servers/${r.server.id}`);
    } catch (err) {
      setCloneError(errorMessage(err));
    } finally {
      setCloning(false);
    }
  };

  return (
    <div className="stack">
      <div className="grid-2">
        {canRename && (
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Pencil size={18} /> Server name
              </h2>
              <p className="card-subtitle">Shown in the panel and in Discord-style container names. The port and files do not change.</p>
            </div>
            <form className="card-body stack" onSubmit={(e) => void saveName(e)} noValidate>
              <Field label="Server name" htmlFor="rename-server" error={touched ? nameError : null}>
                <input
                  id="rename-server"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  placeholder="e.g. Survival with friends"
                />
              </Field>
              <div className="row">
                <Button type="submit" loading={savingName} disabled={!dirty || Boolean(nameError)} icon={<Save size={15} />}>
                  Save name
                </Button>
                {dirty && (
                  <Button variant="outline" onClick={() => { setName(server.name); setTouched(false); }} disabled={savingName}>
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </section>
        )}

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ServerIcon size={18} /> Server details
            </h2>
          </div>
          <div className="card-body">
            <div className="kv-list">
              <div className="kv">
                <span className="kv-key">Software</span>
                <span className="kv-value">
                  {server.typeLabel} {server.versionLabel}
                  {server.loaderVersion ? ` (loader ${server.loaderVersion})` : ''}
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">Java runtime</span>
                <span className="kv-value">Java {server.javaVersion}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Port</span>
                <span className="kv-value mono">{server.port}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Memory limit</span>
                <span className="kv-value">{formatMb(server.ramMb)}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Max players</span>
                <span className="kv-value">{server.maxPlayers}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Created</span>
                <span className="kv-value">{formatDateTime(server.createdAt)}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Server ID</span>
                <span className="kv-value mono small break-all">{server.id}</span>
              </div>
            </div>
            <p className="muted small" style={{ marginTop: 12 }}>
              <Info size={13} /> To change the port, open the <strong>Properties</strong> tab and edit “Server port” while the server is stopped. Memory, port and world type are fixed when a server is created; create a new server to change them.
            </p>
          </div>
        </section>
      </div>

      {server.isOwner && <ServerAccessCard server={server} />}

      {canClone && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Copy size={18} /> Clone this server
            </h2>
            <p className="card-subtitle">
              Makes a full copy of this server (world, plugins/mods, configuration and settings) as a brand-new server on a different port. The original stays untouched. Stop the
              server before cloning so the files are copied safely.
            </p>
          </div>
          <div className="card-body danger-row">
            <div>
              <strong>Create a copy</strong>
              <p className="muted small">The copy gets its own folder, port and container. Backups and Google Drive links are not copied.</p>
              {running && <p className="muted small">Stop the server first — cloning while it is running is refused.</p>}
            </div>
            <Button variant="outline" icon={<Copy size={16} />} onClick={openClone}>
              Clone server
            </Button>
          </div>
        </section>
      )}

      {canDelete && (
        <section className="card card-danger-zone">
          <div className="card-header">
            <h2 className="card-title text-danger">
              <AlertTriangle size={18} /> Danger zone
            </h2>
            <p className="card-subtitle">Deleting a server cannot be undone.</p>
          </div>
          <div className="card-body danger-row">
            <div>
              <strong>Delete this server</strong>
              <p className="muted small">
                Stops and removes the server container, and permanently deletes the world, plugins/mods, configuration, all local backups and the Google Drive copies RealmPanel created for it. This cannot be undone.
              </p>
            </div>
            <Button variant="danger" icon={<Trash2 size={16} />} onClick={openDelete}>
              Delete server
            </Button>
          </div>
        </section>
      )}

      {cloneOpen && (
        <Modal
          title={`Clone “${server.name}”`}
          onClose={() => !cloning && setCloneOpen(false)}
          busy={cloning}
          icon={<Copy size={18} />}
          footer={
            <>
              <Button variant="outline" onClick={() => setCloneOpen(false)} disabled={cloning}>
                Cancel
              </Button>
              <Button type="submit" form="clone-form" loading={cloning}>
                Create copy
              </Button>
            </>
          }
        >
          <form id="clone-form" onSubmit={(e) => void doClone(e)} className="stack" noValidate>
            {cloneError && <Notice kind="error">{cloneError}</Notice>}
            {running && <Notice kind="warning">The server is running. Stop it first, then try again.</Notice>}
            <Field label="Name for the new server" htmlFor="clone-name">
              <input id="clone-name" className="input" value={cloneName} onChange={(e) => setCloneName(e.target.value)} maxLength={60} autoFocus />
            </Field>
            <Field label="Port for the new server" htmlFor="clone-port" hint={`${server.name} uses port ${server.port}. Every server needs its own port (1024–65535).`}>
              <input
                id="clone-port"
                className="input"
                type="number"
                min={1024}
                max={65535}
                value={clonePort}
                onChange={(e) => setClonePort(e.target.value)}
                placeholder={String(server.port + 1)}
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteOpen && (
        <Modal
          title={`Delete “${server.name}”?`}
          size="md"
          onClose={() => !deleting && setDeleteOpen(false)}
          busy={deleting}
          icon={<AlertTriangle size={19} className="text-danger" />}
          footer={
            <>
              <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={deleting}>
                Keep server
              </Button>
              <Button variant="danger" loading={deleting} disabled={deleteText.trim() !== server.name} onClick={() => void doDelete()} icon={<Trash2 size={15} />}>
                Permanently delete server
              </Button>
            </>
          }
        >
          <div className="stack">
            <Notice kind="warning">
              {running ? 'The server is running right now — it will be stopped first. ' : ''}
              Everything in this server&apos;s folder is deleted, including all local backups. Google Drive copies that RealmPanel uploaded for this server are removed too. Download anything you want to keep before continuing.
            </Notice>
            {deleteError && <Notice kind="error">{deleteError}</Notice>}
            <Field label={`Type “${server.name}” to confirm`} htmlFor="delete-confirm">
              <input
                id="delete-confirm"
                className="input"
                value={deleteText}
                onChange={(e) => { setDeleteText(e.target.value); setDeleteError(null); }}
                placeholder={server.name}
                autoComplete="off"
                spellCheck={false}
                data-autofocus
                onKeyDown={(e) => e.key === 'Enter' && deleteText.trim() === server.name && void doDelete()}
              />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
