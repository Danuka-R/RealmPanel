import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { errorMessage, listServers, powerServer, type PowerAction, type Server, type ServerPhase } from '../api';
import { useAuth } from '../auth';
import { Badge, Button, EmptyState, ErrorView, LoadingView, Notice, StatusPill, formatDuration, formatMb, timeAgo, useInterval, useToast } from '../components/ui';
import { colors, radius, space } from '../theme';
import type { RootStackParamList } from '../navigation';

type Props = NativeStackScreenProps<RootStackParamList, 'Servers'>;

interface AlertItem {
  id: string;
  serverId: string;
  name: string;
  kind: 'crash' | 'offline' | 'install';
  text: string;
}

const POLL_MS = 5000;
const ACTIVE_PHASES: ServerPhase[] = ['online', 'starting', 'stopping'];

function isRecentCrash(lastCrash: { at: string; exitCode: number | null } | null): boolean {
  if (!lastCrash) return false;
  const t = new Date(lastCrash.at).getTime();
  return !Number.isNaN(t) && Date.now() - t < 60_000;
}

export function ServersScreen({ navigation }: Props) {
  const { session, signOut, can: globalCan } = useAuth();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [servers, setServers] = useState<Server[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<Record<string, PowerAction | 'menu'>>({});
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const prevStates = useRef<Map<string, ServerPhase>>(new Map());
  const prevCrashAt = useRef<Map<string, string | null>>(new Map());
  const alertSeq = useRef(1);
  const serversRef = useRef<Server[] | null>(null);
  serversRef.current = servers;

  const pushAlert = useCallback((item: Omit<AlertItem, 'id'>) => {
    setAlerts((list) => {
      // Avoid piling up identical alerts for the same server + kind.
      if (list.some((a) => a.serverId === item.serverId && a.kind === item.kind && a.text === item.text)) return list;
      return [{ ...item, id: `a${alertSeq.current++}` }, ...list].slice(0, 4);
    });
  }, []);

  const detectTransitions = useCallback(
    (list: Server[]) => {
      for (const s of list) {
        const prev = prevStates.current.get(s.id);
        const state = s.status.state;
        const prevCrash = prevCrashAt.current.get(s.id) ?? null;
        const crashAt = s.status.lastCrash?.at ?? null;
        const crashChanged = crashAt !== null && crashAt !== prevCrash;
        if (prev !== undefined && prev !== state) {
          if (state === 'offline' && ACTIVE_PHASES.includes(prev)) {
            if (isRecentCrash(s.status.lastCrash) || crashChanged) {
              const code = s.status.lastCrash?.exitCode;
              pushAlert({
                serverId: s.id,
                name: s.name,
                kind: 'crash',
                text: `${s.name} crashed${code !== null && code !== undefined ? ` (exit code ${code})` : ''} and is now offline.`,
              });
            } else {
              pushAlert({ serverId: s.id, name: s.name, kind: 'offline', text: `${s.name} went offline.` });
            }
          } else if (state === 'install_failed' && prev === 'installing') {
            pushAlert({
              serverId: s.id,
              name: s.name,
              kind: 'install',
              text: `${s.name} could not finish installing${s.status.installError ? `: ${s.status.installError}` : '.'}`,
            });
          }
        }
        prevStates.current.set(s.id, state);
        prevCrashAt.current.set(s.id, crashAt);
      }
    },
    [pushAlert],
  );

  const load = useCallback(
    async (opts: { silent?: boolean; showSpinner?: boolean } = {}) => {
      if (opts.showSpinner) setRefreshing(true);
      try {
        const list = await listServers();
        detectTransitions(list);
        setServers(list);
        setError(null);
        // Drop alerts for servers that are online again or no longer exist.
        setAlerts((cur) =>
          cur.filter((a) => {
            const s = list.find((x) => x.id === a.serverId);
            if (!s) return false;
            if (a.kind === 'crash' || a.kind === 'offline') return s.status.state !== 'online' && s.status.state !== 'starting';
            return true;
          }),
        );
      } catch (err) {
        if (!opts.silent || !serversRef.current) setError(errorMessage(err));
      } finally {
        if (opts.showSpinner) setRefreshing(false);
      }
    },
    [detectTransitions],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useInterval(() => {
    void load({ silent: true });
  }, POLL_MS);

  const onRefresh = () => {
    void load({ silent: true, showSpinner: true });
  };

  const runPower = async (server: Server, action: PowerAction) => {
    setBusy((b) => ({ ...b, [server.id]: action }));
    try {
      const updated = await powerServer(server.id, action);
      setServers((list) => {
        if (!list) return list;
        const next = list.map((s) => (s.id === updated.id ? updated : s));
        detectTransitions(next);
        return next;
      });
      const done: Record<PowerAction, string> = {
        start: 'Starting',
        stop: 'Stopping',
        restart: 'Restarting',
        kill: 'Force-stopped',
      };
      toast.success(`${done[action]} ${server.name}.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy((b) => {
        const next = { ...b };
        delete next[server.id];
        return next;
      });
    }
  };

  const confirmPower = (server: Server, action: PowerAction) => {
    const labels: Record<PowerAction, { title: string; verb: string; danger?: boolean }> = {
      start: { title: 'Start server', verb: 'Start' },
      stop: { title: 'Stop server', verb: 'Stop' },
      restart: { title: 'Restart server', verb: 'Restart' },
      kill: { title: 'Force stop server', verb: 'Kill', danger: true },
    };
    if (action === 'start') {
      void runPower(server, 'start');
      return;
    }
    const l = labels[action];
    const message =
      action === 'kill'
        ? `Kill ${server.name} immediately? Unsaved world data may be lost.`
        : action === 'restart'
          ? `Restart ${server.name}? Players will be disconnected for a moment.`
          : `Stop ${server.name}? Players will be disconnected.`;
    Alert.alert(l.title, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: l.verb, style: l.danger ? 'destructive' : 'default', onPress: () => void runPower(server, action) },
    ]);
  };

  const confirmSignOut = () => {
    Alert.alert('Sign out', 'Sign out of RealmPanel on this phone?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);
  };

  const totalOnline = servers?.filter((s) => s.status.state === 'online').length ?? 0;
  const totalPlayers = servers?.reduce((n, s) => n + (s.status.state === 'online' ? s.status.playerCount : 0), 0) ?? 0;

  const renderServer = ({ item }: { item: Server }) => {
    const st = item.status;
    const current = busy[item.id];
    const anyBusy = Boolean(current);
    const installing = st.state === 'installing';
    const showInstall = item.installState === 'installing' || installing;
    const can = (permission: string) =>
      item.permissions ? item.permissions.includes(permission) || item.permissions.includes('*') : globalCan(permission);
    const canStart = can('server.start');
    const canStop = can('server.stop');
    const canRestart = can('server.restart');
    const canKill = can('server.kill');
    return (
      <Pressable
        onPress={() => navigation.navigate('Server', { serverId: item.id, name: item.name })}
        style={({ pressed }) => [styles.serverCard, pressed && { opacity: 0.88 }]}
        accessibilityRole="button"
        accessibilityLabel={`Open ${item.name}`}
      >
        <View style={styles.serverHead}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.serverName} numberOfLines={1}>
              {item.name}
            </Text>
            <Text style={styles.serverMeta} numberOfLines={1}>
              {item.typeLabel} · {item.versionLabel} · Java {item.javaVersion}
            </Text>
            {item.shared ? (
              <View style={{ flexDirection: 'row', marginTop: 5 }}>
                <Badge label={`Shared · ${item.roleLabel ?? item.role ?? 'Access'}`} tone="blue" />
              </View>
            ) : null}
          </View>
          <StatusPill state={st.state} />
        </View>

        {showInstall ? (
          <Notice
            kind={st.state === 'install_failed' ? 'error' : 'info'}
            text={
              st.state === 'install_failed'
                ? st.installError || item.installError || 'Installation failed. Open the server to see details.'
                : st.installProgress || item.installProgress || 'Downloading server files…'
            }
          />
        ) : null}

        {st.state === 'online' ? (
          <View style={styles.statsRow}>
            <View style={styles.stat}>
              <Ionicons name="people-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>
                {st.playerCount}/{st.maxPlayers || item.maxPlayers} players
              </Text>
            </View>
            <View style={styles.stat}>
              <Ionicons name="speedometer-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>CPU {Math.round(st.cpuPercent)}%</Text>
            </View>
            <View style={styles.stat}>
              <Ionicons name="hardware-chip-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>
                {formatMb(st.ramMb)} / {formatMb(st.ramLimitMb || item.ramMb)}
              </Text>
            </View>
            {typeof st.tps === 'number' ? (
              <View style={styles.stat}>
                <Ionicons name="speedometer-outline" size={14} color={st.tps >= 18 ? colors.green : st.tps >= 12 ? colors.amber : colors.redSoft} />
                <Text style={styles.statText}>TPS {st.tps.toFixed(1)}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {st.state === 'online' && st.players.length > 0 ? (
          <Text style={styles.playersLine} numberOfLines={1}>
            Online: {st.players.join(', ')}
          </Text>
        ) : null}

        <View style={styles.serverFoot}>
          <View style={{ flex: 1, gap: 2 }}>
            {item.port ? <Text style={styles.smallMeta}>Port {item.port}</Text> : null}
            <Text style={styles.smallMeta}>
              {st.state === 'online'
                ? `Up ${formatDuration(st.uptimeSeconds)}`
                : item.updatedAt
                  ? `Updated ${timeAgo(item.updatedAt)}`
                  : ''}
            </Text>
          </View>
          <View style={styles.powerRow}>
            {st.state === 'offline' || st.state === 'install_failed' ? (
              canStart ? (
                <Button
                  title="Start"
                  icon="play"
                  size="sm"
                  variant="primary"
                  loading={current === 'start'}
                  disabled={anyBusy || item.installState !== 'ready'}
                  onPress={() => confirmPower(item, 'start')}
                />
              ) : (
                <Badge label="Offline" tone="slate" />
              )
            ) : null}
            {st.state === 'online' ? (
              <>
                {canRestart ? (
                  <Button
                    title="Restart"
                    icon="refresh"
                    size="sm"
                    variant="outline"
                    loading={current === 'restart'}
                    disabled={anyBusy}
                    onPress={() => confirmPower(item, 'restart')}
                  />
                ) : null}
                {canStop ? (
                  <Button
                    title="Stop"
                    icon="stop"
                    size="sm"
                    variant="danger-outline"
                    loading={current === 'stop'}
                    disabled={anyBusy}
                    onPress={() => confirmPower(item, 'stop')}
                  />
                ) : null}
                {canKill ? (
                  <Button
                    icon="skull-outline"
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Kill ${item.name}`}
                    disabled={anyBusy}
                    onPress={() => confirmPower(item, 'kill')}
                  />
                ) : null}
              </>
            ) : null}
            {st.state === 'starting' || st.state === 'stopping' ? (
              <>
                <Button title={st.state === 'starting' ? 'Starting…' : 'Stopping…'} size="sm" variant="outline" loading disabled />
                {canKill ? (
                  <Button
                    icon="skull-outline"
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Kill ${item.name}`}
                    disabled={anyBusy}
                    onPress={() => confirmPower(item, 'kill')}
                  />
                ) : null}
              </>
            ) : null}
            {st.state === 'installing' ? <Badge label="Please wait" tone="blue" icon="hourglass-outline" /> : null}
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.headerTitle}>My servers</Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {session ? `${session.user.username} · ${session.baseUrl.replace(/^https?:\/\//, '')}` : ''}
          </Text>
        </View>
        <Pressable onPress={onRefresh} style={styles.iconBtn} hitSlop={6} accessibilityRole="button" accessibilityLabel="Refresh servers">
          <Ionicons name="refresh" size={20} color={colors.text2} />
        </Pressable>
        <Pressable onPress={confirmSignOut} style={styles.iconBtn} hitSlop={6} accessibilityRole="button" accessibilityLabel="Sign out">
          <Ionicons name="log-out-outline" size={20} color={colors.redSoft} />
        </Pressable>
      </View>

      {servers && servers.length > 0 ? (
        <View style={styles.summary}>
          <Text style={styles.summaryText}>
            {totalOnline} of {servers.length} {servers.length === 1 ? 'server' : 'servers'} online
            {totalPlayers > 0 ? ` · ${totalPlayers} ${totalPlayers === 1 ? 'player' : 'players'}` : ''}
          </Text>
        </View>
      ) : null}

      {alerts.length > 0 ? (
        <View style={styles.alertStack}>
          {alerts.map((a) => (
            <Pressable
              key={a.id}
              onPress={() => setAlerts((list) => list.filter((x) => x.id !== a.id))}
              accessibilityRole="alert"
              accessibilityLabel={`${a.text} Tap to dismiss`}
            >
              <Notice
                kind="error"
                text={a.text}
                action={<Ionicons name="close" size={18} color={colors.muted} />}
              />
            </Pressable>
          ))}
        </View>
      ) : null}

      {servers === null && !error ? <LoadingView label="Loading your servers…" /> : null}
      {servers === null && error ? <ErrorView message={error} onRetry={() => void load()} /> : null}

      {servers !== null ? (
        <FlatList
          data={servers}
          keyExtractor={(s) => s.id}
          renderItem={renderServer}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + 28, gap: 12, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />}
          ListHeaderComponent={
            error ? (
              <Notice kind="error" text={`Could not refresh: ${error}`} action={<Button title="Retry" size="sm" variant="outline" onPress={() => void load()} />} />
            ) : undefined
          }
          ListEmptyComponent={
            <EmptyState
              icon="server-outline"
              title="No servers yet"
              text="Servers are created in the web panel. Open your panel in a browser, choose “Create server”, and it will show up here straight away."
            />
          }
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: space.lg,
    paddingBottom: 10,
  },
  headerTitle: { color: colors.text, fontSize: 24, fontWeight: '800', letterSpacing: -0.3 },
  headerSub: { color: colors.muted, fontSize: 12.5, marginTop: 2 },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  summary: { paddingHorizontal: space.lg, paddingBottom: 10 },
  summaryText: { color: colors.text2, fontSize: 13 },
  alertStack: { paddingHorizontal: space.lg, paddingBottom: 10, gap: 8 },
  serverCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: 11,
  },
  serverHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  serverName: { color: colors.text, fontSize: 17.5, fontWeight: '700' },
  serverMeta: { color: colors.muted, fontSize: 12.5, marginTop: 3 },
  statsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statText: { color: colors.text2, fontSize: 13 },
  playersLine: { color: colors.tealSoft, fontSize: 12.5 },
  serverFoot: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  smallMeta: { color: colors.muted, fontSize: 12 },
  powerRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
});
