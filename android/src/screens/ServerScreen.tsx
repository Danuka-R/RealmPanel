import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { errorMessage, getServer, powerServer, type PowerAction, type Server } from '../api';
import { useAuth } from '../auth';
import { useConsoleSocket } from '../useConsoleSocket';
import { Badge, Button, ErrorView, LoadingView, Notice, StatusPill, formatDuration, formatMb, useToast, type IconName } from '../components/ui';
import { colors, radius, space } from '../theme';
import type { RootStackParamList } from '../navigation';
import { ConsoleTab } from './server/ConsoleTab';
import { PlayersTab } from './server/PlayersTab';
import { BackupsTab } from './server/BackupsTab';
import { AddonsTab } from './server/AddonsTab';
import { PerformanceTab } from './server/PerformanceTab';
import { AlertsTab } from './server/AlertsTab';

type Props = NativeStackScreenProps<RootStackParamList, 'Server'>;
type TabKey = 'console' | 'performance' | 'players' | 'backups' | 'addons' | 'alerts';

/** Every tab is tied to the permission its data needs; tabs the role cannot use are hidden (the backend also enforces them). */
const TABS: Array<{ key: TabKey; label: string; icon: IconName; permission: string }> = [
  { key: 'console', label: 'Console', icon: 'terminal-outline', permission: 'server.view' },
  { key: 'performance', label: 'Stats', icon: 'pulse-outline', permission: 'server.view' },
  { key: 'players', label: 'Players', icon: 'people-outline', permission: 'server.players' },
  { key: 'backups', label: 'Backups', icon: 'archive-outline', permission: 'server.backups' },
  { key: 'addons', label: 'Add-ons', icon: 'extension-puzzle-outline', permission: 'server.addons.view' },
  { key: 'alerts', label: 'Alerts', icon: 'notifications-outline', permission: 'server.alerts' },
];

export function ServerScreen({ route, navigation }: Props) {
  const { serverId, name: initialName } = route.params;
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { can: globalCan } = useAuth();
  const socket = useConsoleSocket(serverId);
  const [server, setServer] = useState<Server | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('console');
  const [powerBusy, setPowerBusy] = useState<PowerAction | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await getServer(serverId);
      setServer(s);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The WebSocket pushes a fresh status every few seconds (and right after power actions).
  useEffect(() => {
    if (!socket.status) return;
    setServer((prev) => (prev ? { ...prev, status: socket.status as Server['status'] } : prev));
  }, [socket.status]);

  const runPower = async (action: PowerAction) => {
    setPowerBusy(action);
    try {
      const updated = await powerServer(serverId, action);
      setServer(updated);
      const done: Record<PowerAction, string> = {
        start: 'Starting the server…',
        stop: 'Stopping the server…',
        restart: 'Restarting the server…',
        kill: 'Server force-stopped.',
      };
      toast.success(done[action]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPowerBusy(null);
    }
  };

  const confirmPower = (action: PowerAction) => {
    const messages: Record<PowerAction, { title: string; text: string; verb: string; danger?: boolean }> = {
      start: { title: 'Start server', text: '', verb: 'Start' },
      stop: { title: 'Stop server', text: 'Stop the server? Players will be disconnected.', verb: 'Stop' },
      restart: { title: 'Restart server', text: 'Restart the server? Players will be disconnected for a moment.', verb: 'Restart' },
      kill: { title: 'Force stop', text: 'Kill the server process immediately? Unsaved world data may be lost.', verb: 'Kill', danger: true },
    };
    const m = messages[action];
    if (action === 'start') {
      void runPower('start');
      return;
    }
    Alert.alert(m.title, m.text, [
      { text: 'Cancel', style: 'cancel' },
      { text: m.verb, style: m.danger ? 'destructive' : 'default', onPress: () => void runPower(action) },
    ]);
  };

  const title = server?.name ?? initialName;

  if (server === null && error) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 10 }}>
        <View style={styles.topBar}>
          <Pressable onPress={() => navigation.goBack()} style={styles.backBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel="Go back">
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.topTitle} numberOfLines={1}>
            {title}
          </Text>
        </View>
        <ErrorView message={error} onRetry={() => void load()} />
      </View>
    );
  }

  if (server === null) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 10 }}>
        <View style={styles.topBar}>
          <Pressable onPress={() => navigation.goBack()} style={styles.backBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel="Go back">
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.topTitle} numberOfLines={1}>
            {title}
          </Text>
        </View>
        <LoadingView label="Opening server…" />
      </View>
    );
  }

  const st = server.status;
  const anyBusy = powerBusy !== null;
  const installing = st.state === 'installing' || server.installState === 'installing';
  // Shared servers use the effective per-server role returned by the backend.
  const can = (permission: string) =>
    server.permissions ? server.permissions.includes(permission) || server.permissions.includes('*') : globalCan(permission);
  const canStart = can('server.start');
  const canStop = can('server.stop');
  const canRestart = can('server.restart');
  const canKill = can('server.kill');
  const canSendConsole = can('server.console');

  const tabs = TABS.filter((t) => can(t.permission));
  const activeTab: TabKey | null = tabs.some((t) => t.key === tab) ? tab : tabs[0]?.key ?? null;

  const showStart = (st.state === 'offline' || st.state === 'install_failed') && canStart;
  const showOnlineControls = st.state === 'online' && (canRestart || canStop || canKill);
  const showTransitionControls = st.state === 'starting' || st.state === 'stopping';
  const showPowerRow = showStart || showOnlineControls || showTransitionControls || installing;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => navigation.goBack()} style={styles.backBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back to servers">
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.topTitle} numberOfLines={1}>
            {server.name}
          </Text>
          <Text style={styles.topSub} numberOfLines={1}>
            {server.typeLabel} · {server.versionLabel} · port {server.port}
          </Text>
        </View>
        <StatusPill state={st.state} />
      </View>

      <View style={styles.controlPanel}>
        {st.state === 'online' ? (
          <View style={styles.statsRow}>
            <View style={styles.stat}>
              <Ionicons name="people-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>
                {st.playerCount}/{st.maxPlayers || server.maxPlayers}
              </Text>
            </View>
            <View style={styles.stat}>
              <Ionicons name="pulse-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>{Math.round(st.cpuPercent)}% CPU</Text>
            </View>
            <View style={styles.stat}>
              <Ionicons name="hardware-chip-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>
                {formatMb(st.ramMb)} / {formatMb(st.ramLimitMb || server.ramMb)}
              </Text>
            </View>
            <View style={styles.stat}>
              <Ionicons name="time-outline" size={14} color={colors.accent} />
              <Text style={styles.statText}>{formatDuration(st.uptimeSeconds)}</Text>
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

        {server.lockdownMode && st.state === 'online' ? <Badge label="Lockdown on — only listed players can join" tone="red" icon="lock-closed-outline" /> : null}

        {showPowerRow ? (
          <View style={styles.powerRow}>
            {showStart ? (
              <Button
                title="Start server"
                icon="play"
                variant="primary"
                loading={powerBusy === 'start'}
                disabled={anyBusy || server.installState !== 'ready'}
                onPress={() => confirmPower('start')}
                style={{ flex: 1 }}
              />
            ) : null}
            {showOnlineControls ? (
              <>
                {canRestart ? (
                  <Button
                    title="Restart"
                    icon="refresh"
                    variant="outline"
                    loading={powerBusy === 'restart'}
                    disabled={anyBusy}
                    onPress={() => confirmPower('restart')}
                    style={{ flex: 1 }}
                  />
                ) : null}
                {canStop ? (
                  <Button
                    title="Stop"
                    icon="stop"
                    variant="danger-outline"
                    loading={powerBusy === 'stop'}
                    disabled={anyBusy}
                    onPress={() => confirmPower('stop')}
                    style={{ flex: 1 }}
                  />
                ) : null}
                {canKill ? (
                  <Button
                    icon="skull-outline"
                    variant="ghost"
                    accessibilityLabel="Force stop server"
                    disabled={anyBusy}
                    onPress={() => confirmPower('kill')}
                  />
                ) : null}
              </>
            ) : null}
            {showTransitionControls ? (
              <>
                <Button title={st.state === 'starting' ? 'Starting…' : 'Stopping…'} loading variant="outline" disabled style={{ flex: 1 }} />
                {canKill ? (
                  <Button
                    icon="skull-outline"
                    variant="ghost"
                    accessibilityLabel="Force stop server"
                    disabled={anyBusy}
                    onPress={() => confirmPower('kill')}
                  />
                ) : null}
              </>
            ) : null}
            {installing ? <Button title="Installing…" loading variant="outline" disabled style={{ flex: 1 }} /> : null}
          </View>
        ) : null}

        {st.state === 'installing' ? (
          <Notice kind="info" text={st.installProgress || server.installProgress || 'Downloading and preparing the server files…'} />
        ) : null}
        {st.state === 'install_failed' ? (
          <Notice
            kind="error"
            text={`Installation failed: ${st.installError || server.installError || 'Unknown error'}. Fix the problem in the web panel and try again.`}
          />
        ) : null}
        {st.lastCrash && st.state === 'offline' && Date.now() - new Date(st.lastCrash.at).getTime() < 10 * 60_000 ? (
          <Notice
            kind="warning"
            text={`The server stopped unexpectedly ${new Date(st.lastCrash.at).toLocaleTimeString()}${st.lastCrash.exitCode !== null ? ` (exit code ${st.lastCrash.exitCode})` : ''}. Check the Console tab for the cause.`}
          />
        ) : null}
      </View>

      {tabs.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.tabBarScroll}
          contentContainerStyle={styles.tabBar}
          accessibilityRole="tablist"
        >
          {tabs.map((t) => {
            const active = activeTab === t.key;
            return (
              <Pressable
                key={t.key}
                onPress={() => setTab(t.key)}
                style={[styles.tabBtn, active && styles.tabBtnActive]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={t.label}
              >
                <Ionicons name={t.icon} size={17} color={active ? colors.accent : colors.muted} />
                <Text style={[styles.tabText, active && styles.tabTextActive]} numberOfLines={1}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      <View style={[styles.content, { paddingBottom: activeTab === 'console' ? Math.max(insets.bottom, 10) : 0 }]}>
        {activeTab === null ? (
          <View style={{ paddingTop: 12 }}>
            <Notice kind="info" text="Your role does not include any tools for this server. Ask the server owner if you need access." />
          </View>
        ) : null}
        {activeTab === 'console' ? <ConsoleTab socket={socket} serverState={st.state} canSend={canSendConsole} /> : null}
        {activeTab === 'performance' ? (
          <View style={{ flex: 1 }}>
            <PerformanceTab serverId={serverId} serverState={st.state} />
          </View>
        ) : null}
        {activeTab === 'players' ? (
          <View style={{ flex: 1 }}>
            <PlayersTab serverId={serverId} serverState={st.state} />
          </View>
        ) : null}
        {activeTab === 'backups' ? (
          <View style={{ flex: 1 }}>
            <BackupsTab serverId={serverId} serverState={st.state} encryptBackups={server.encryptBackups} />
          </View>
        ) : null}
        {activeTab === 'addons' ? (
          <View style={{ flex: 1 }}>
            <AddonsTab serverId={serverId} addonKind={server.addonKind} can={can} />
          </View>
        ) : null}
        {activeTab === 'alerts' ? (
          <View style={{ flex: 1 }}>
            <AlertsTab serverId={serverId} can={can} />
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: space.md, paddingBottom: 8 },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  topTitle: { color: colors.text, fontSize: 19, fontWeight: '800' },
  topSub: { color: colors.muted, fontSize: 12, marginTop: 1 },
  controlPanel: {
    marginHorizontal: space.lg,
    marginBottom: 10,
    padding: space.md,
    gap: 9,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  statsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statText: { color: colors.text2, fontSize: 12.5, fontWeight: '600' },
  playersLine: { color: colors.tealSoft, fontSize: 12.5 },
  powerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  tabBarScroll: { flexGrow: 0, marginHorizontal: space.lg, marginBottom: 8 },
  tabBar: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
    backgroundColor: 'rgba(7, 13, 24, 0.6)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tabBtn: { alignItems: 'center', justifyContent: 'center', paddingVertical: 7, paddingHorizontal: 11, borderRadius: radius.sm + 1, gap: 2, minWidth: 64 },
  tabBtnActive: { backgroundColor: colors.accentBg, borderWidth: 1, borderColor: colors.accentBorder },
  tabText: { color: colors.muted, fontSize: 11.5, fontWeight: '700' },
  tabTextActive: { color: '#ccfbf1' },
  content: { flex: 1, paddingHorizontal: space.lg, minHeight: 0 },
});
