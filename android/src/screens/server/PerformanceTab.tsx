import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Polyline } from 'react-native-svg';
import { errorMessage, getPerformance, type PerformanceResponse, type ServerPhase } from '../../api';
import { Badge, Button, Card, ErrorView, LoadingView, Notice, SectionTitle, formatDateTime, useInterval } from '../../components/ui';
import { colors, radius, space } from '../../theme';

const CHART_W = 300;
const CHART_H = 110;
const CHART_PAD = 6;

function fmt(n: number | null | undefined, digits = 2): string {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : '—';
}

export function PerformanceTab({ serverId, serverState }: { serverId: string; serverState: ServerPhase }) {
  const [data, setData] = useState<PerformanceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      try {
        const res = await getPerformance(serverId, 120);
        setData(res);
        setError(null);
      } catch (err) {
        if (!silent) setError(errorMessage(err));
      }
    },
    [serverId],
  );

  useEffect(() => {
    void load();
  }, [load, serverState]);

  useInterval(
    () => {
      void load(true);
    },
    serverState === 'online' ? 5000 : null,
  );

  const refresh = async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  };

  if (data === null && !error) return <LoadingView label="Loading performance…" />;
  if (data === null && error) return <ErrorView message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const points = data.samples.filter((s) => typeof s.tps === 'number') as Array<{ t: number; tps: number; mspt: number | null }>;
  const tpsColor = (v: number) => (v >= 18 ? colors.green : v >= 12 ? colors.amber : colors.redSoft);
  const yFor = (tps: number) => {
    const clamped = Math.max(0, Math.min(20, tps));
    return CHART_H - CHART_PAD - (clamped / 20) * (CHART_H - CHART_PAD * 2);
  };
  const polyPoints = points
    .map((p, i) => {
      const x = points.length === 1 ? CHART_W / 2 : CHART_PAD + (i / (points.length - 1)) * (CHART_W - CHART_PAD * 2);
      return `${x.toFixed(1)},${yFor(p.tps).toFixed(1)}`;
    })
    .join(' ');
  const latest = data.latestTps ?? (points.length ? points[points.length - 1]!.tps : null);
  const latestTps = latest !== null && latest !== undefined ? Number(latest) : null;

  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} />}
    >
      {error ? <Notice kind="error" text={error} /> : null}

      <Card>
        <SectionTitle
          icon="pulse-outline"
          title="Server performance"
          right={latestTps !== null ? <Badge label={`${latestTps.toFixed(1)} TPS`} tone={latestTps >= 18 ? 'green' : latestTps >= 12 ? 'amber' : 'red'} /> : undefined}
        />
        <View style={styles.statGrid}>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>TPS now</Text>
            <Text style={[styles.statValue, { color: latestTps !== null ? tpsColor(latestTps) : colors.muted }]}>{fmt(data.latestTps, 1)}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Average TPS</Text>
            <Text style={[styles.statValue, { color: data.avgTps !== null ? tpsColor(data.avgTps) : colors.muted }]}>{fmt(data.avgTps, 2)}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Lowest TPS</Text>
            <Text style={[styles.statValue, { color: data.minTps !== null ? tpsColor(data.minTps) : colors.muted }]}>{fmt(data.minTps, 2)}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>MSPT now</Text>
            <Text style={styles.statValue}>{fmt(data.latestMspt, 1)}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Average MSPT</Text>
            <Text style={styles.statValue}>{fmt(data.avgMspt, 1)}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Highest MSPT</Text>
            <Text style={styles.statValue}>{fmt(data.maxMspt, 1)}</Text>
          </View>
        </View>

        <View style={styles.chartWrap}>
          {points.length < 2 ? (
            <Text style={styles.emptyChart}>
              {serverState === 'online'
                ? 'Collecting TPS samples from the server log… The graph appears after a few seconds.'
                : 'Start the server to collect TPS samples. Paper and Purpur report TPS and MSPT in their log.'}
            </Text>
          ) : (
            <Svg width="100%" height={CHART_H} viewBox={`0 0 ${CHART_W} ${CHART_H}`}>
              <Line x1={0} y1={yFor(20)} x2={CHART_W} y2={yFor(20)} stroke={colors.border} strokeWidth={1} />
              <Line x1={0} y1={yFor(10)} x2={CHART_W} y2={yFor(10)} stroke={colors.border} strokeWidth={1} strokeDasharray="4 4" />
              <Line x1={0} y1={yFor(0)} x2={CHART_W} y2={yFor(0)} stroke={colors.border} strokeWidth={1} />
              <Polyline points={polyPoints} fill="none" stroke={colors.accent} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </Svg>
          )}
          {points.length >= 2 ? (
            <View style={styles.chartAxis}>
              <Text style={styles.axisText}>20 TPS</Text>
              <Text style={styles.axisText}>{points.length} samples · newest right</Text>
              <Text style={styles.axisText}>0 TPS</Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.help}>
          TPS is how fast the game runs — 20 is perfect, below 15 means lag. MSPT is the time the server needs for one tick; under 50 ms is healthy.
        </Text>
      </Card>

      <Card>
        <SectionTitle icon="refresh-circle-outline" title="Crash auto-restart" right={data.crashRestartEnabled ? <Badge label="On" tone="green" /> : <Badge label="Off" tone="slate" />} />
        <Text style={styles.help}>
          {data.crashRestartEnabled
            ? `If the server crashes, RealmPanel restarts it automatically — up to ${data.crashRestartMax} time${data.crashRestartMax === 1 ? '' : 's'} in ${data.crashRestartWindowMin} minutes.`
            : 'Automatic restart after a crash is off. You can turn it on in the web panel under Alerts (or on the Alerts tab here).'}
        </Text>
        <View style={styles.restartRow}>
          <Text style={styles.restartLabel}>Automatic restarts used recently</Text>
          <Badge label={`${data.crashRestarts}`} tone={data.crashRestarts > 0 ? 'amber' : 'slate'} />
        </View>
        {data.samples.length > 0 ? (
          <Text style={styles.help}>Latest sample: {formatDateTime(new Date(data.samples[data.samples.length - 1]!.t).toISOString())}</Text>
        ) : null}
        <Button title="Refresh now" icon="refresh" size="sm" variant="outline" onPress={() => void load()} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: space.xxl, gap: 12 },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  statBox: {
    flexGrow: 1,
    flexBasis: '30%',
    minWidth: 96,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 3,
  },
  statLabel: { color: colors.muted, fontSize: 11.5 },
  statValue: { color: colors.text, fontSize: 18, fontWeight: '800' },
  chartWrap: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    padding: 8,
    gap: 4,
  },
  emptyChart: { color: colors.muted, fontSize: 12.5, lineHeight: 18, padding: 12, textAlign: 'center' },
  chartAxis: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 2 },
  axisText: { color: colors.muted, fontSize: 10.5 },
  help: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  restartRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  restartLabel: { color: colors.text2, fontSize: 13.5, flex: 1 },
});
