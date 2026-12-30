import { Activity, Cpu, Database, Gauge, HardDrive, MemoryStick, RefreshCw, ServerCog, Timer } from 'lucide-react';
import { api, type SystemStats } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, LoadingBlock, Notice } from '../../ui';
import { formatDuration, formatMb } from '../../format';
import { UsageBar } from '../../components/Charts';

function gb(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return '0 GB';
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} GB`;
}

function toneFor(percent: number): 'teal' | 'amber' | 'red' {
  if (percent >= 90) return 'red';
  if (percent >= 75) return 'amber';
  return 'teal';
}

export function SystemTab() {
  const res = useResource<SystemStats>(() => api.get<SystemStats>('/api/system/stats'), [], { intervalMs: 5000 });
  const s = res.data;

  if (res.loading && !s) {
    return (
      <div className="card">
        <LoadingBlock label="Reading VPS statistics…" />
      </div>
    );
  }

  if (res.error && !s) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            Could not load VPS statistics: {res.error}
          </Notice>
        </div>
      </div>
    );
  }

  if (!s) return null;

  const memPercent = s.totalMemMb > 0 ? (s.usedMemMb / s.totalMemMb) * 100 : 0;
  const diskPercent = s.diskUsePercent ?? (s.diskTotalGb > 0 ? (s.diskUsedGb / s.diskTotalGb) * 100 : 0);

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Gauge size={18} /> VPS overview
              <span className="live-dot" title="Updates every 5 seconds" />
            </h2>
            <p className="card-subtitle">
              Live resource usage of the machine running RealmPanel ({s.hostname}). Refreshes automatically every 5 seconds while this tab is open.
            </p>
          </div>
          <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {s.docker.runtime !== 'docker' ? (
            <Notice kind="warning">
              RealmPanel is running in <strong>simulation mode</strong> (<code>REALMPANEL_RUNTIME=fake</code>). Minecraft servers are not actually started with Docker. Remove that variable from the service and restart RealmPanel to use real containers.
            </Notice>
          ) : !s.docker.ok ? (
            <Notice kind="error">
              <strong>Docker is not reachable.</strong> RealmPanel cannot start or manage Minecraft containers until the Docker service is running. Check it on the VPS with <code>sudo systemctl status docker</code>.
            </Notice>
          ) : null}

          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-card-top">
                <span className="stat-label">CPU usage</span>
                <Cpu size={16} className="muted" />
              </div>
              <div className="stat-value">
                {Math.round(s.cpuPercent)}
                <span className="stat-value-unit">%</span>
              </div>
              <UsageBar percent={s.cpuPercent} tone={toneFor(s.cpuPercent)} />
              <div className="stat-foot muted small">
                {s.cpuCount} vCPU{s.cpuCount === 1 ? '' : 's'} · load {s.loadAvg.map((n) => n.toFixed(2)).join(' / ')}
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-card-top">
                <span className="stat-label">Memory</span>
                <MemoryStick size={16} className="muted" />
              </div>
              <div className="stat-value">
                {formatMb(s.usedMemMb)} <span className="stat-value-sub">/ {formatMb(s.totalMemMb)}</span>
              </div>
              <UsageBar percent={memPercent} tone={toneFor(memPercent)} />
              <div className="stat-foot muted small">{formatMb(Math.max(0, s.totalMemMb - s.usedMemMb))} free · {Math.round(memPercent)}% used</div>
            </div>

            <div className="stat-card">
              <div className="stat-card-top">
                <span className="stat-label">Disk</span>
                <HardDrive size={16} className="muted" />
              </div>
              <div className="stat-value">
                {gb(s.diskUsedGb)} <span className="stat-value-sub">/ {gb(s.diskTotalGb)}</span>
              </div>
              <UsageBar percent={diskPercent} tone={toneFor(diskPercent)} />
              <div className="stat-foot muted small">{gb(s.diskFreeGb)} free · {Math.round(diskPercent)}% used</div>
            </div>

            <div className="stat-card">
              <div className="stat-card-top">
                <span className="stat-label">Uptime</span>
                <Timer size={16} className="muted" />
              </div>
              <div className="stat-value stat-value-sm">{formatDuration(s.uptimeSeconds)}</div>
              <div className="stat-foot muted small">Since the VPS last booted</div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ServerCog size={18} /> Machine
            </h2>
          </div>
          <div className="card-body">
            <div className="kv-list">
              <div className="kv">
                <span className="kv-key">Hostname</span>
                <span className="kv-value mono">{s.hostname}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Operating system</span>
                <span className="kv-value">
                  {s.platform} · {s.arch}
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">Processor</span>
                <span className="kv-value">
                  {s.cpuModel || 'Unknown'} ({s.cpuCount} cores)
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">Load average</span>
                <span className="kv-value mono">{s.loadAvg.length ? s.loadAvg.map((n) => n.toFixed(2)).join('  ') : '—'}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Total memory</span>
                <span className="kv-value">{formatMb(s.totalMemMb)}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Disk size</span>
                <span className="kv-value">{gb(s.diskTotalGb)}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Database size={18} /> RealmPanel
            </h2>
          </div>
          <div className="card-body">
            <div className="kv-list">
              <div className="kv">
                <span className="kv-key">Panel version</span>
                <span className="kv-value">v{s.panelVersion}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Node.js</span>
                <span className="kv-value mono">{s.nodeVersion}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Data folder</span>
                <span className="kv-value mono small">{s.dataDir}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Container runtime</span>
                <span className="kv-value">
                  {s.docker.runtime === 'docker' ? (
                    s.docker.ok ? (
                      <>
                        Docker <Badge tone="green">Healthy</Badge> {s.docker.version ? <span className="mono small">{s.docker.version}</span> : null}
                      </>
                    ) : (
                      <>
                        Docker <Badge tone="red">Not reachable</Badge>
                      </>
                    )
                  ) : (
                    <Badge tone="amber">Simulation mode — no Docker</Badge>
                  )}
                </span>
              </div>
              <div className="kv">
                <span className="kv-key">CPU load (1 / 5 / 15 min)</span>
                <span className="kv-value mono">{s.loadAvg.map((n) => n.toFixed(2)).join(' / ') || '—'}</span>
              </div>
              <div className="kv">
                <span className="kv-key">Memory in use</span>
                <span className="kv-value">
                  <Activity size={13} /> {formatMb(s.usedMemMb)} of {formatMb(s.totalMemMb)} ({Math.round(memPercent)}%)
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>

      <p className="muted small">
        Tip: if memory or disk usage stays above 90%, stop unused servers, delete old backups or upgrade your VPS. CPU load above the number of vCPUs ({s.cpuCount}) means the machine is busy.
      </p>
    </div>
  );
}
