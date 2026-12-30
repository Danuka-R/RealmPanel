import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  CalendarClock,
  Cloud,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Download,
  HardDrive,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { api, downloadFile, errorMessage, type Backup, type BackupList, type Server } from '../../api';
import { useAuth } from '../../auth';
import { useResource, useTicker } from '../../hooks';
import { Badge, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, Toggle, useConfirm, useToast } from '../../ui';
import { formatBytes, formatDateTime, timeAgo } from '../../format';

const KIND_META: Record<Backup['kind'], { label: string; tone: 'teal' | 'blue' | 'amber' | 'slate'; help: string }> = {
  world: { label: 'World', tone: 'teal', help: 'World folders only' },
  full: { label: 'Full', tone: 'blue', help: 'Everything on the server' },
  pre_change: { label: 'Pre-change', tone: 'amber', help: 'Automatic backup before a version change' },
  auto: { label: 'Scheduled', tone: 'slate', help: 'Automatic daily backup' },
};

type DeleteTarget = 'local' | 'drive' | 'both';

export function BackupsTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canBackupSettings = can('server.properties');
  useTicker(30000);

  const res = useResource<BackupList>(() => api.get<BackupList>(`/api/servers/${server.id}/backups`), [server.id], { intervalMs: 8000 });
  const backups = useMemo(() => res.data?.backups ?? [], [res.data]);
  const driveConnected = res.data?.driveConnected ?? false;

  const [createOpen, setCreateOpen] = useState<false | 'world' | 'full'>(false);
  const [createKind, setCreateKind] = useState<'world' | 'full'>('world');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ backup: Backup; target: DeleteTarget } | null>(null);

  // Auto backup settings
  const [autoEnabled, setAutoEnabled] = useState(server.autoBackupEnabled);
  const [autoTime, setAutoTime] = useState(server.autoBackupTime);
  const [autoRetention, setAutoRetention] = useState(String(server.autoBackupRetention));
  const [savingAuto, setSavingAuto] = useState(false);

  // Drive settings
  const [driveEnabled, setDriveEnabled] = useState(server.driveBackupEnabled);
  const [driveRetention, setDriveRetention] = useState(String(server.driveRetention));
  const [savingDrive, setSavingDrive] = useState(false);

  // Backup encryption (AES-256-GCM, key derived from the panel's data key)
  const [encryptEnabled, setEncryptEnabled] = useState(server.encryptBackups ?? false);
  const [savingEncrypt, setSavingEncrypt] = useState(false);

  useEffect(() => {
    setAutoEnabled(server.autoBackupEnabled);
    setAutoTime(server.autoBackupTime);
    setAutoRetention(String(server.autoBackupRetention));
    setDriveEnabled(server.driveBackupEnabled);
    setDriveRetention(String(server.driveRetention));
    setEncryptEnabled(server.encryptBackups ?? false);
  }, [server.id, server.autoBackupEnabled, server.autoBackupTime, server.autoBackupRetention, server.driveBackupEnabled, server.driveRetention, server.encryptBackups]);

  const patchServer = async (patch: Record<string, unknown>): Promise<boolean> => {
    try {
      const r = await api.patch<{ server: Server }>(`/api/servers/${server.id}`, patch);
      onServerChange(r.server);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    }
  };

  const patchBackup = (updated: Backup | null) => {
    if (!updated) return;
    res.setData((cur) => (cur ? { ...cur, backups: cur.backups.map((b) => (b.id === updated.id ? updated : b)) } : cur));
  };

  const openCreate = (kind: 'world' | 'full') => {
    setCreateKind(kind);
    setNote('');
    setCreateOpen(kind);
  };

  const doCreate = async () => {
    if (!createOpen || creating) return;
    setCreating(true);
    try {
      const r = await api.post<{ backup: Backup }>(`/api/servers/${server.id}/backups`, { kind: createKind, note: note.trim() || undefined });
      toast.success(`Backup created: ${r.backup.filename}${r.backup.hasDrive ? ' (saved to Google Drive too)' : ''}`);
      setCreateOpen(false);
      setNote('');
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const restore = async (b: Backup, fromDrive = false) => {
    const isWorld = b.kind === 'world';
    const ok = await confirm({
      title: `Restore “${b.filename}”?`,
      message: (
        <>
          <p>
            {isWorld
              ? 'Your current world folders will be replaced with the world from this backup. Plugins, mods, server jars and settings stay as they are.'
              : 'All server files (world, plugins/mods, configs and jar) will be replaced with this backup. Panel-internal files are kept.'}
          </p>
          <p className="muted small">The server is stopped right now, so it is safe to restore. This cannot be undone — create a backup of the current state first if you are unsure.</p>
        </>
      ),
      confirmLabel: fromDrive ? 'Download & restore' : 'Restore backup',
      danger: true,
    });
    if (!ok) return;
    setBusyId(b.id);
    try {
      if (fromDrive) {
        const r = await api.post<{ ok: boolean; backup: Backup }>(`/api/servers/${server.id}/backups/${b.id}/restore-drive`);
        patchBackup(r.backup);
        toast.success(`Restored ${b.filename} from Google Drive`);
      } else {
        await api.post(`/api/servers/${server.id}/backups/${b.id}/restore`);
        toast.success(`Restored ${b.filename}`);
      }
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const download = async (b: Backup) => {
    setBusyId(b.id);
    try {
      await downloadFile(`/api/servers/${server.id}/backups/${b.id}/download`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const uploadToDrive = async (b: Backup) => {
    setBusyId(b.id);
    try {
      const r = await api.post<{ backup: Backup }>(`/api/servers/${server.id}/backups/${b.id}/drive`);
      patchBackup(r.backup);
      toast.success(`${b.filename} was uploaded to Google Drive`);
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const askDelete = async (b: Backup) => {
    if (b.hasLocal && b.hasDrive) {
      setDeleteTarget({ backup: b, target: 'both' });
      return;
    }
    const where = b.hasLocal ? 'local backup' : 'Google Drive copy';
    const ok = await confirm({
      title: `Delete ${where}?`,
      message: <>“{b.filename}” ({formatBytes(b.hasLocal ? b.size : b.drive_size)}) will be permanently deleted {b.hasLocal ? 'from this panel' : 'from Google Drive'}. This cannot be undone.</>,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await performDelete(b, b.hasLocal && !b.hasDrive ? 'local' : 'drive');
  };

  const performDelete = async (b: Backup, target: DeleteTarget) => {
    setBusyId(b.id);
    try {
      await api.delete(`/api/servers/${server.id}/backups/${b.id}`, { target });
      toast.success(target === 'both' ? 'Backup deleted from the panel and Google Drive' : target === 'drive' ? 'Google Drive copy deleted' : 'Local backup deleted');
      setDeleteTarget(null);
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const saveAuto = async () => {
    const retention = Number(autoRetention);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(autoTime)) {
      toast.error('Backup time must be HH:MM (24-hour), for example 04:00.');
      return;
    }
    if (!Number.isInteger(retention) || retention < 1 || retention > 100) {
      toast.error('Keep between 1 and 100 automatic backups.');
      return;
    }
    setSavingAuto(true);
    const ok = await patchServer({ autoBackupEnabled: autoEnabled, autoBackupTime: autoTime, autoBackupRetention: retention });
    setSavingAuto(false);
    if (ok) toast.success('Automatic backup settings saved');
  };

  const saveEncryption = async () => {
    setSavingEncrypt(true);
    try {
      const r = await api.put<{ ok: boolean; encryptBackups: boolean }>(`/api/servers/${server.id}/backups/encryption`, { enabled: encryptEnabled });
      onServerChange({ ...server, encryptBackups: r.encryptBackups });
      toast.success(
        r.encryptBackups
          ? 'Backup encryption is on. New backups are stored encrypted; downloading and restoring decrypts them automatically.'
          : 'Backup encryption is off. New backups are saved as normal zip files.',
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingEncrypt(false);
    }
  };

  const saveDrive = async () => {
    const retention = Number(driveRetention);
    if (!Number.isInteger(retention) || retention < 1 || retention > 100) {
      toast.error('Keep between 1 and 100 Google Drive backups.');
      return;
    }
    if (driveEnabled && !driveConnected) {
      toast.error('Google Drive is not connected. Ask an administrator to connect it first.');
      return;
    }
    setSavingDrive(true);
    const ok = await patchServer({ driveBackupEnabled: driveEnabled, driveRetention: retention });
    setSavingDrive(false);
    if (ok) toast.success('Google Drive backup settings saved');
  };

  const running = server.status.state === 'online' || server.status.state === 'starting' || server.status.state === 'stopping';
  const autoDirty = autoEnabled !== server.autoBackupEnabled || autoTime !== server.autoBackupTime || Number(autoRetention) !== server.autoBackupRetention;
  const driveDirty = driveEnabled !== server.driveBackupEnabled || Number(driveRetention) !== server.driveRetention;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Archive size={18} /> Backups
              {backups.length > 0 && <Badge tone="slate">{backups.length} saved</Badge>}
            </h2>
            <p className="card-subtitle">Create restore points before risky changes. Backups are stored as zip files on the VPS and can also be uploaded to Google Drive.</p>
          </div>
          <div className="row wrap">
            <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && res.data !== null}>
              Refresh
            </Button>
            <Button variant="outline" icon={<HardDrive size={16} />} onClick={() => openCreate('world')}>
              Backup world
            </Button>
            <Button icon={<Archive size={16} />} onClick={() => openCreate('full')}>
              Full backup
            </Button>
          </div>
        </div>

        <div className="card-body stack">
          {running && (
            <Notice kind="info">
              The server is running. You can create backups at any time. To <strong>restore</strong> a backup, stop the server first so the world files are not in use.
            </Notice>
          )}
          {res.error && !res.data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {res.loading && !res.data ? (
            <LoadingBlock label="Loading backups…" />
          ) : backups.length === 0 && !res.error ? (
            <EmptyState
              icon={<History size={30} />}
              title="No backups yet"
              text="Create a world backup to save your buildings and progress, or a full backup to save the entire server including plugins, mods and settings."
              action={
                <div className="row wrap">
                  <Button onClick={() => openCreate('world')} icon={<HardDrive size={16} />}>
                    Backup world
                  </Button>
                  <Button variant="outline" onClick={() => openCreate('full')} icon={<Archive size={16} />}>
                    Full backup
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="backup-list">
              {backups.map((b) => {
                const meta = KIND_META[b.kind];
                const busy = busyId === b.id;
                return (
                  <div key={b.id} className="backup-row">
                    <div className="backup-main">
                      <div className="backup-title-line">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <span className="backup-filename mono">{b.filename}</span>
                      </div>
                      <div className="backup-meta muted small">
                        <span>{formatDateTime(b.created_at)}</span>
                        {b.hasLocal && <span>· {formatBytes(b.size)} on this VPS</span>}
                        {b.hasDrive && <span>· {formatBytes(b.drive_size ?? b.size)} on Google Drive</span>}
                        {b.note && <span>· “{b.note}”</span>}
                      </div>
                      <div className="backup-storage">
                        {b.hasLocal ? (
                          <Badge tone="slate">
                            <HardDrive size={11} /> On this VPS
                          </Badge>
                        ) : (
                          <Badge tone="slate">Not stored locally</Badge>
                        )}
                        {b.hasDrive && (
                          <Badge tone="teal">
                            <Cloud size={11} /> Google Drive
                          </Badge>
                        )}
                        {b.isEncrypted && (
                          <Badge tone="blue">
                            <Lock size={11} /> Encrypted
                          </Badge>
                        )}
                        {!b.hasLocal && !b.hasDrive && <Badge tone="red">No copies left</Badge>}
                      </div>
                    </div>
                    <div className="backup-actions">
                      {b.hasLocal && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<RotateCcw size={14} />}
                          disabled={running || busyId !== null}
                          title={running ? 'Stop the server before restoring a backup' : 'Restore this backup'}
                          loading={busy && !b.hasDrive}
                          onClick={() => void restore(b, false)}
                        >
                          Restore
                        </Button>
                      )}
                      {!b.hasLocal && b.hasDrive && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<CloudDownload size={14} />}
                          disabled={running || busyId !== null}
                          title={running ? 'Stop the server before restoring a backup' : 'Download from Google Drive and restore'}
                          loading={busy}
                          onClick={() => void restore(b, true)}
                        >
                          Restore from Drive
                        </Button>
                      )}
                      {b.hasLocal && (
                        <IconButton label={`Download ${b.filename}`} onClick={() => void download(b)} disabled={busyId !== null}>
                          <Download size={16} />
                        </IconButton>
                      )}
                      {b.hasLocal && !b.hasDrive && driveConnected && (
                        <IconButton label="Upload to Google Drive" onClick={() => void uploadToDrive(b)} disabled={busyId !== null}>
                          <CloudUpload size={16} />
                        </IconButton>
                      )}
                      <IconButton label={`Delete ${b.filename}`} className="icon-btn-danger" onClick={() => void askDelete(b)} disabled={busyId !== null}>
                        <Trash2 size={16} />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="muted small">
            <History size={13} /> Automatic and pre-change backups are pruned to their retention limit. Manual backups are never removed automatically. World backups keep plugins, mods and settings when restored; full backups replace everything.
          </p>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Lock size={18} /> Backup encryption
            {server.encryptBackups ? <Badge tone="green">On</Badge> : <Badge tone="slate">Off</Badge>}
          </h2>
          <p className="card-subtitle">
            When encryption is on, every new backup is encrypted (AES-256-GCM) before it is written to disk or uploaded to Google Drive. Downloading and restoring through RealmPanel
            decrypts it automatically, so the buttons work exactly the same. Older unencrypted backups stay readable.
          </p>
        </div>
        <div className="card-body stack">
          <div className="row wrap">
            <Toggle checked={encryptEnabled} onChange={setEncryptEnabled} label="Encrypt new backups" />
            <span>{encryptEnabled ? 'New backups will be encrypted' : 'New backups are stored as plain zip files'}</span>
          </div>
          <div className="row wrap">
            <Button loading={savingEncrypt} disabled={encryptEnabled === Boolean(server.encryptBackups)} onClick={() => void saveEncryption()} icon={<Lock size={15} />}>
              Save encryption setting
            </Button>
          </div>
          <p className="muted small">
            The encryption key is kept with the panel&apos;s data folder. If you copy an encrypted backup off the VPS, you can only open it again through RealmPanel with the same data
            key.
          </p>
        </div>
      </section>

      {canBackupSettings ? (
      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <CalendarClock size={18} /> Automatic backups
            </h2>
            <p className="card-subtitle">A scheduled backup runs every day at the time you choose (VPS local time) and saves the whole server.</p>
          </div>
          <div className="card-body stack">
            <div className="toggle-line">
              <Toggle checked={autoEnabled} onChange={setAutoEnabled} label="Enable automatic daily backups" />
              <span>{autoEnabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <div className="form-grid">
              <Field label="Time of day" htmlFor="auto-time" hint="24-hour clock, VPS timezone.">
                <input id="auto-time" type="time" className="input" value={autoTime} onChange={(e) => setAutoTime(e.target.value)} disabled={!autoEnabled} />
              </Field>
              <Field label="Keep last" htmlFor="auto-retention" hint="Older automatic backups are deleted. 1–100.">
                <div className="input-unit">
                  <input id="auto-retention" className="input" inputMode="numeric" value={autoRetention} onChange={(e) => setAutoRetention(e.target.value.replace(/[^\d]/g, ''))} maxLength={3} disabled={!autoEnabled} />
                  <span className="unit">backups</span>
                </div>
              </Field>
            </div>
            <div className="muted small">
              {server.autoBackupEnabled && server.nextAutoBackupAt ? (
                <>
                  Next automatic backup: <strong>{timeAgo(server.nextAutoBackupAt)}</strong> ({formatDateTime(server.nextAutoBackupAt)})
                </>
              ) : (
                'Automatic backups are currently off.'
              )}
            </div>
            <div className="row">
              <Button onClick={() => void saveAuto()} loading={savingAuto} disabled={!autoDirty}>
                Save automatic backups
              </Button>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Cloud size={18} /> Google Drive
              {driveConnected ? <Badge tone="teal">Connected</Badge> : <Badge tone="slate">Not connected</Badge>}
            </h2>
            <p className="card-subtitle">Keep an extra copy of your backups in Google Drive, in a folder called “RealmPanel Backups”.</p>
          </div>
          <div className="card-body stack">
            {!driveConnected && (
              <Notice kind="info">
                <CloudOff size={14} /> Google Drive is not connected. Ask a panel administrator to connect it in <strong>Admin Panel → Panel Settings → Google Drive</strong>.
              </Notice>
            )}
            <div className="toggle-line">
              <Toggle
                checked={driveEnabled && driveConnected}
                disabled={!driveConnected}
                onChange={(next) => {
                  setDriveEnabled(next);
                }}
                label="Upload new backups to Google Drive"
              />
              <span>{!driveConnected ? 'Connect Google Drive first' : driveEnabled ? 'New backups are uploaded automatically' : 'Off — you can still upload single backups with the cloud button'}</span>
            </div>
            <Field label="Keep last on Google Drive" htmlFor="drive-retention" hint="Older Drive copies are deleted automatically. Local backups are not affected. 1–100.">
              <div className="input-unit input-unit-narrow">
                <input id="drive-retention" className="input" inputMode="numeric" value={driveRetention} onChange={(e) => setDriveRetention(e.target.value.replace(/[^\d]/g, ''))} maxLength={3} disabled={!driveConnected} />
                <span className="unit">backups</span>
              </div>
            </Field>
            <div className="row">
              <Button onClick={() => void saveDrive()} loading={savingDrive} disabled={!driveDirty || !driveConnected}>
                Save Google Drive settings
              </Button>
            </div>
          </div>
        </section>
      </div>
      ) : (
        <Notice kind="info">
          Automatic backup and Google Drive schedules can only be changed by a role with the “Change server properties” permission. You can still create, download, restore and
          delete backups here.
        </Notice>
      )}

      {/* Create backup modal */}
      {createOpen && (
        <Modal
          title={createKind === 'world' ? 'Backup world' : 'Full backup'}
          onClose={() => !creating && setCreateOpen(false)}
          busy={creating}
          footer={
            <>
              <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
                Cancel
              </Button>
              <Button onClick={() => void doCreate()} loading={creating} icon={<Archive size={15} />}>
                {creating ? 'Creating backup…' : 'Create backup'}
              </Button>
            </>
          }
        >
          <div className="stack">
            <div className="choice-cards" role="radiogroup" aria-label="Backup type">
              <button type="button" role="radio" aria-checked={createKind === 'world'} className={`choice-card ${createKind === 'world' ? 'selected' : ''}`} onClick={() => setCreateKind('world')} disabled={creating}>
                <HardDrive size={20} />
                <span>
                  <strong>World only</strong>
                  <span className="muted small">Saves your worlds (world, nether, end, mod dimensions). Smaller and faster. Plugins, mods and settings are not included.</span>
                </span>
              </button>
              <button type="button" role="radio" aria-checked={createKind === 'full'} className={`choice-card ${createKind === 'full' ? 'selected' : ''}`} onClick={() => setCreateKind('full')} disabled={creating}>
                <Archive size={20} />
                <span>
                  <strong>Full server</strong>
                  <span className="muted small">Saves everything: worlds, plugins/mods, configs and the server jar. Best before updating or moving servers.</span>
                </span>
              </button>
            </div>
            <Field label="Note (optional)" htmlFor="backup-note" hint="e.g. “Before adding new mods”. Shown in the backup list.">
              <input id="backup-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="What is this backup for?" data-autofocus />
            </Field>
            {server.driveBackupEnabled && driveConnected && <Notice kind="info">Google Drive backup is enabled for this server, so the new backup will be uploaded there automatically.</Notice>}
            {running && <Notice kind="info">The server is running. The backup will be created from the files on disk; for the most consistent world backup you can stop the server first.</Notice>}
          </div>
        </Modal>
      )}

      {/* Delete options modal */}
      {deleteTarget && (
        <Modal
          title={`Delete “${deleteTarget.backup.filename}”`}
          onClose={() => !busyId && setDeleteTarget(null)}
          busy={busyId === deleteTarget.backup.id}
          footer={
            <>
              <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={busyId !== null}>
                Cancel
              </Button>
              <Button variant="danger" loading={busyId === deleteTarget.backup.id} onClick={() => void performDelete(deleteTarget.backup, deleteTarget.target)} icon={<Trash2 size={15} />}>
                Delete {deleteTarget.target === 'both' ? 'both copies' : deleteTarget.target === 'drive' ? 'Drive copy' : 'local backup'}
              </Button>
            </>
          }
        >
          <div className="stack">
            <p className="muted">This backup exists in two places. Choose what to delete. Deleting cannot be undone.</p>
            <div className="choice-cards" role="radiogroup" aria-label="What to delete">
              <button type="button" role="radio" aria-checked={deleteTarget.target === 'both'} className={`choice-card ${deleteTarget.target === 'both' ? 'selected' : ''}`} onClick={() => setDeleteTarget({ ...deleteTarget, target: 'both' })}>
                <Trash2 size={18} />
                <span>
                  <strong>Both copies</strong>
                  <span className="muted small">Remove the backup from this VPS and from Google Drive.</span>
                </span>
              </button>
              <button type="button" role="radio" aria-checked={deleteTarget.target === 'local'} className={`choice-card ${deleteTarget.target === 'local' ? 'selected' : ''}`} onClick={() => setDeleteTarget({ ...deleteTarget, target: 'local' })}>
                <HardDrive size={18} />
                <span>
                  <strong>Local copy only</strong>
                  <span className="muted small">Free space on the VPS. The Google Drive copy stays available for restore and download.</span>
                </span>
              </button>
              <button type="button" role="radio" aria-checked={deleteTarget.target === 'drive'} className={`choice-card ${deleteTarget.target === 'drive' ? 'selected' : ''}`} onClick={() => setDeleteTarget({ ...deleteTarget, target: 'drive' })}>
                <Cloud size={18} />
                <span>
                  <strong>Google Drive copy only</strong>
                  <span className="muted small">Remove the Drive copy. The local backup stays on this VPS.</span>
                </span>
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
