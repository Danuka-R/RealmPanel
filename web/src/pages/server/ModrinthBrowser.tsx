import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CircleAlert, CircleCheck, Download, ExternalLink, PackageSearch, Search, Sparkles } from 'lucide-react';
import { api, errorMessage, type Addon, type ResolvedAddon, type ResolveResult, type SearchHit, type SearchResult, type Server } from '../../api';
import { useAuth } from '../../auth';
import { Badge, Button, EmptyState, LoadingBlock, Modal, Notice, Spinner, Toggle, useToast } from '../../ui';
import { formatBytes, formatNumber, timeAgo } from '../../format';

export function ProjectIcon({ src, title, size = 44 }: { src: string | null | undefined; title: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const dim = { width: size, height: size };
  if (!src || failed) {
    return (
      <span className="project-icon project-icon-fallback" style={dim} aria-hidden="true">
        {(title || '?').slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return <img className="project-icon" style={dim} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

function ResolvedRow({ addon, main = false }: { addon: ResolvedAddon; main?: boolean }) {
  return (
    <div className={`resolved-row ${main ? 'resolved-main' : ''}`}>
      <ProjectIcon src={addon.iconUrl} title={addon.title} size={38} />
      <div className="resolved-info">
        <div className="resolved-title">
          {addon.title} {main ? <Badge tone="teal">Selected</Badge> : <Badge tone="blue">Required dependency</Badge>}
        </div>
        <div className="muted small">{addon.description}</div>
        <div className="muted small mono break-all">
          {addon.filename} · {formatBytes(addon.size)} · version {addon.versionNumber}
        </div>
      </div>
    </div>
  );
}

/**
 * Which Modrinth page a hit lives on (/plugin/<slug> or /mod/<slug>). Modrinth sets project_type to "mod"
 * for every project nowadays and lists the real kinds in all_project_types.
 */
function modrinthPageType(hit: Pick<SearchHit, 'all_project_types' | 'project_type'>, serverProjectType: string): string {
  const types = (hit.all_project_types ?? []).filter((t) => t === 'plugin' || t === 'mod');
  if (types.length === 1) return types[0]!;
  if (!hit.all_project_types?.length && (hit.project_type === 'plugin' || hit.project_type === 'mod')) return hit.project_type;
  return serverProjectType === 'mod' ? 'mod' : 'plugin';
}

export function ModrinthBrowser({ server, onInstalled, onClose }: { server: Server; onInstalled: (addons: Addon[]) => void; onClose: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const canInstall = can('server.addons.install');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [showIncompatible, setShowIncompatible] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ folder: string; mcVersion: string; projectType: string } | null>(null);

  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolveResult | null>(null);
  const [resolvedTitle, setResolvedTitle] = useState('');
  const [installing, setInstalling] = useState(false);

  const seqRef = useRef(0);
  const PAGE = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const runSearch = useCallback(
    async (offset: number, append: boolean) => {
      const mySeq = ++seqRef.current;
      if (append) setLoadingMore(true);
      else setBusy(true);
      setSearchError(null);
      try {
        const res = await api.get<SearchResult>(`/api/servers/${server.id}/modrinth/search`, {
          query: debounced,
          offset,
          limit: PAGE,
          showIncompatible: showIncompatible ? 1 : 0,
        });
        if (mySeq !== seqRef.current) return;
        setMeta({ folder: res.folder, mcVersion: res.mcVersion, projectType: res.projectType });
        setTotal(res.total);
        setHits((cur) => {
          if (!append) return res.hits;
          const seen = new Set(cur.map((h) => h.project_id));
          return cur.concat(res.hits.filter((h) => !seen.has(h.project_id)));
        });
      } catch (err) {
        if (mySeq === seqRef.current) setSearchError(errorMessage(err));
      } finally {
        if (mySeq === seqRef.current) {
          setBusy(false);
          setLoadingMore(false);
        }
      }
    },
    [server.id, debounced, showIncompatible],
  );

  useEffect(() => {
    setHits([]);
    setTotal(0);
    void runSearch(0, false);
  }, [runSearch]);

  const startInstall = async (hit: SearchHit) => {
    if (resolvingId) return;
    setResolvingId(hit.project_id);
    try {
      const res = await api.post<{ resolved: ResolveResult }>(`/api/servers/${server.id}/modrinth/resolve`, { projectId: hit.project_id });
      setResolvedTitle(hit.title);
      setResolved(res.resolved);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setResolvingId(null);
    }
  };

  const confirmInstall = async () => {
    if (!resolved || installing) return;
    setInstalling(true);
    try {
      const res = await api.post<{ installed: Addon[]; resolved: ResolveResult; addons: Addon[]; notice?: string; restarted?: boolean }>(`/api/servers/${server.id}/modrinth/install`, { projectId: resolved.main.projectId });
      const count = res.installed.length;
      toast.success(res.notice ?? (count === 1 ? `Installed ${res.resolved.main.title}` : `Installed ${res.resolved.main.title} and ${count - 1} dependency file(s)`));
      onInstalled(res.addons);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setInstalling(false);
    }
  };

  const folderLabel = meta?.folder === 'mods' ? 'mods' : 'plugins';
  const installCount = resolved ? 1 + resolved.dependencies.length : 0;

  const footer = resolved ? (
    <>
      <Button variant="outline" onClick={() => setResolved(null)} disabled={installing} icon={<ArrowLeft size={15} />}>
        Back to results
      </Button>
      {canInstall ? (
        <Button onClick={() => void confirmInstall()} loading={installing} icon={<Download size={15} />}>
          {installing ? 'Installing…' : `Install ${installCount} file${installCount === 1 ? '' : 's'}`}
        </Button>
      ) : (
        <Button disabled icon={<Download size={15} />} title="Your role cannot install plugins or mods">
          Install (not allowed for your role)
        </Button>
      )}
    </>
  ) : (
    <>
      <span className="muted small">
        {meta ? `Showing ${meta.projectType}s compatible with ${meta.mcVersion} (${folderLabel}/ folder)` : 'Powered by Modrinth — no API key needed'}
      </span>
      <Button variant="outline" onClick={onClose}>
        Close
      </Button>
    </>
  );

  return (
    <Modal
      title={
        <span className="row">
          <PackageSearch size={19} /> {resolved ? `Install “${resolvedTitle}”` : `Browse Modrinth ${meta?.projectType === 'mod' ? 'mods' : 'plugins'}`}
        </span>
      }
      size="xl"
      onClose={onClose}
      busy={installing}
      footer={footer}
    >
      {resolved ? (
        <div className="stack">
          {!canInstall && (
            <Notice kind="warning">Your role can browse Modrinth but cannot install plugins or mods. Ask the server owner to install it, or to give your role the “Install plugins & mods” permission.</Notice>
          )}
          <Notice kind="info">
            Review what will be downloaded to the <code>{resolved.folder}/</code> folder before installing. {server.name} should be restarted after installing so the new files load.
          </Notice>

          <ResolvedRow addon={resolved.main} main />

          {resolved.dependencies.length > 0 && (
            <div className="resolved-group">
              <h3 className="resolved-heading">
                Required dependencies <Badge tone="blue">{resolved.dependencies.length}</Badge>
              </h3>
              <p className="muted small">These will be installed automatically because “{resolved.main.title}” needs them.</p>
              {resolved.dependencies.map((d) => (
                <ResolvedRow key={d.projectId} addon={d} />
              ))}
            </div>
          )}

          {resolved.alreadyInstalled.length > 0 && (
            <div className="resolved-group">
              <h3 className="resolved-heading">
                <CircleCheck size={15} /> Already installed
              </h3>
              {resolved.alreadyInstalled.map((d) => (
                <div key={d.projectId} className="resolved-row resolved-ok">
                  <CircleCheck size={17} />
                  <span>
                    {d.title} <span className="muted small">is already on this server and will be kept as it is.</span>
                  </span>
                </div>
              ))}
            </div>
          )}

          {resolved.missing.length > 0 && (
            <Notice kind="error">
              <strong>Missing required dependencies:</strong>{' '}
              {resolved.missing.map((m) => m.title || m.projectId).join(', ')}. No compatible version was found for this server. You can still install “{resolved.main.title}”, but it may not work until you install those dependencies manually.
            </Notice>
          )}

          {resolved.dependencies.length === 0 && (
            <p className="muted small">No extra dependencies are needed — only the selected file will be downloaded.</p>
          )}
        </div>
      ) : (
        <div className="stack">
          <div className="modrinth-toolbar">
            <div className="search-box grow">
              <Search size={16} aria-hidden="true" />
              <input
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${meta?.projectType === 'mod' ? 'mods' : 'plugins'}, e.g. ${meta?.projectType === 'mod' ? 'sodium, lithium, jei' : 'luckperms, essentialsx, vault'}`}
                aria-label="Search Modrinth"
                maxLength={100}
                data-autofocus
              />
            </div>
            <label className="inline-toggle">
              <Toggle checked={showIncompatible} onChange={setShowIncompatible} label="Show incompatible projects" />
              <span>Show incompatible</span>
            </label>
          </div>

          {searchError && (
            <Notice
              kind="error"
              action={
                <Button size="sm" variant="outline" onClick={() => void runSearch(0, false)}>
                  Retry
                </Button>
              }
            >
              {searchError}
            </Notice>
          )}

          {busy && hits.length === 0 ? (
            <LoadingBlock label="Searching Modrinth…" />
          ) : hits.length === 0 && !searchError && !busy ? (
            <EmptyState icon={<PackageSearch size={30} />} title="No projects found" text={showIncompatible ? 'Try a different search or clear the search box.' : 'Try a different search, or turn on “Show incompatible” to see projects that may not support this server version yet.'} />
          ) : (
            <>
              <div className="modrinth-list" aria-busy={busy}>
                {hits.map((hit) => {
                  const incompatible = !hit.compatible;
                  return (
                    <div key={hit.project_id} className={`modrinth-hit ${incompatible ? 'incompatible' : ''}`}>
                      <ProjectIcon src={hit.icon_url} title={hit.title} size={46} />
                      <div className="modrinth-hit-info">
                        <div className="modrinth-hit-title">
                          <span className="hit-title">{hit.title}</span>
                          {hit.author && <span className="muted small">by {hit.author}</span>}
                          {hit.installed && <Badge tone="green">Installed</Badge>}
                          {incompatible && (
                            <Badge tone="amber">
                              <CircleAlert size={11} /> Incompatible with {server.typeLabel} {server.mcVersion}
                            </Badge>
                          )}
                        </div>
                        <p className="modrinth-hit-desc">{hit.description}</p>
                        <div className="modrinth-hit-meta muted small">
                          <span>
                            <Download size={12} /> {formatNumber(hit.downloads)} downloads
                          </span>
                          {hit.categories.slice(0, 4).map((c) => (
                            <span key={c} className="tag">
                              {c}
                            </span>
                          ))}
                          {hit.date_modified && <span>Updated {timeAgo(hit.date_modified)}</span>}
                        </div>
                      </div>
                      <div className="modrinth-hit-actions">
                        <Button
                          size="sm"
                          variant={hit.installed ? 'outline' : 'primary'}
                          disabled={incompatible || resolvingId !== null || !canInstall}
                          loading={resolvingId === hit.project_id}
                          onClick={() => void startInstall(hit)}
                          title={
                            !canInstall
                              ? 'Your role cannot install plugins or mods'
                              : incompatible
                                ? `Not available for ${server.typeLabel} ${server.mcVersion}`
                                : 'Review and install'
                          }
                        >
                          {!canInstall ? 'View' : hit.installed ? 'Reinstall / update' : 'Install'}
                        </Button>
                        <a
                          className="icon-btn"
                          href={`https://modrinth.com/${modrinthPageType(hit, meta?.projectType === 'mod' ? 'mod' : 'plugin')}/${hit.slug}`}
                          target="_blank"
                          rel="noreferrer noopener"
                          aria-label={`Open ${hit.title} on Modrinth`}
                          title="Open project page on Modrinth"
                        >
                          <ExternalLink size={15} />
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="modrinth-foot">
                <span className="muted small">
                  {hits.length} of {formatNumber(total)} result{total === 1 ? '' : 's'}
                  {busy && <Spinner size={12} />}
                </span>
                {hits.length < total && (
                  <Button variant="outline" size="sm" loading={loadingMore} onClick={() => void runSearch(hits.length, true)}>
                    Load more
                  </Button>
                )}
              </div>
              <p className="muted small modrinth-note">
                <Sparkles size={13} /> Only versions made for {server.typeLabel} {server.mcVersion} are shown. Turn on “Show incompatible” to see everything on Modrinth — incompatible projects are greyed out and cannot be installed by mistake.
              </p>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
