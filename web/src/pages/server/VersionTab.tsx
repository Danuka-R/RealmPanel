import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Box, Check, CircleAlert, Coffee, Package, RefreshCw, Search, ShieldAlert, TriangleAlert, Wand2, Wrench } from 'lucide-react';
import { api, errorMessage, type DownloadableType, type Server, type VersionEntry, type VersionList } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';

const TYPES: Array<{ id: DownloadableType; label: string; tagline: string; icon: typeof Package }> = [
  { id: 'paper', label: 'Paper', tagline: 'Plugins · fast and stable', icon: Package },
  { id: 'vanilla', label: 'Vanilla', tagline: 'Official Mojang server', icon: Box },
  { id: 'purpur', label: 'Purpur', tagline: 'Plugins · extra tweaks', icon: Wand2 },
  { id: 'fabric', label: 'Fabric', tagline: 'Mods · lightweight loader', icon: Wrench },
  { id: 'forge', label: 'Forge', tagline: 'Mods · classic loader', icon: Wrench },
  { id: 'neoforge', label: 'NeoForge', tagline: 'Mods · modern loader', icon: Wrench },
];

function parseMcVersion(v: string): number[] | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/** Returns -1 if a is older than b, 1 if newer, 0 if equal, null if the versions cannot be compared (e.g. snapshots). */
export function compareMcVersions(a: string, b: string): number | null {
  const pa = parseMcVersion(a);
  const pb = parseMcVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]! ? -1 : 1;
  }
  return 0;
}

export function VersionTab({ server, onServerChange, onGoConsole }: { server: Server; onServerChange: (s: Server) => void; onGoConsole: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const isCustom = server.type === 'custom';
  const currentType = (isCustom ? 'paper' : server.type) as DownloadableType;

  const [type, setType] = useState<DownloadableType>(currentType);
  const [snapshots, setSnapshots] = useState(false);
  const [search, setSearch] = useState('');
  const [mcVersion, setMcVersion] = useState(isCustom ? '' : server.mcVersion);
  const [loaderVersion, setLoaderVersion] = useState(isCustom ? '' : server.loaderVersion ?? '');
  const [changing, setChanging] = useState(false);

  const versionsRes = useResource<VersionList>(
    () => api.get<VersionList>('/api/versions', { type, snapshots: snapshots ? 1 : 0 }),
    [type, snapshots],
    { enabled: !isCustom },
  );
  const versions = versionsRes.data?.versions ?? [];

  // Keep the selected version valid when the list (or the type) changes.
  useEffect(() => {
    const data = versionsRes.data;
    if (!data || data.type !== type) return;
    if (type !== currentType) {
      const latest = data.latest ?? data.versions[0]?.id ?? '';
      setMcVersion(latest);
      const entry = data.versions.find((v) => v.id === latest);
      setLoaderVersion(entry?.loaderVersions?.[0] ?? data.latestLoader ?? '');
    } else if (!data.versions.some((v) => v.id === mcVersion)) {
      // Current version no longer listed (e.g. snapshots toggled off): keep the text but do not clear it.
    }
  }, [versionsRes.data, type]);

  const chooseType = (next: DownloadableType) => {
    if (next === type) return;
    setType(next);
    setSearch('');
    setMcVersion('');
    setLoaderVersion('');
  };

  const supportsSnapshots = type !== 'purpur';
  const hasLoaderChoice = type === 'forge' || type === 'neoforge';
  const selectedEntry: VersionEntry | undefined = useMemo(() => versions.find((v) => v.id === mcVersion), [versions, mcVersion]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? versions.filter((v) => v.id.toLowerCase().includes(q)) : versions;
    return list.slice(0, 300);
  }, [versions, search]);

  const installing = server.installState === 'installing' || server.status.state === 'installing';
  const running = server.status.state === 'online' || server.status.state === 'starting' || server.status.state === 'stopping';
  const notReady = server.installState !== 'ready';

  const normalizedLoader = hasLoaderChoice ? loaderVersion : null;
  const sameTarget = type === server.type && mcVersion === server.mcVersion && (normalizedLoader ?? null) === (hasLoaderChoice ? server.loaderVersion ?? null : null);
  const cmp = useMemo(() => {
    if (!mcVersion || isCustom) return null;
    return compareMcVersions(mcVersion, server.mcVersion);
  }, [mcVersion, server.mcVersion, isCustom]);
  const isDowngrade = cmp === -1;
  const canSubmit = !isCustom && Boolean(mcVersion) && (!hasLoaderChoice || Boolean(loaderVersion)) && !sameTarget && !running && !notReady && !changing;

  const javaForTarget = selectedEntry?.java ?? (hasLoaderChoice ? 21 : null);

  const submit = async () => {
    if (!canSubmit || changing) return;
    const lines = (
      <>
        <p>
          RealmPanel will first create a forced <strong>full backup</strong> (type “Pre-change”) of the current server. Then it will replace only the server software with{' '}
          <strong>
            {TYPES.find((t) => t.id === type)?.label} {mcVersion}
            {normalizedLoader ? ` (loader ${normalizedLoader})` : ''}
          </strong>
          .
        </p>
        <p>Your worlds, plugins/mods and configuration files are kept. The server stays stopped and you can start it yourself when the installation finishes.</p>
        {isDowngrade && (
          <p className="confirm-warning">
            <TriangleAlert size={15} /> <strong>Downgrade warning:</strong> {server.mcVersion} → {mcVersion}. Worlds created on a newer Minecraft version can be damaged or refuse to load on an older one. If the server does not start or your world looks wrong, restore the automatic Pre-change backup from the Backups tab.
          </p>
        )}
      </>
    );
    const ok = await confirm({
      title: isDowngrade ? `Downgrade to ${mcVersion}?` : `Change to ${mcVersion}?`,
      message: lines,
      confirmLabel: isDowngrade ? 'Back up & downgrade' : 'Back up & change version',
      danger: isDowngrade,
    });
    if (!ok) return;
    setChanging(true);
    try {
      const r = await api.post<{ ok: boolean; server: Server }>(`/api/servers/${server.id}/change-version`, {
        type,
        mcVersion,
        loaderVersion: normalizedLoader,
      });
      onServerChange(r.server);
      toast.success('Backup created. Installing the new server version…');
      onGoConsole();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setChanging(false);
    }
  };

  if (isCustom) {
    return (
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ArrowRightLeft size={18} /> Change version
          </h2>
        </div>
        <div className="card-body stack">
          <Notice kind="info">
            This server runs a <strong>custom jar</strong> you uploaded, with Java {server.javaVersion}. RealmPanel cannot download a newer version for it. To move to a new version, create a new server with the new jar and restore a full backup of this server into it (Backups → Full backup → download, then upload the world files in the Files tab).
          </Notice>
          <div className="kv-list">
            <div className="kv">
              <span className="kv-key">Current software</span>
              <span className="kv-value">Custom JAR{server.mcVersion && server.mcVersion !== 'custom' ? ` (${server.mcVersion})` : ''}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Java runtime</span>
              <span className="kv-value">Java {server.javaVersion}</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ArrowRightLeft size={18} /> Change version or server type
          </h2>
          <p className="card-subtitle">Move to a newer Minecraft release, switch between Paper and Purpur, or change mod loader. A full backup is always made first.</p>
        </div>
        <div className="card-body stack">
          {running && (
            <Notice kind="warning">
              <strong>Stop the server first.</strong> The version can only be changed while the server is stopped, so nothing in the world is being written during the switch.
            </Notice>
          )}
          {installing && !running && (
            <Notice kind="info">
              <RefreshCw size={14} className="spin-slow" /> An installation is already running for this server. Wait for it to finish.
            </Notice>
          )}

          <div className="current-version-box">
            <div>
              <div className="muted small">Current software</div>
              <div className="current-version-value">
                <Badge tone="teal">{server.typeLabel}</Badge> {server.versionLabel}
                <Badge tone="slate">
                  <Coffee size={11} /> Java {server.javaVersion}
                </Badge>
              </div>
            </div>
            {server.previousVersion && (
              <div>
                <div className="muted small">Previous version</div>
                <div className="current-version-value">{server.previousVersion}</div>
              </div>
            )}
          </div>

          <div className="choice-cards choice-cards-3" role="radiogroup" aria-label="New server type">
            {TYPES.map((t) => {
              const Icon = t.icon;
              const selected = type === t.id;
              return (
                <button key={t.id} type="button" role="radio" aria-checked={selected} className={`choice-card choice-card-compact ${selected ? 'selected' : ''}`} onClick={() => chooseType(t.id)} disabled={changing}>
                  <Icon size={18} />
                  <span>
                    <strong>
                      {t.label} {selected && <Check size={13} />}
                    </strong>
                    <span className="muted small">{t.tagline}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="version-toolbar">
            <div className="search-box grow">
              <Search size={16} aria-hidden="true" />
              <input className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${type} versions, e.g. 1.21`} aria-label="Search versions" />
            </div>
            {supportsSnapshots && (
              <label className="inline-toggle">
                <Toggle checked={snapshots} onChange={setSnapshots} label="Show snapshots and pre-releases" />
                <span>Snapshots</span>
              </label>
            )}
            <Button variant="outline" size="sm" icon={<RefreshCw size={14} />} onClick={() => void versionsRes.reload()} loading={versionsRes.loading && versions.length > 0}>
              Refresh
            </Button>
          </div>

          {versionsRes.error && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void versionsRes.reload()}>Retry</Button>}>
              Could not load versions: {versionsRes.error}
            </Notice>
          )}

          {versionsRes.loading && versions.length === 0 ? (
            <LoadingBlock label="Fetching live version list…" />
          ) : (
            <div className="version-list version-list-tall" role="listbox" aria-label="Minecraft version">
              {filtered.length === 0 ? (
                <div className="version-empty muted">{versionsRes.loading ? 'Loading…' : `No versions match “${search}”.`}</div>
              ) : (
                filtered.map((v) => {
                  const selected = v.id === mcVersion;
                  const isCurrent = type === server.type && v.id === server.mcVersion;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`version-item ${selected ? 'selected' : ''}`}
                      onClick={() => {
                        setMcVersion(v.id);
                        setLoaderVersion(v.loaderVersions?.[0] ?? versionsRes.data?.latestLoader ?? '');
                      }}
                      disabled={changing}
                    >
                      <span className="version-item-main">
                        <span className="version-id">{v.id}</span>
                        {isCurrent && <Badge tone="slate">Current</Badge>}
                        {!v.stable && <Badge tone="amber">Snapshot</Badge>}
                      </span>
                      <span className="version-item-meta">
                        <Badge tone="slate">
                          <Coffee size={11} /> Java {v.java}
                        </Badge>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
          {versions.length > filtered.length && <p className="muted small">Showing the first {filtered.length} matches. Type in the search box to narrow the list.</p>}

          {hasLoaderChoice && mcVersion && (
            <div className="field">
              <label className="field-label" htmlFor="change-loader">
                {TYPES.find((t) => t.id === type)?.label} loader version
              </label>
              <select id="change-loader" className="select" value={loaderVersion} onChange={(e) => setLoaderVersion(e.target.value)}>
                {(selectedEntry?.loaderVersions ?? (loaderVersion ? [loaderVersion] : [])).map((l) => (
                  <option key={l} value={l}>
                    {l}
                    {l === selectedEntry?.loaderVersions?.[0] ? ' (newest)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {mcVersion && (
            <div className="review-box">
              <div className="review-row">
                <span className="muted">Target</span>
                <span>
                  {TYPES.find((t) => t.id === type)?.label} {mcVersion}
                  {hasLoaderChoice && loaderVersion ? ` · loader ${loaderVersion}` : ''}
                </span>
              </div>
              {javaForTarget !== null && (
                <div className="review-row">
                  <span className="muted">Java runtime</span>
                  <span>Java {javaForTarget} (switched automatically if needed)</span>
                </div>
              )}
              <div className="review-row">
                <span className="muted">What happens</span>
                <span>Forced full backup (“Pre-change”) → download new software → keep worlds, plugins/mods and settings</span>
              </div>
            </div>
          )}

          {isDowngrade && (
            <Notice kind="warning">
              <strong>This is a downgrade ({server.mcVersion} → {mcVersion}).</strong> Worlds made on a newer version may not load on an older one. RealmPanel creates a Pre-change backup first, so you can always restore the previous state from the Backups tab.
            </Notice>
          )}

          {type !== server.type && (
            <Notice kind="info">
              <ShieldAlert size={15} /> Switching type (for example Paper → Fabric) replaces the server jar and loader. Your worlds and settings stay, but plugins from a Paper server will not load on Fabric/Forge (and the other way around) — their files remain in the folder so nothing is lost.
            </Notice>
          )}

          <div className="row wrap">
            <Button onClick={() => void submit()} loading={changing} disabled={!canSubmit} icon={isDowngrade ? <TriangleAlert size={16} /> : <ArrowRightLeft size={16} />}>
              {sameTarget ? 'Already on this version' : running ? 'Stop the server to continue' : isDowngrade ? 'Back up & change version' : 'Back up & change version'}
            </Button>
            {!canSubmit && !running && !notReady && !changing && mcVersion && !sameTarget && hasLoaderChoice && !loaderVersion && (
              <span className="error-text">
                <CircleAlert size={14} /> Choose a loader version.
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
