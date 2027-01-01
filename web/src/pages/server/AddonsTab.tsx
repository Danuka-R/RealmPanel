import { useRef, useState } from 'react';
import {
  ArrowUpCircle,
  CircleAlert,
  CircleCheck,
  History,
  PackagePlus,
  PackageSearch,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  api,
  errorMessage,
  type Addon,
  type AddonBundle,
  type AddonBundleInstallResult,
  type AddonHistoryEntry,
  type AddonList,
  type AddonSafetyResponse,
  type Server,
} from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, IconButton, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';
import { formatDateTime, timeAgo } from '../../format';
import { ModrinthBrowser, ProjectIcon } from './ModrinthBrowser';

export function AddonsTab({ server }: { server: Server }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canInstall = can('server.addons.install');
  const canRemove = can('server.addons.remove');
  const canToggle = can('server.addons.toggle');
  const canUpdate = can('server.addons.update');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bundleBusy, setBundleBusy] = useState<string | null>(null);
  const [bundleResult, setBundleResult] = useState<AddonBundleInstallResult | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const kind = server.addonKind;
  const res = useResource<AddonList>(() => api.get<AddonList>(`/api/servers/${server.id}/addons`, { checkUpdates: 1 }), [server.id], { enabled: kind !== null });
  const bundlesRes = useResource<{ bundles: AddonBundle[] }>(() => api.get<{ bundles: AddonBundle[] }>(`/api/servers/${server.id}/addons/bundles`), [server.id], {
    enabled: kind !== null,
  });
  const safetyRes = useResource<AddonSafetyResponse>(() => api.get<AddonSafetyResponse>(`/api/servers/${server.id}/addons/safety`), [server.id], {
    enabled: kind !== null,
  });
  const historyRes = useResource<{ history: AddonHistoryEntry[] }>(() => api.get<{ history: AddonHistoryEntry[] }>(`/api/servers/${server.id}/addons/history`), [server.id], {
    enabled: kind !== null,
  });

  const addons = res.data?.addons ?? [];
  const folder = res.data?.folder ?? (kind === 'mod' ? 'mods' : 'plugins');
  const updates = addons.filter((a) => a.updateAvailable).length;
  const bundles = bundlesRes.data?.bundles ?? [];
  const safety = safetyRes.data?.addons ?? [];
  const history = historyRes.data?.history ?? [];

  const replaceAddon = (updated: Addon) => {
    res.setData((cur) => (cur ? { ...cur, addons: cur.addons.map((a) => (a.id === updated.id ? updated : a)) } : cur));
  };

  if (!kind) {
    return (
      <div className="card">
        <EmptyState
          icon={<Puzzle size={32} />}
          title="Plugins and mods are not supported for this server type"
          text={`${server.typeLabel} runs the plain server jar, so it cannot load plugins or mods. Create a Paper or Purpur server for plugins, or a Fabric, Forge or NeoForge server for mods.`}
        />
      </div>
    );
  }

  const refreshAll = () => {
    void res.reload({ quiet: true });
    void safetyRes.reload({ quiet: true });
    void historyRes.reload({ quiet: true });
    void bundlesRes.reload({ quiet: true });
  };

  const browse = () => setBrowserOpen(true);

  const installBundle = async (bundle: AddonBundle) => {
    const ok = await confirm({
      title: `Install ${bundle.name}?`,
      message: (
        <>
          <p>
            RealmPanel will download and install {bundle.projects.map((p) => p.title).join(' + ')} into the <code>{folder}/</code> folder.
          </p>
          {bundle.ports.length > 0 && (
            <p className="muted small">
              This add-on needs port{bundle.ports.length === 1 ? '' : 's'} {bundle.ports.map((p) => `${p.port}/${p.protocol}`).join(', ')}. RealmPanel publishes the port
              automatically; on a VPS you may also need to allow it in the firewall.
            </p>
          )}
        </>
      ),
      confirmLabel: 'Install add-on',
    });
    if (!ok) return;
    setBundleBusy(bundle.id);
    setBundleResult(null);
    try {
      const r = await api.post<AddonBundleInstallResult>(`/api/servers/${server.id}/addons/bundles/${encodeURIComponent(bundle.id)}/install`);
      setBundleResult(r);
      const installed = r.projects.filter((p) => p.status === 'installed').length;
      toast.success(
        r.notice ??
          (installed > 0
            ? `${bundle.name} installed (${installed} new file${installed === 1 ? '' : 's'}).${r.restartRequired ? ' Restart the server to load it.' : ''}`
            : `${bundle.name} is already installed.`),
      );
      refreshAll();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBundleBusy(null);
    }
  };

  const toggleAddon = async (addon: Addon, nextEnabled: boolean) => {
    setBusyId(addon.id);
    try {
      const r = await api.post<{ addon: Addon; notice?: string; restarted?: boolean }>(`/api/servers/${server.id}/addons/${addon.id}/toggle`, { enabled: nextEnabled });
      replaceAddon(r.addon);
      toast.success(r.notice ?? `${addonLabel(addon)} ${nextEnabled ? 'enabled' : 'disabled'}. Restart the server to apply.`);
      void historyRes.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const updateAddon = async (addon: Addon) => {
    setBusyId(addon.id);
    try {
      const r = await api.post<{ addon: Addon; notice?: string; restarted?: boolean }>(`/api/servers/${server.id}/addons/${addon.id}/update`);
      replaceAddon(r.addon);
      toast.success(r.notice ?? `Updated ${addonLabel(addon)} to version ${r.addon.version_number ?? 'latest'}. Restart the server to apply.`);
      void safetyRes.reload({ quiet: true });
      void historyRes.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const deleteAddon = async (addon: Addon) => {
    const ok = await confirm({
      title: `Delete ${addonLabel(addon)}?`,
      message: <>The file <code>{addon.filename}</code> will be removed from the <code>{folder}/</code> folder. This cannot be undone.</>,
      confirmLabel: 'Delete file',
      danger: true,
    });
    if (!ok) return;
    setBusyId(addon.id);
    try {
      const r = await api.delete<{ ok: boolean; notice?: string; restarted?: boolean }>(`/api/servers/${server.id}/addons/${addon.id}`);
      res.setData((cur) => (cur ? { ...cur, addons: cur.addons.filter((a) => a.id !== addon.id) } : cur));
      toast.success(r.notice ? `Deleted ${addon.filename}. ${r.notice}` : `Deleted ${addon.filename}`);
      refreshAll();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const upload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      const r = await api.form<AddonList & { uploaded: string }>(`/api/servers/${server.id}/addons/upload`, fd);
      res.setData(r);
      toast.success(`Uploaded ${r.uploaded} to ${folder}/. Restart the server to load it.`);
      refreshAll();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const noun = kind === 'mod' ? 'mod' : 'plugin';
  const canWriteAnything = canInstall || canRemove || canToggle || canUpdate;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Puzzle size={18} /> {kind === 'mod' ? 'Mods' : 'Plugins'}
              {addons.length > 0 && <Badge tone="slate">{addons.length} installed</Badge>}
              {updates > 0 && (
                <Badge tone="amber">
                  {updates} update{updates === 1 ? '' : 's'}
                </Badge>
              )}
            </h2>
            <p className="card-subtitle">
              Files in this server&apos;s <code>{folder}/</code> folder. Disable a {noun} by renaming it to <code>.jar.disabled</code> — nothing is deleted.
            </p>
          </div>
          <div className="row wrap">
            {canInstall && (
              <>
                <Button variant="outline" size="sm" icon={<Upload size={15} />} loading={uploading} onClick={() => uploadRef.current?.click()}>
                  Upload {noun}
                </Button>
                <input ref={uploadRef} type="file" accept=".jar,.zip" className="sr-only" onChange={(e) => void upload(e.target.files)} aria-label={`Upload ${noun} file`} />
              </>
            )}
            <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={refreshAll} loading={res.loading && res.data !== null}>
              Refresh
            </Button>
            {res.data?.supportsModrinth !== false && (
              <Button size="sm" variant={canInstall ? 'primary' : 'outline'} icon={<PackageSearch size={15} />} onClick={browse}>
                Browse Modrinth
              </Button>
            )}
          </div>
        </div>

        <div className="card-body stack">
          {!canWriteAnything && (
            <Notice kind="info">
              Your role can see the installed {noun}s but cannot install, remove, enable, disable or update them. Ask the server owner if you need changes.
            </Notice>
          )}
          {server.status.state === 'online' && addons.length > 0 && (
            <Notice kind="info">The server is running. Restart it after enabling, disabling, updating or installing {kind === 'mod' ? 'mods' : 'plugins'} so the changes take effect.</Notice>
          )}

          {res.error && !res.data && (
            <Notice
              kind="error"
              action={
                <Button size="sm" variant="outline" onClick={() => void res.reload()}>
                  Try again
                </Button>
              }
            >
              {res.error}
            </Notice>
          )}

          {res.loading && !res.data ? (
            <LoadingBlock label={`Loading installed ${folder}…`} />
          ) : addons.length === 0 && !res.error ? (
            <EmptyState
              icon={<Puzzle size={30} />}
              title={`No ${kind === 'mod' ? 'mods' : 'plugins'} installed yet`}
              text={
                kind === 'mod'
                  ? `Search Modrinth for mods that work with ${server.typeLabel} ${server.mcVersion}, or upload a .jar file yourself.`
                  : `Search Modrinth for plugins that work with ${server.typeLabel} ${server.mcVersion}, or upload a .jar file yourself.`
              }
              action={
                res.data?.supportsModrinth !== false || canInstall ? (
                  <div className="row wrap">
                    {canInstall && (
                      <Button variant="outline" onClick={() => uploadRef.current?.click()} loading={uploading} icon={<Upload size={15} />}>
                        Upload {noun} file
                      </Button>
                    )}
                    {res.data?.supportsModrinth !== false && (
                      <Button onClick={browse} icon={<PackageSearch size={15} />}>
                        Browse Modrinth
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
            />
          ) : (
            <div className="addon-list">
              {addons.map((addon) => {
                const label = addonLabel(addon);
                const busy = busyId === addon.id;
                const enabled = addon.enabled === 1;
                return (
                  <div key={addon.id} className={`addon-row ${enabled ? '' : 'addon-disabled'}`}>
                    <ProjectIcon src={addon.project_icon} title={label} size={42} />
                    <div className="addon-info">
                      <div className="addon-title-line">
                        <span className="addon-title">{label}</span>
                        <Badge tone={addon.source === 'modrinth' ? 'teal' : 'slate'}>{addon.source === 'modrinth' ? 'Modrinth' : 'Manual upload'}</Badge>
                        {addon.version_number && <Badge tone="slate">v{addon.version_number}</Badge>}
                        {!enabled && <Badge tone="amber">Disabled</Badge>}
                        {addon.updateAvailable && (
                          <Badge tone="green">
                            <ArrowUpCircle size={11} /> Update: {addon.latestVersionNumber ?? 'newer version'}
                          </Badge>
                        )}
                        {!addon.filePresent && <Badge tone="red">File missing</Badge>}
                      </div>
                      <div className="addon-file muted small mono">{addon.filename}</div>
                      <div className="addon-meta muted small">
                        Installed {formatDateTime(addon.installed_at)}
                        {addon.version_date ? ` · version from ${formatDateTime(addon.version_date)}` : ''}
                      </div>
                    </div>
                    <div className="addon-actions">
                      {canUpdate && addon.updateAvailable && addon.filePresent && (
                        <Button size="sm" loading={busy} disabled={busyId !== null} onClick={() => void updateAddon(addon)} icon={<ArrowUpCircle size={14} />}>
                          Update
                        </Button>
                      )}
                      {canToggle ? (
                        <span className="addon-toggle" title={enabled ? `Disable (rename to .disabled)` : 'Enable'}>
                          <Toggle
                            checked={enabled}
                            onChange={(next) => void toggleAddon(addon, next)}
                            disabled={busyId !== null || !addon.filePresent}
                            label={`${enabled ? 'Disable' : 'Enable'} ${label}`}
                          />
                        </span>
                      ) : (
                        <Badge tone={enabled ? 'green' : 'slate'}>{enabled ? 'Enabled' : 'Disabled'}</Badge>
                      )}
                      {canRemove && (
                        <IconButton label={`Delete ${label}`} className="icon-btn-danger" disabled={busyId !== null} onClick={() => void deleteAddon(addon)}>
                          <Trash2 size={16} />
                        </IconButton>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------ one-click add-ons */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <PackagePlus size={18} /> One-click add-ons
            {!canInstall && <Badge tone="slate">View only for your role</Badge>}
          </h2>
          <p className="card-subtitle">
            Popular {noun} sets installed together with one click. RealmPanel picks the right version for {server.typeLabel} {server.mcVersion}, installs any required
            dependencies and publishes the ports the add-on needs.
          </p>
        </div>
        <div className="card-body stack">
          {bundleResult && (
            <Notice kind="success">
              <div className="stack" style={{ gap: 6 }}>
                <strong>{bundleResult.notice ?? 'Add-on install finished.'}</strong>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {bundleResult.projects.map((p) => (
                    <li key={p.projectId}>
                      {p.title}: {p.status === 'already_installed' ? `already installed${p.version ? ` (v${p.version})` : ''}` : `installed${p.version ? ` v${p.version}` : ''}`}
                    </li>
                  ))}
                </ul>
                {bundleResult.ports.length > 0 && (
                  <span className="small">
                    Ports: {bundleResult.ports.map((p) => `${p.port}/${p.protocol} — ${p.note}`).join('; ')}
                  </span>
                )}
                {bundleResult.restartRequired && <span className="small">Restart the server so the new {noun}s load and the ports are published.</span>}
              </div>
            </Notice>
          )}
          {bundlesRes.error && !bundlesRes.data && <Notice kind="error">{bundlesRes.error}</Notice>}
          {bundlesRes.loading && !bundlesRes.data ? (
            <LoadingBlock label="Loading add-ons…" />
          ) : bundles.length === 0 && !bundlesRes.error ? (
            <p className="muted small">No one-click add-ons are available.</p>
          ) : (
            <div className="list-rows">
              {bundles.map((b) => {
                const busy = bundleBusy === b.id;
                return (
                  <div key={b.id} className="list-row">
                    <div className="user-info grow">
                      <div className="user-title-line">
                        <span className="user-name">{b.name}</span>
                        {b.installedAll ? <Badge tone="green">Installed</Badge> : null}
                        {!b.supported && <Badge tone="amber">Not supported on {server.typeLabel}</Badge>}
                        {b.ports.map((p) => (
                          <Badge key={`${p.port}-${p.protocol}`} tone="teal">
                            {p.port}/{p.protocol}
                          </Badge>
                        ))}
                      </div>
                      <div className="user-meta small">{b.description}</div>
                      <div className="user-meta muted small">
                        Includes:{' '}
                        {b.projects
                          .map((p) => `${p.title}${p.installed ? ` ✓${p.versionNumber ? ` v${p.versionNumber}` : ''}` : ''}`)
                          .join(' · ')}
                      </div>
                      {b.ports.length > 0 && (
                        <div className="user-meta muted small">
                          Ports: {b.ports.map((p) => `${p.port}/${p.protocol} (${p.note})`).join(', ')}
                        </div>
                      )}
                    </div>
                    <div className="user-actions">
                      {b.installedAll ? (
                        <Button size="sm" variant="outline" disabled icon={<CircleCheck size={14} />}>
                          Already installed
                        </Button>
                      ) : canInstall ? (
                        <Button
                          size="sm"
                          loading={busy}
                          disabled={!b.supported || bundleBusy !== null || server.installState === 'installing'}
                          onClick={() => void installBundle(b)}
                          title={!b.supported ? `${b.name} is not available for ${server.typeLabel} servers` : 'Install all files in this add-on'}
                        >
                          {busy ? 'Installing…' : 'Install'}
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled title="Your role cannot install plugins or mods">
                          Install (not allowed)
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="muted small">
            <CircleAlert size={13} /> On a VPS with the RealmPanel firewall turned on, allow the new port (for example UDP 19132 for Geyser) in the firewall rules.
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------------ plugin safety */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <ShieldCheck size={18} /> Plugin safety check
              {safety.some((s) => s.warnings.some((w) => w.level === 'high')) && <Badge tone="red">Needs attention</Badge>}
              {safety.length > 0 && !safety.some((s) => s.warnings.some((w) => w.level === 'high')) && <Badge tone="green">No serious warnings</Badge>}
            </h2>
            <p className="card-subtitle">
              Checks every installed {noun}: compares the file with the SHA-512 checksum saved at install time (to spot tampering), reads <code>plugin.yml</code> /{' '}
              <code>fabric.mod.json</code> / <code>mods.toml</code>, and lists declared permissions that are allowed by default or suspicious warnings.
            </p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={safetyRes.loading && safetyRes.data !== undefined} onClick={() => void safetyRes.reload()}>
            Re-check
          </Button>
        </div>
        <div className="card-body stack">
          {safetyRes.error && !safetyRes.data && <Notice kind="error">{safetyRes.error}</Notice>}
          {safetyRes.loading && !safetyRes.data ? (
            <LoadingBlock label="Checking installed files…" />
          ) : safety.length === 0 && !safetyRes.error ? (
            <p className="muted small">Nothing to check yet — install a {noun} first.</p>
          ) : (
            <div className="list-rows">
              {safety.map((entry) => (
                <div key={entry.id} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <span className="user-name">{entry.projectTitle || entry.filename}</span>
                      {!entry.exists ? (
                        <Badge tone="red">File missing</Badge>
                      ) : entry.verified === true ? (
                        <Badge tone="green">
                          <CircleCheck size={11} /> Checksum OK
                        </Badge>
                      ) : entry.verified === false ? (
                        <Badge tone="red">
                          <CircleAlert size={11} /> File changed!
                        </Badge>
                      ) : (
                        <Badge tone="slate">Not tracked</Badge>
                      )}
                      {entry.enabled ? <Badge tone="green">Enabled</Badge> : <Badge tone="slate">Disabled</Badge>}
                      {entry.versionNumber && <Badge tone="slate">v{entry.versionNumber}</Badge>}
                      {entry.source === 'manual' && <Badge tone="amber">Manual upload</Badge>}
                    </div>
                    <div className="user-meta muted small mono">{entry.filename}</div>
                    <div className="user-meta muted small">
                      {entry.declaredName ? `Declared: ${entry.declaredName}${entry.declaredVersion ? ` v${entry.declaredVersion}` : ''}` : 'No plugin metadata found in the file'}
                      {entry.permissionCount > 0 ? ` · ${entry.permissionCount} permission${entry.permissionCount === 1 ? '' : 's'} declared` : ''}
                      {entry.defaultTruePermissions.length > 0 ? ` · ${entry.defaultTruePermissions.length} allowed by default` : ''}
                    </div>
                    {entry.defaultTruePermissions.length > 0 && (
                      <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                        {entry.defaultTruePermissions.slice(0, 12).map((p) => (
                          <span key={p} className="tag mono" title="Permission granted to everyone by default">
                            {p}
                          </span>
                        ))}
                        {entry.defaultTruePermissions.length > 12 && <span className="muted small">+{entry.defaultTruePermissions.length - 12} more</span>}
                      </div>
                    )}
                    {entry.warnings.length > 0 && (
                      <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                        {entry.warnings.map((w, i) => (
                          <div key={i} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                            <Badge tone={w.level === 'high' ? 'red' : w.level === 'medium' ? 'amber' : 'slate'}>{w.level}</Badge>
                            <span className="small">{w.message}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="muted small">
            <CircleAlert size={13} /> A manual upload shows “Not tracked” because RealmPanel has no published checksum to compare it with. “File changed” means the file on disk
            no longer matches what was installed — replace it or reinstall it from Modrinth.
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------------ history */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <History size={18} /> Install &amp; change history
              {history.length > 0 && <Badge tone="slate">{history.length}</Badge>}
            </h2>
            <p className="card-subtitle">Every {noun} install, update, enable/disable and delete, with who did it and when.</p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={historyRes.loading && historyRes.data !== undefined} onClick={() => void historyRes.reload()}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {historyRes.error && !historyRes.data && <Notice kind="error">{historyRes.error}</Notice>}
          {historyRes.loading && !historyRes.data ? (
            <LoadingBlock label="Loading history…" />
          ) : history.length === 0 && !historyRes.error ? (
            <p className="muted small">No history yet.</p>
          ) : (
            <div className="list-rows">
              {history.map((h) => (
                <div key={h.id} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <Badge tone={/remove|delete|uninstall/i.test(h.action) ? 'red' : /install|update/i.test(h.action) ? 'green' : 'slate'}>{h.action.replace(/^addon\./, '').replace(/_/g, ' ')}</Badge>
                      <span className="user-name">{h.project_title || h.filename}</span>
                      {h.version_number && <Badge tone="slate">v{h.version_number}</Badge>}
                      {h.verified === 1 && <Badge tone="green">Checksum OK</Badge>}
                      {h.verified === 0 && <Badge tone="red">Bad checksum</Badge>}
                    </div>
                    <div className="user-meta muted small">
                      <span className="mono">{h.filename}</span>
                      {h.actor ? ` · by ${h.actor}` : ''}
                      {h.sha512 ? ` · sha512 ${h.sha512.slice(0, 12)}…` : ''}
                    </div>
                  </div>
                  <span className="muted small nowrap" title={formatDateTime(h.created_at)}>
                    {timeAgo(h.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {browserOpen && (
        <ModrinthBrowser
          server={server}
          onClose={() => setBrowserOpen(false)}
          onInstalled={(next) => {
            res.setData((cur) => ({
              kind,
              folder,
              supportsModrinth: cur?.supportsModrinth ?? true,
              driveConnected: cur?.driveConnected,
              addons: next,
            }));
            void safetyRes.reload({ quiet: true });
            void historyRes.reload({ quiet: true });
            void bundlesRes.reload({ quiet: true });
          }}
        />
      )}
    </div>
  );
}

function addonLabel(addon: Addon): string {
  return addon.project_title || addon.filename.replace(/\.(jar|zip)(\.disabled)?$/i, '');
}
