import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  deleteAddon,
  errorMessage,
  getAddonSafety,
  installAddonBundle,
  listAddonBundles,
  listAddons,
  modrinthInstall,
  modrinthResolve,
  modrinthSearch,
  toggleAddon,
  updateAddonById,
  type Addon,
  type AddonBundle,
  type AddonBundleInstallResult,
  type AddonList,
  type AddonSafetyResponse,
  type ResolvedAddon,
  type ResolveResult,
  type SearchHit,
  type SearchResult,
} from '../../api';
import { Badge, Button, Card, EmptyState, ErrorView, LoadingView, Notice, SectionTitle, formatBytes, timeAgo, useToast } from '../../components/ui';
import { colors, radius, space } from '../../theme';

function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function IconBox({ url, size = 44 }: { url: string | null; size?: number }) {
  if (url) return <Image source={{ uri: url }} style={{ width: size, height: size, borderRadius: 11, backgroundColor: colors.surface2 }} />;
  return (
    <View style={{ width: size, height: size, borderRadius: 11, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name="extension-puzzle-outline" size={size * 0.5} color={colors.accent} />
    </View>
  );
}

function ResolveRow({ item, kind }: { item: ResolvedAddon; kind: 'main' | 'dep' }) {
  return (
    <View style={styles.resolveRow}>
      <IconBox url={item.iconUrl} size={38} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={styles.resolveTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Badge label={kind === 'main' ? 'You picked' : 'Required'} tone={kind === 'main' ? 'teal' : 'amber'} />
        </View>
        <Text style={styles.resolveMeta} numberOfLines={1}>
          v{item.versionNumber} · {formatBytes(item.size)} · {item.filename}
        </Text>
      </View>
    </View>
  );
}

export function AddonsTab({
  serverId,
  addonKind,
  can,
}: {
  serverId: string;
  addonKind: 'plugin' | 'mod' | null;
  can: (permission: string) => boolean;
}) {
  const toast = useToast();
  const canInstall = can('server.addons.install');
  const canRemove = can('server.addons.remove');
  const canToggle = can('server.addons.toggle');
  const canUpdate = can('server.addons.update');
  const canModify = canInstall || canRemove || canToggle || canUpdate;
  const [mode, setMode] = useState<'installed' | 'browse'>('installed');

  // Installed add-ons
  const [addonsData, setAddonsData] = useState<AddonList | null>(null);
  const [addonsError, setAddonsError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // One-click bundles + safety check
  const [bundles, setBundles] = useState<AddonBundle[] | null>(null);
  const [installingBundle, setInstallingBundle] = useState<string | null>(null);
  const [bundleResult, setBundleResult] = useState<AddonBundleInstallResult | null>(null);
  const [safety, setSafety] = useState<AddonSafetyResponse | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [safetyLoading, setSafetyLoading] = useState(false);

  // Modrinth browser
  const [query, setQuery] = useState('');
  const [showIncompatible, setShowIncompatible] = useState(false);
  const [results, setResults] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolveResult | null>(null);
  const [installing, setInstalling] = useState(false);

  const noun = addonKind === 'mod' ? 'mod' : 'plugin';

  const loadAddons = useCallback(
    async (silent = false) => {
      try {
        const res = await listAddons(serverId);
        setAddonsData(res);
        setAddonsError(null);
      } catch (err) {
        if (!silent) setAddonsError(errorMessage(err));
      }
    },
    [serverId],
  );

  const loadBundles = useCallback(async () => {
    try {
      const res = await listAddonBundles(serverId);
      setBundles(res);
    } catch {
      // Bundle list stays hidden when the server type has no Modrinth support; the backend still explains errors on install.
      setBundles([]);
    }
  }, [serverId]);

  useEffect(() => {
    void loadAddons();
    void loadBundles();
  }, [loadAddons, loadBundles]);

  const refreshAll = useCallback(
    async (silent = true) => {
      await loadAddons(silent);
      await loadBundles();
      if (safetyOpen) {
        try {
          setSafety(await getAddonSafety(serverId));
        } catch {
          /* keep the previous safety view */
        }
      }
    },
    [loadAddons, loadBundles, safetyOpen, serverId],
  );

  const toggleSafety = async () => {
    if (safetyOpen) {
      setSafetyOpen(false);
      return;
    }
    setSafetyOpen(true);
    if (safety) return;
    setSafetyLoading(true);
    try {
      setSafety(await getAddonSafety(serverId));
    } catch (err) {
      toast.error(errorMessage(err));
      setSafetyOpen(false);
    } finally {
      setSafetyLoading(false);
    }
  };

  const installBundle = (bundle: AddonBundle) => {
    if (!canInstall) return;
    const ports = bundle.ports.length
      ? `\n\nAfter installing, open ${bundle.ports.map((p) => `${p.protocol.toUpperCase()} ${p.port}`).join(', ')} in your firewall.`
      : '';
    Alert.alert(
      `Install ${bundle.name}?`,
      `RealmPanel downloads ${bundle.name} and all required dependencies that match this server, then installs them.${ports}\n\nIf the server is running, RealmPanel restarts it automatically so the new ports and files load.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Install',
          onPress: () => {
            setInstallingBundle(bundle.id);
            setBundleResult(null);
            void (async () => {
              try {
                const res = await installAddonBundle(serverId, bundle.id);
                setBundleResult(res);
                const fresh = res.projects.filter((p) => p.status === 'installed').length;
                toast.success(res.notice ?? `${bundle.name}: ${fresh === 0 ? 'everything was already installed.' : `${fresh} ${fresh === 1 ? 'project' : 'projects'} installed.`}`);
                await refreshAll(true);
              } catch (err) {
                toast.error(errorMessage(err));
              } finally {
                setInstallingBundle(null);
              }
            })();
          },
        },
      ],
    );
  };

  const search = useCallback(
    async (opts: { q: string; offset: number; incompatible: boolean; append?: boolean }) => {
      if (opts.append) setLoadingMore(true);
      else setSearching(true);
      setSearchError(null);
      try {
        const res = await modrinthSearch(serverId, opts.q, opts.offset, opts.incompatible);
        setLastQuery(opts.q);
        setResults((prev) => {
          if (opts.append && prev) {
            const seen = new Set(prev.hits.map((h) => h.project_id));
            return { ...res, hits: [...prev.hits, ...res.hits.filter((h) => !seen.has(h.project_id))] };
          }
          return res;
        });
      } catch (err) {
        setSearchError(errorMessage(err));
      } finally {
        setSearching(false);
        setLoadingMore(false);
      }
    },
    [serverId],
  );

  const submitSearch = () => {
    if (!addonsData?.supportsModrinth) return;
    void search({ q: query, offset: 0, incompatible: showIncompatible });
  };

  const toggleIncompatible = (value: boolean) => {
    setShowIncompatible(value);
    if (results !== null && addonsData?.supportsModrinth) {
      void search({ q: lastQuery, offset: 0, incompatible: value });
    }
  };

  const loadMore = () => {
    if (!results) return;
    void search({ q: lastQuery, offset: results.hits.length, incompatible: showIncompatible, append: true });
  };

  const reloadResults = () => {
    if (results !== null) void search({ q: lastQuery, offset: 0, incompatible: showIncompatible });
  };

  const startResolve = async (hit: SearchHit) => {
    if (!canInstall) {
      toast.error('Your role cannot install plugins or mods.');
      return;
    }
    setResolvingId(hit.project_id);
    try {
      const r = await modrinthResolve(serverId, hit.project_id);
      setResolved(r);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setResolvingId(null);
    }
  };

  const confirmInstall = async () => {
    if (!resolved || !canInstall) return;
    setInstalling(true);
    try {
      const res = await modrinthInstall(serverId, resolved.main.projectId);
      const count = res.installed.length;
      toast.success(res.notice ?? `${count} ${count === 1 ? 'file' : 'files'} installed. Reload the server to use ${resolved.main.title}.`);
      setResolved(null);
      await refreshAll(true);
      reloadResults();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setInstalling(false);
    }
  };

  const updateAddon = async (a: Addon) => {
    if (!canUpdate) {
      toast.error('Your role cannot update plugins or mods.');
      return;
    }
    setUpdatingId(a.id);
    try {
      const res = await updateAddonById(serverId, a.id);
      toast.success(res.notice ?? `${a.project_title || a.filename} updated. Restart the server to load it.`);
      await refreshAll(true);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUpdatingId(null);
    }
  };

  const toggleAddonEnabled = async (a: Addon) => {
    if (!canToggle) {
      toast.error('Your role cannot enable or disable plugins or mods.');
      return;
    }
    const enable = a.enabled === 0;
    setTogglingId(a.id);
    try {
      const res = await toggleAddon(serverId, a.id, enable);
      toast.success(res.notice ?? `${a.project_title || a.filename} ${enable ? 'enabled' : 'disabled'}. Restart the server to apply.`);
      await refreshAll(true);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTogglingId(null);
    }
  };

  const confirmRemove = (a: Addon) => {
    if (!canRemove) return;
    Alert.alert('Remove ' + noun, `Delete ${a.project_title || a.filename} from this server?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setRemovingId(a.id);
          void (async () => {
            try {
              const res = await deleteAddon(serverId, a.id);
              toast.success(res.notice ?? 'Removed.');
              await refreshAll(true);
            } catch (err) {
              toast.error(errorMessage(err));
            } finally {
              setRemovingId(null);
            }
          })();
        },
      },
    ]);
  };

  const installedProjectIds = new Set((addonsData?.addons ?? []).map((a) => a.project_id).filter(Boolean) as string[]);
  const updates = (addonsData?.addons ?? []).filter((a) => a.updateAvailable).length;
  const supports = addonsData?.supportsModrinth ?? false;
  const bundleBusy = installingBundle !== null;
  const rowBusy = updatingId !== null || removingId !== null || togglingId !== null;

  const totalInResolve = resolved ? 1 + resolved.dependencies.length : 0;

  let installedContent: ReactNode;
  if (addonsData === null && !addonsError) installedContent = <LoadingView label="Loading installed add-ons…" />;
  else if (addonsData === null && addonsError) installedContent = <ErrorView message={addonsError} onRetry={() => void loadAddons()} />;
  else if (addonsData && addonsData.addons.length === 0) {
    installedContent = (
      <EmptyState
        icon="extension-puzzle-outline"
        title={`No ${noun}s installed yet`}
        text={
          canInstall
            ? supports
              ? `Browse Modrinth to add ${noun}s, use a one-click bundle above, or upload a .jar file from the web panel.`
              : 'Upload .jar files from the web panel’s Add-ons tab.'
            : 'Nothing is installed yet. Your role can view add-ons but cannot install them.'
        }
        action={supports ? <Button title={`Browse ${noun}s`} icon="search" size="sm" onPress={() => setMode('browse')} /> : undefined}
      />
    );
  } else if (addonsData) {
    installedContent = (
      <>
        {addonsError ? <Notice kind="error" text={addonsError} /> : null}
        {addonsData.addons.map((a) => {
          const busy = removingId === a.id || updatingId === a.id || togglingId === a.id;
          const showToggle = canToggle && a.filePresent;
          const showUpdate = canUpdate && a.updateAvailable && Boolean(a.project_id);
          const showRemove = canRemove;
          return (
            <Card key={a.id} style={{ opacity: busy ? 0.6 : 1 }}>
              <View style={styles.addonRow}>
                <IconBox url={a.project_icon} />
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text style={styles.addonTitle} numberOfLines={1}>
                    {a.project_title || a.filename}
                  </Text>
                  <Text style={styles.addonMeta} numberOfLines={1}>
                    {a.source === 'modrinth' ? 'Modrinth' : 'Uploaded'}
                    {a.version_number ? ` · v${a.version_number}` : ''}
                    {a.source === 'modrinth' && a.version_date ? ` · ${timeAgo(a.version_date)}` : ` · added ${timeAgo(a.installed_at)}`}
                  </Text>
                  <View style={styles.badgeRow}>
                    {a.enabled === 0 ? <Badge label="Disabled" tone="slate" icon="pause-circle-outline" /> : <Badge label="Enabled" tone="green" icon="checkmark-circle-outline" />}
                    {a.updateAvailable ? <Badge label={`Update: v${a.latestVersionNumber ?? 'new'}`} tone="amber" icon="arrow-up-circle-outline" /> : null}
                    {!a.filePresent ? <Badge label="File missing" tone="red" icon="alert-circle-outline" /> : null}
                  </View>
                </View>
              </View>
              {showToggle || showUpdate || showRemove ? (
                <View style={styles.btnRow}>
                  {showToggle ? (
                    <Button
                      title={a.enabled === 0 ? 'Enable' : 'Disable'}
                      icon={a.enabled === 0 ? 'play-outline' : 'pause-outline'}
                      size="sm"
                      variant="outline"
                      loading={togglingId === a.id}
                      disabled={rowBusy}
                      onPress={() => void toggleAddonEnabled(a)}
                    />
                  ) : null}
                  {showUpdate ? (
                    <Button
                      title="Update"
                      icon="cloud-download-outline"
                      size="sm"
                      variant="primary"
                      loading={updatingId === a.id}
                      disabled={rowBusy}
                      onPress={() => void updateAddon(a)}
                    />
                  ) : null}
                  <View style={{ flex: 1 }} />
                  {showRemove ? (
                    <Button
                      title="Remove"
                      icon="trash-outline"
                      size="sm"
                      variant="danger-outline"
                      loading={removingId === a.id}
                      disabled={rowBusy}
                      onPress={() => confirmRemove(a)}
                    />
                  ) : null}
                </View>
              ) : null}
            </Card>
          );
        })}
      </>
    );
  }

  let bundlesContent: ReactNode = null;
  if (bundles && bundles.length > 0) {
    bundlesContent = (
      <Card>
        <SectionTitle icon="flash-outline" title="One-click add-ons" right={<Badge label="Modrinth" tone="teal" />} />
        <Text style={styles.help}>Installs a complete set of plugins with their required dependencies in versions that match this server. Restart the server afterwards.</Text>
        {bundleResult ? (
          <Notice
            kind="success"
            text={`${bundleResult.notice ?? `${bundleResult.projects.length} project${bundleResult.projects.length === 1 ? '' : 's'} handled`}.${
              bundleResult.ports.length ? ` Open ${bundleResult.ports.map((p) => `${p.protocol.toUpperCase()} ${p.port}`).join(', ')} in your firewall if needed.` : ''
            }`}
          />
        ) : null}
        {bundles.map((b) => {
          const busy = installingBundle === b.id;
          return (
            <View key={b.id} style={styles.bundleBox}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text style={styles.bundleName}>{b.name}</Text>
                  {b.installedAll ? <Badge label="Installed" tone="green" icon="checkmark-circle-outline" /> : !b.supported ? <Badge label="Not for this server" tone="slate" /> : null}
                </View>
                <Text style={styles.bundleDesc}>{b.description}</Text>
                <Text style={styles.bundleMeta}>
                  {b.projects.filter((p) => p.installed).length}/{b.projects.length} installed
                  {b.ports.length ? ` · ports: ${b.ports.map((p) => `${p.protocol.toUpperCase()} ${p.port}`).join(', ')}` : ''}
                </Text>
              </View>
              {canInstall && b.supported && !b.installedAll ? (
                <Button
                  title="Install"
                  icon="download-outline"
                  size="sm"
                  variant="primary"
                  loading={busy}
                  disabled={bundleBusy || rowBusy}
                  onPress={() => installBundle(b)}
                />
              ) : null}
            </View>
          );
        })}
      </Card>
    );
  }

  let safetyContent: ReactNode = null;
  if (safetyOpen) {
    if (safetyLoading || safety === null) {
      safetyContent = <Text style={styles.help}>Checking installed files…</Text>;
    } else if (safety.addons.length === 0) {
      safetyContent = <Text style={styles.help}>Nothing to check yet — install or upload a {noun} first.</Text>;
    } else {
      safetyContent = safety.addons.map((s) => (
        <View key={s.id} style={styles.safetyRow}>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={styles.safetyName} numberOfLines={1}>
              {s.projectTitle || s.filename}
            </Text>
            <View style={styles.badgeRow}>
              {s.verified === true ? (
                <Badge label="Checksum verified" tone="green" icon="shield-checkmark-outline" />
              ) : s.verified === false ? (
                <Badge label="Checksum mismatch" tone="red" icon="alert-circle-outline" />
              ) : (
                <Badge label="Not from Modrinth" tone="slate" icon="help-circle-outline" />
              )}
              {s.metaLoaded ? <Badge label={`${s.permissionCount} permission${s.permissionCount === 1 ? '' : 's'}`} tone="blue" icon="key-outline" /> : <Badge label="No readable plugin.yml" tone="amber" />}
            </View>
            {s.defaultTruePermissions.length > 0 ? (
              <Text style={styles.safetyDetail} numberOfLines={2}>
                On by default: {s.defaultTruePermissions.slice(0, 6).join(', ')}
                {s.defaultTruePermissions.length > 6 ? ` +${s.defaultTruePermissions.length - 6} more` : ''}
              </Text>
            ) : null}
            {s.warnings.map((w, i) => (
              <Text key={i} style={[styles.safetyDetail, { color: w.level === 'high' ? colors.redSoft : w.level === 'medium' ? colors.amber : colors.muted }]}>
                {w.level === 'high' ? '⚠ ' : w.level === 'medium' ? '! ' : 'i '}
                {w.message}
              </Text>
            ))}
          </View>
        </View>
      ));
    }
  }

  const renderHit = (hit: SearchHit) => {
    const busy = resolvingId === hit.project_id;
    const installable = hit.compatible;
    const already = hit.installed || installedProjectIds.has(hit.project_id);
    return (
      <Card key={hit.project_id} style={{ opacity: hit.compatible ? 1 : 0.62 }}>
        <View style={styles.addonRow}>
          <IconBox url={hit.icon_url} />
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={styles.addonTitle} numberOfLines={1}>
              {hit.title}
            </Text>
            <Text style={styles.addonMeta} numberOfLines={1}>
              {compactNumber(hit.downloads)} downloads{hit.author ? ` · ${hit.author}` : ''}
            </Text>
          </View>
        </View>
        <Text style={styles.hitDesc} numberOfLines={3}>
          {hit.description || 'No description provided.'}
        </Text>
        <View style={styles.btnRow}>
          <View style={styles.badgeRow}>
            {already ? (
              <Badge label="Installed" tone="green" icon="checkmark-circle-outline" />
            ) : hit.compatible ? (
              <Badge label="Compatible" tone="teal" icon="checkmark-outline" />
            ) : (
              <Badge label={`Not for ${results?.mcVersion ?? 'this version'}`} tone="red" icon="close-circle-outline" />
            )}
            {hit.categories.slice(0, 2).map((c) => (
              <Badge key={c} label={c} tone="slate" />
            ))}
          </View>
          <View style={{ flex: 1 }} />
          {already ? null : canInstall ? (
            <Button
              title={installable ? 'Install' : 'Install anyway'}
              icon="download-outline"
              size="sm"
              variant={installable ? 'primary' : 'outline'}
              loading={busy}
              disabled={resolvingId !== null || installing}
              onPress={() => void startResolve(hit)}
            />
          ) : (
            <Badge label="View only" tone="slate" icon="lock-closed-outline" />
          )}
        </View>
      </Card>
    );
  };

  let browseContent: ReactNode;
  if (!supports) {
    browseContent = (
      <Notice
        kind="info"
        text={`The Modrinth browser works with Paper (plugins), Purpur (plugins), Fabric, Forge and NeoForge (mods). This server type does not use ${noun}s from Modrinth — you can still upload .jar files from the web panel.`}
      />
    );
  } else if (searching && results === null) {
    browseContent = <LoadingView label="Searching Modrinth…" />;
  } else if (results === null) {
    browseContent = (
      <EmptyState
        icon="search-outline"
        title={`Find ${noun}s on Modrinth`}
        text={`Search by name, or leave the box empty and tap Search to see popular ${noun}s for this server.${canInstall ? '' : ' Your role can browse but not install.'}`}
      />
    );
  } else if (results.hits.length === 0) {
    browseContent = (
      <EmptyState
        icon="search-outline"
        title="No matches"
        text={
          showIncompatible
            ? 'Modrinth returned nothing for that search. Try different words.'
            : 'Nothing compatible was found. Try different words, or turn on “Show incompatible” to see everything.'
        }
      />
    );
  } else {
    browseContent = (
      <>
        {results.hits.map(renderHit)}
        {results.hits.length < results.total ? (
          <Button
            title={`Load more (${results.hits.length} of ${results.total})`}
            icon="chevron-down-outline"
            variant="outline"
            loading={loadingMore}
            disabled={searching || loadingMore}
            onPress={loadMore}
          />
        ) : (
          <Text style={styles.endText}>That is everything Modrinth has for this search.</Text>
        )}
      </>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.segment}>
        <Pressable onPress={() => setMode('installed')} style={[styles.segBtn, mode === 'installed' && styles.segActive]} accessibilityRole="button">
          <Ionicons name="albums-outline" size={15} color={mode === 'installed' ? '#ccfbf1' : colors.muted} />
          <Text style={[styles.segText, mode === 'installed' && styles.segTextActive]}>
            Installed{addonsData ? ` (${addonsData.addons.length})` : ''}
          </Text>
          {updates > 0 ? <View style={styles.dot} /> : null}
        </Pressable>
        <Pressable onPress={() => setMode('browse')} style={[styles.segBtn, mode === 'browse' && styles.segActive]} accessibilityRole="button">
          <Ionicons name="globe-outline" size={15} color={mode === 'browse' ? '#ccfbf1' : colors.muted} />
          <Text style={[styles.segText, mode === 'browse' && styles.segTextActive]}>Browse Modrinth</Text>
        </Pressable>
      </View>

      {mode === 'installed' ? (
        <ScrollView contentContainerStyle={styles.scroll}>
          {!canModify ? <Notice kind="info" text="Your role can view installed add-ons but cannot install, remove, update or switch them." /> : null}
          {updates > 0 && canUpdate ? (
            <Notice kind="warning" text={`${updates} ${updates === 1 ? 'add-on has' : 'add-ons have'} a newer version available. Tap Update to install it.`} />
          ) : null}
          {bundlesContent}
          <Card>
            <SectionTitle
              icon="shield-checkmark-outline"
              title={`${noun === 'mod' ? 'Mod' : 'Plugin'} safety check`}
              right={<Button title={safetyOpen ? 'Hide' : 'Check'} size="sm" variant="outline" icon={safetyOpen ? 'chevron-up-outline' : 'shield-checkmark-outline'} loading={safetyLoading} onPress={() => void toggleSafety()} />}
            />
            <Text style={styles.help}>Checks each installed file without running it: whether the checksum still matches Modrinth and which permissions it declares.</Text>
            {safetyContent}
          </Card>
          {installedContent}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>
          <View style={styles.searchBar}>
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder={`Search ${noun}s on Modrinth…`}
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={submitSearch}
              editable={supports && !searching}
              accessibilityLabel={`Search Modrinth for ${noun}s`}
            />
            <Button icon="search" size="md" variant="primary" loading={searching} disabled={!supports} onPress={submitSearch} accessibilityLabel="Search" />
          </View>
          {!canInstall ? (
            <View style={{ marginBottom: 8 }}>
              <Notice kind="info" text="Your role can browse Modrinth but cannot install plugins or mods." />
            </View>
          ) : null}
          {supports ? (
            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>Show incompatible results</Text>
                <Text style={styles.toggleHint}>
                  Only {noun}s that match your server type and Minecraft version are shown. Incompatible ones appear greyed out.
                </Text>
              </View>
              <Switch
                value={showIncompatible}
                onValueChange={toggleIncompatible}
                trackColor={{ false: colors.surface3, true: colors.accent2 }}
                thumbColor={showIncompatible ? '#ecfeff' : '#cbd5e1'}
                accessibilityLabel="Show incompatible results"
              />
            </View>
          ) : null}
          {searchError ? (
            <View style={{ marginBottom: 8 }}>
              <Notice
                kind="error"
                text={searchError}
                action={<Button title="Retry" size="sm" variant="outline" onPress={() => void search({ q: lastQuery, offset: 0, incompatible: showIncompatible })} />}
              />
            </View>
          ) : null}
          {searching && results !== null ? (
            <View style={{ marginBottom: 8 }}>
              <Notice kind="info" text="Searching Modrinth…" />
            </View>
          ) : null}
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            {browseContent}
          </ScrollView>
        </View>
      )}

      <Modal
        visible={resolved !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!installing) setResolved(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            {resolved ? (
              <>
                <View style={styles.modalHead}>
                  <Text style={styles.modalTitle}>Install {resolved.main.title}?</Text>
                  <Pressable onPress={() => !installing && setResolved(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
                    <Ionicons name="close" size={22} color={colors.muted} />
                  </Pressable>
                </View>
                <Text style={styles.modalSub}>
                  {resolved.loaderContext.projectType === 'mod' ? 'Mod' : 'Plugin'} for {resolved.loaderContext.loaders.join(', ') || noun} · goes into {resolved.folder}/
                </Text>
                <ScrollView style={{ maxHeight: 330 }} contentContainerStyle={{ gap: 10 }}>
                  <ResolveRow item={resolved.main} kind="main" />
                  {resolved.dependencies.length > 0 ? (
                    <>
                      <SectionTitle icon="git-network-outline" title={`Required dependencies (${resolved.dependencies.length})`} />
                      <Text style={styles.modalHelp}>These are installed automatically so {resolved.main.title} works properly.</Text>
                      {resolved.dependencies.map((d) => (
                        <ResolveRow key={d.projectId} item={d} kind="dep" />
                      ))}
                    </>
                  ) : (
                    <Text style={styles.modalHelp}>This {noun} has no extra dependencies.</Text>
                  )}
                  {resolved.alreadyInstalled.length > 0 ? (
                    <Notice
                      kind="info"
                      text={`Already installed and will be skipped: ${resolved.alreadyInstalled.map((d) => d.title).join(', ')}.`}
                    />
                  ) : null}
                  {resolved.missing.length > 0 ? (
                    <Notice
                      kind="warning"
                      text={`Not available for your server version: ${resolved.missing.map((d) => d.title).join(', ')}. ${resolved.main.title} may not work without ${resolved.missing.length === 1 ? 'it' : 'them'}.`}
                    />
                  ) : null}
                  {!canInstall ? <Notice kind="warning" text="Your role cannot install plugins or mods." /> : null}
                </ScrollView>
                <View style={styles.modalActions}>
                  <Button title="Cancel" variant="outline" disabled={installing} onPress={() => setResolved(null)} style={{ flex: 1 }} />
                  <Button
                    title={canInstall ? `Install ${totalInResolve} ${totalInResolve === 1 ? 'file' : 'files'}` : 'Not allowed for your role'}
                    icon="download-outline"
                    loading={installing}
                    disabled={!canInstall}
                    onPress={() => void confirmInstall()}
                    style={{ flex: 1.3 }}
                  />
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: space.xxl, gap: 12, flexGrow: 1 },
  segment: {
    flexDirection: 'row',
    backgroundColor: 'rgba(7, 13, 24, 0.6)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
    gap: 3,
    marginBottom: 10,
  },
  segBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 9, borderRadius: radius.sm + 1 },
  segActive: { backgroundColor: colors.accentBg, borderWidth: 1, borderColor: colors.accentBorder },
  segText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  segTextActive: { color: '#ccfbf1' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.amber },
  addonRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  addonTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  addonMeta: { color: colors.muted, fontSize: 12.5 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  hitDesc: { color: colors.text2, fontSize: 13, lineHeight: 19 },
  endText: { color: colors.muted, fontSize: 12.5, textAlign: 'center', paddingVertical: 8 },
  help: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  bundleBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  bundleName: { color: colors.text, fontSize: 14.5, fontWeight: '700' },
  bundleDesc: { color: colors.text2, fontSize: 12.5, lineHeight: 17 },
  bundleMeta: { color: colors.muted, fontSize: 11.5 },
  safetyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  safetyName: { color: colors.text, fontSize: 13.5, fontWeight: '600' },
  safetyDetail: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  searchInput: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.inputBg,
    paddingHorizontal: 13,
    color: colors.text,
    fontSize: 15,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 10,
  },
  toggleLabel: { color: colors.text, fontSize: 13.5, fontWeight: '600' },
  toggleHint: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  resolveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  resolveTitle: { color: colors.text, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  resolveMeta: { color: colors.muted, fontSize: 12, marginTop: 2 },
  modalBackdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    padding: space.xl,
    paddingBottom: space.xl + 12,
    gap: 10,
  },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800', flex: 1 },
  modalSub: { color: colors.muted, fontSize: 12.5 },
  modalHelp: { color: colors.text2, fontSize: 13, lineHeight: 19 },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
});
