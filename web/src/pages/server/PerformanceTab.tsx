import { useId } from 'react';
import { Activity, Gauge, HeartPulse, RefreshCw, RotateCcw } from 'lucide-react';
import { api, type PerformanceResponse, type TpsSample } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, LoadingBlock, Notice } from '../../ui';

function TpsChart({ samples }: { samples: TpsSample[] }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const pts = samples.filter((s) => s.tps !== null);
  const W = 620;
  const H = 170;
  const PAD_X = 34;
  const PAD_Y = 12;
  if (pts.length < 2) {
    return (
      <div className="metric-chart metric-chart-empty">
        <span className="muted small">Waiting for TPS samples — start the server and come back in a minute. RealmPanel asks Paper for TPS and MSPT every few seconds.</span>
      </div>
    );
  }
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const x = (t: number) => PAD_X + ((t - t0) / Math.max(t1 - t0, 1)) * (W - PAD_X - 10);
  const y = (tps: number) => H - PAD_Y - (Math.min(Math.max(tps, 0), 20) / 20) * (H - PAD_Y * 2);
  const line = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.tps ?? 0).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  const below = last.tps !== null && last.tps < 15;
  return (
    <div className="metric-chart" style={{ padding: 8 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="TPS over time" style={{ width: '100%', height: 'auto', display: 'block' }}>
        {[5, 10, 15, 20].map((v) => (
          <g key={v}>
            <line x1={PAD_X} x2={W - 10} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={v === 20 ? 0.35 : 0.12} strokeDasharray={v === 20 ? undefined : '3 4'} />
            <text x={PAD_X - 6} y={y(v) + 4} textAnchor="end" fontSize={10} fill="currentColor" opacity={0.6}>
              {v}
            </text>
          </g>
        ))}
        <polyline points={line} fill="none" stroke={below ? '#f59e0b' : '#14b8a6'} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(last.t)} cy={y(last.tps ?? 0)} r={4} fill={below ? '#f59e0b' : '#14b8a6'} />
        <defs>
          <linearGradient id={`tpsfill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={below ? '#f59e0b' : '#14b8a6'} stopOpacity="0.28" />
            <stop offset="100%" stopColor={below ? '#f59e0b' : '#14b8a6'} stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon
          points={`${x(t0).toFixed(1)},${(H - PAD_Y).toFixed(1)} ${line} ${x(t1).toFixed(1)},${(H - PAD_Y).toFixed(1)}`}
          fill={`url(#tpsfill-${uid})`}
        />
      </svg>
    </div>
  );
}

function fmt(v: number | null | undefined, digits = 1): string {
  return v === null || v === undefined ? '—' : v.toFixed(digits);
}

export function PerformanceTab({ serverId }: { serverId: string }) {
  const res = useResource<PerformanceResponse>(() => api.get<PerformanceResponse>(`/api/servers/${serverId}/performance`, { limit: 180 }), [serverId], {
    intervalMs: 10000,
  });
  const p = res.data;

  if (res.loading && !p) {
    return (
      <div className="card">
        <LoadingBlock label="Loading performance data…" />
      </div>
    );
  }
  if (!p) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error || 'Could not load performance data.'}
          </Notice>
        </div>
      </div>
    );
  }

  const latestTps = p.latestTps;
  const tpsTone = latestTps === null ? 'slate' : latestTps >= 19 ? 'green' : latestTps >= 15 ? 'amber' : 'red';

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Gauge size={18} /> Performance (TPS &amp; MSPT)
              {latestTps !== null && <Badge tone={tpsTone}>{latestTps.toFixed(1)} TPS</Badge>}
              {!p.running && <Badge tone="slate">Server stopped</Badge>}
            </h2>
            <p className="card-subtitle">
              TPS is how fast the game is ticking — 20 is perfect, below 15 players feel lag. MSPT is how many milliseconds one tick takes; under 50 ms keeps 20 TPS. RealmPanel
              asks the running server for TPS and MSPT every few seconds, so values appear shortly after it starts.
            </p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading} onClick={() => void res.reload()}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {!p.running && p.samples.length === 0 && (
            <Notice kind="info">The server is stopped. Start it and the TPS graph will fill in automatically.</Notice>
          )}
          <div className="stat-grid">
            <div className="mini-stat">
              <span className="mini-stat-label">Latest TPS</span>
              <span className="mini-stat-value">{fmt(p.latestTps, 2)}</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Average TPS</span>
              <span className="mini-stat-value">{fmt(p.avgTps, 2)}</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Lowest TPS</span>
              <span className="mini-stat-value">{fmt(p.minTps, 2)}</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Latest MSPT</span>
              <span className="mini-stat-value">{p.latestMspt === null ? '—' : `${p.latestMspt.toFixed(1)} ms`}</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Average MSPT</span>
              <span className="mini-stat-value">{p.avgMspt === null ? '—' : `${p.avgMspt.toFixed(1)} ms`}</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Peak MSPT</span>
              <span className="mini-stat-value">{p.maxMspt === null ? '—' : `${p.maxMspt.toFixed(1)} ms`}</span>
            </div>
          </div>
          <TpsChart samples={p.samples} />
          <p className="muted small">
            {p.samples.length} sample{p.samples.length === 1 ? '' : 's'} recorded. The newest sample is on the right.
          </p>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <HeartPulse size={18} /> Crash recovery
            {p.crashRestartEnabled ? <Badge tone="green">Auto-restart on</Badge> : <Badge tone="slate">Auto-restart off</Badge>}
          </h2>
          <p className="card-subtitle">
            If the server process crashes unexpectedly (and was not stopped from the panel), RealmPanel can start it again automatically, up to a limit per time window.
          </p>
        </div>
        <div className="card-body stack">
          <div className="kv-list kv-list-2col">
            <div className="kv">
              <span className="kv-key">Automatic restarts</span>
              <span className="kv-value">{p.crashRestartEnabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Maximum restarts</span>
              <span className="kv-value">
                {p.crashRestartMax} per {p.crashRestartWindowMin} minute{p.crashRestartWindowMin === 1 ? '' : 's'}
              </span>
            </div>
            <div className="kv">
              <span className="kv-key">Restarts so far</span>
              <span className="kv-value">
                <RotateCcw size={14} /> {p.crashRestarts}
              </span>
            </div>
            <div className="kv">
              <span className="kv-key">Server state</span>
              <span className="kv-value">{p.running ? 'Running' : 'Stopped'}</span>
            </div>
          </div>
          <p className="muted small">
            <Activity size={13} /> Change crash auto-restart in the <strong>Alerts</strong> tab.
          </p>
        </div>
      </div>
    </div>
  );
}
