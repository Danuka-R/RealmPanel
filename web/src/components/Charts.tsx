import { useId } from 'react';

export interface MetricPoint {
  t: number;
  cpu: number;
  ram: number;
}

/**
 * Lightweight dependency-free SVG chart showing CPU (teal) and memory (sky blue)
 * usage over the most recent samples from the server status history.
 */
export function MetricChart({ history, ramLimitMb }: { history: MetricPoint[]; ramLimitMb: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const points = (history ?? []).slice(-90);
  const W = 600;
  const H = 150;
  const PAD_X = 8;
  const PAD_Y = 10;

  if (points.length < 2) {
    return (
      <div className="metric-chart metric-chart-empty">
        <span className="muted small">Collecting CPU and memory samples…</span>
      </div>
    );
  }

  const ramMax = Math.max(ramLimitMb || 0, ...points.map((p) => p.ram), 512);
  const x = (i: number) => PAD_X + (i / Math.max(points.length - 1, 1)) * (W - PAD_X * 2);
  const yCpu = (v: number) => H - PAD_Y - (Math.min(Math.max(v, 0), 100) / 100) * (H - PAD_Y * 2);
  const yRam = (v: number) => H - PAD_Y - (Math.min(Math.max(v, 0), ramMax) / ramMax) * (H - PAD_Y * 2);

  const path = (fn: (v: number) => number, get: (p: MetricPoint) => number) => points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${fn(get(p)).toFixed(1)}`).join(' ');
  const area = (fn: (v: number) => number, get: (p: MetricPoint) => number) =>
    `${path(fn, get)} L${x(points.length - 1).toFixed(1)},${(H - PAD_Y).toFixed(1)} L${x(0).toFixed(1)},${(H - PAD_Y).toFixed(1)} Z`;

  const latest = points[points.length - 1]!;

  return (
    <div className="metric-chart">
      <div className="metric-legend">
        <span className="legend-item">
          <span className="legend-swatch legend-cpu" /> CPU <strong>{Math.round(latest.cpu)}%</strong>
        </span>
        <span className="legend-item">
          <span className="legend-swatch legend-ram" /> Memory <strong>{Math.round(latest.ram)} MB</strong> of {Math.round(ramMax)} MB
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="chart-svg" role="img" aria-label="CPU and memory usage history">
        <defs>
          <linearGradient id={`cpu-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`ram-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={PAD_X} x2={W - PAD_X} y1={PAD_Y + f * (H - PAD_Y * 2)} y2={PAD_Y + f * (H - PAD_Y * 2)} stroke="rgba(148,163,184,0.12)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
        <path d={area(yRam, (p) => p.ram)} fill={`url(#ram-${uid})`} />
        <path d={path(yRam, (p) => p.ram)} fill="none" stroke="#38bdf8" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <path d={area(yCpu, (p) => p.cpu)} fill={`url(#cpu-${uid})`} />
        <path d={path(yCpu, (p) => p.cpu)} fill="none" stroke="#2dd4bf" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

/** Tiny inline bar for percentages (CPU, disk). */
export function UsageBar({ percent, tone = 'teal' }: { percent: number; tone?: 'teal' | 'amber' | 'red' | 'blue' }) {
  const p = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className="usage-bar" role="presentation">
      <div className={`usage-bar-fill usage-${tone}`} style={{ width: `${p}%` }} />
    </div>
  );
}
