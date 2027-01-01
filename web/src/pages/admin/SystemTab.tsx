import { useState, type FormEvent } from 'react';
import { Activity, ArrowDownUp, Cpu, Database, Gauge, HardDrive, Info, MemoryStick, Plus, RefreshCw, ServerCog, Timer, Trash2 } from 'lucide-react';
import { api, errorMessage, type SwapAddResult, type SwapRemoveResult, type SystemStats } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, Field, LoadingBlock, Notice, useConfirm, useToast } from '../../ui';
import { formatDuration, formatMb } from '../../format';
import { UsageBar } from '../../components/Charts';

function gb(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return '0 GB';
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} GB`;
}

function formatSwapSize(mb: number): string {
  const value = Number(mb) / 1024;
  if (!Number.isFinite(value) || value <= 0) return '0 GB';
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(2).replace(/\.?0+$/, '')} GB`;
}

function toneFor(percent: number): 'teal' | 'amber' | 'red' {
  if (percent >= 90) return 'red';
  if (percent >= 75) return 'amber';
  return 'teal';
}

const SWAP_PRESETS = [
  { mb: 1024, label: '1 GB' },
  { mb: 2048, label: '2 GB' },
  { mb: 4096, label: '4 GB' },
] as const;

const SWAP_EXPLANATION =
  'Swap is disk space your VPS uses like extra memory (RAM) when RAM is full. It is much slower than RAM, but it helps stop programs (like Minecraft servers) from crashing when memory runs out. A good starting size is roughly the same as your RAM (for example 2 GB RAM -> 2 GB swap). If swap usage stays high, your VPS needs more RAM.';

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
  const swap = s.swap;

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
                <span className="stat-label">
                  Swap{' '}
                  <span title={SWAP_EXPLANATION} aria-label={SWAP_EXPLANATION}>
                    <Info size={12} className="muted" aria-hidden="true" />
                  </span>
                </span>
                <ArrowDownUp size={16} className="muted" />
              </div>
              {swap.totalMb > 0 ? (
                <>
                  <div className="stat-value">
                    {formatMb(swap.usedMb)} <span className="stat-value-sub">/ {formatMb(swap.totalMb)}</span>
                  </div>
                  <UsageBar percent={swap.percent} tone={toneFor(swap.percent)} />
                  <div className="stat-foot muted small">
                    {Math.round(swap.percent)}% used · {formatMb(swap.freeMb)} free
                  </div>
                </>
              ) : (
                <>
                  <div className="stat-value">
                    0 <span className="stat-value-sub">/ No swap</span>
                  </div>
                  <UsageBar percent={0} tone="teal" />
                  <div className="stat-foot muted small">No swap configured · 0% used</div>
                </>
              )}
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

      <SwapSection stats={s} onChanged={() => void res.reload({ quiet: true })} />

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

function SwapSection({ stats, onChanged }: { stats: SystemStats; onChanged: () => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const swap = stats.swap;

  const [choice, setChoice] = useState<string>('2048');
  const [customGb, setCustomGb] = useState('2');
  const [busy, setBusy] = useState<'add' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const roleAllowed = swap.ownerAdminOnly || user?.role === 'owner' || user?.role === 'admin';
  const systemReady = swap.systemOpsEnabled;
  const canAct = roleAllowed && systemReady;

  const customValue = Number(customGb);
  const requestedMb = choice === 'custom' ? Math.round(customValue * 1024) : Number(choice);
  const validSize = Number.isInteger(requestedMb) && requestedMb >= 256 && requestedMb <= 65536;
  const requestedGb = validSize ? requestedMb / 1024 : 0;
  const requiredGb = requestedGb + 1;
  const diskKnown = stats.diskTotalGb > 0;
  const insufficientSpace = diskKnown && validSize && stats.diskFreeGb < requiredGb;
  const hasSwap = swap.totalMb > 0 || swap.swapfile.exists;
  const existingSizeMb = swap.swapfile.sizeMb ?? (swap.totalMb > 0 ? swap.totalMb : null);
  const willReplace = swap.swapfile.exists && existingSizeMb !== null && Math.round(existingSizeMb) !== requestedMb;

  const addSwap = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!validSize) {
      setError('Enter a swap size between 0.25 GB and 64 GB.');
      return;
    }
    if (insufficientSpace) {
      setError(`Not enough disk space: ${gb(requiredGb)} is needed (swap size + 1 GB safety margin) but only ${gb(stats.diskFreeGb)} is free.`);
      return;
    }
    const sizeMb = requestedMb;
    const sizeLabel = formatSwapSize(sizeMb);
    const replace = willReplace;
    const existingLabel = existingSizeMb !== null ? formatSwapSize(Math.round(existingSizeMb)) : 'another size';
    const ok = await confirm({
      title: hasSwap ? 'Change the swap file?' : 'Add swap to this VPS?',
      confirmLabel: replace ? `Replace swap with ${sizeLabel}` : `Add ${sizeLabel} swap`,
      danger: replace,
      message: (
        <div className="stack" style={{ gap: 10 }}>
          <p>
            <strong>What is swap?</strong> Swap is disk space your VPS uses like extra memory (RAM) when RAM is full. It is slower than RAM, but it helps stop programs (like Minecraft servers) from crashing when memory runs out.
          </p>
          <p>
            This will create <code>/swapfile</code> using <strong>{sizeLabel}</strong> of disk space, format it as swap, turn it on now, and add one entry to <code>/etc/fstab</code> so it is enabled again after every reboot.
          </p>
          <p>
            <strong>Disk space needed:</strong> {sizeLabel} for the swap file plus a 1 GB safety margin. Free disk space right now: {gb(stats.diskFreeGb)}.
          </p>
          {replace && (
            <div className="confirm-warning">
              An existing <code>/swapfile</code> ({existingLabel}) has a different size and will be replaced. The existing swap file will be turned off briefly while the new one is created. Other swap devices or partitions are never touched.
            </div>
          )}
          {!swap.swapfile.exists && swap.totalMb > 0 && (
            <p>
              Swap is currently active on another device or partition. RealmPanel only creates <code>/swapfile</code> and never changes or removes other swap devices.
            </p>
          )}
          <p>
            A good size is roughly the same as your RAM (for example 2 GB RAM → 2 GB swap). If swap usage stays high, your VPS needs more RAM.
          </p>
        </div>
      ),
    });
    if (!ok) return;

    setBusy('add');
    setError(null);
    try {
      const result = await api.post<SwapAddResult>('/api/system/swap', { sizeMb, confirmReplace: replace });
      toast.success(`Swap is now ${formatSwapSize(result.sizeMb)} and will stay on after reboots.`);
      onChanged();
    } catch (err) {
      if ((err as { code?: string }).code === 'SWAP_REPLACE_REQUIRED') {
        const okReplace = await confirm({
          title: 'Replace the existing swap file?',
          confirmLabel: 'Replace /swapfile',
          danger: true,
          message: (
            <div className="stack" style={{ gap: 10 }}>
              <p>
                An existing <code>/swapfile</code> already has a different size. Replacing it will turn off and delete the old swap file and create a new{' '}
                <strong>{sizeLabel}</strong> swap file.
              </p>
              <p>Other swap devices or partitions are never touched. A reboot is not required; the new swap is enabled immediately and stays on after reboots.</p>
            </div>
          ),
        });
        if (okReplace) {
          try {
            const result = await api.post<SwapAddResult>('/api/system/swap', { sizeMb, confirmReplace: true });
            toast.success(`Swap is now ${formatSwapSize(result.sizeMb)} and will stay on after reboots.`);
            onChanged();
          } catch (err2) {
            setError(errorMessage(err2));
            toast.error(errorMessage(err2));
          }
        }
      } else {
        setError(errorMessage(err));
        toast.error(errorMessage(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const removeSwap = async () => {
    if (busy) return;
    const currentSize = existingSizeMb !== null ? formatSwapSize(Math.round(existingSizeMb)) : '';
    const ok = await confirm({
      title: 'Remove swap from this VPS?',
      confirmLabel: 'Remove swap',
      danger: true,
      message: (
        <div className="stack" style={{ gap: 10 }}>
          <p>
            This will turn off and delete the RealmPanel swap file <code>/swapfile</code>
            {currentSize ? ` (${currentSize})` : ''} and remove its entry from <code>/etc/fstab</code>. The disk space will be freed.
          </p>
          <p>
            Swap is disk space used like extra memory when RAM is full. Without it, the VPS has less safety margin, so Minecraft servers or the panel may crash more easily under heavy memory use. A good swap size is roughly the same as your RAM.
          </p>
          <div className="confirm-warning">
            Only <code>/swapfile</code> is removed. Other swap devices or partitions are never touched.
            {!swap.swapfile.exists && swap.totalMb > 0 ? ' Swap currently comes from another device or partition, so it may stay active after this.' : ''}
          </div>
        </div>
      ),
    });
    if (!ok) return;

    setBusy('remove');
    setError(null);
    try {
      await api.delete<SwapRemoveResult>('/api/system/swap');
      toast.success('Swap file /swapfile was removed.');
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid-2">
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ArrowDownUp size={18} /> Swap management
            {hasSwap ? <Badge tone="green">Swap active</Badge> : <Badge tone="slate">No swap</Badge>}
          </h2>
          <p className="card-subtitle">Add a swap file to give the VPS extra breathing room when RAM is full. The swap file lives on disk and stays enabled after reboots.</p>
        </div>
        <div className="card-body stack">
          <div className="kv-list">
            <div className="kv">
              <span className="kv-key">Current swap</span>
              <span className="kv-value">
                {swap.totalMb > 0 ? `${formatMb(swap.usedMb)} used of ${formatMb(swap.totalMb)} (${Math.round(swap.percent)}%)` : 'None (0 / No swap)'}
              </span>
            </div>
            <div className="kv">
              <span className="kv-key">Managed swap file</span>
              <span className="kv-value">
                {swap.swapfile.exists
                  ? `/swapfile (${swap.swapfile.sizeMb !== null ? formatSwapSize(Math.round(swap.swapfile.sizeMb)) : 'size unknown'}) — ${swap.swapfile.active ? 'active' : 'not active'}`
                  : 'Not created'}
              </span>
            </div>
            <div className="kv">
              <span className="kv-key">Free disk space</span>
              <span className="kv-value">{gb(stats.diskFreeGb)}</span>
            </div>
          </div>

          {swap.totalMb > 0 && !swap.swapfile.exists && !swap.swapfile.active && (
            <Notice kind="info">
              Swap is currently provided by another device or partition. RealmPanel only manages <code>/swapfile</code> and never touches other swap devices.
            </Notice>
          )}
          {!roleAllowed && (
            <Notice kind="info">
              Only an <strong>Owner</strong> or <strong>Admin</strong> can add or remove swap.
            </Notice>
          )}
          {roleAllowed && !systemReady && (
            <Notice kind="warning">
              System changes are disabled in this environment. Adding or removing swap needs the RealmPanel system helper on a Linux VPS.
            </Notice>
          )}
          {error && <Notice kind="error">{error}</Notice>}

          {roleAllowed && (
            <form onSubmit={(e) => void addSwap(e)} className="stack">
              <div className="field">
                <span className="field-label">Swap size</span>
                <div className="swap-choice-row" role="group" aria-label="Swap size">
                  {SWAP_PRESETS.map((preset) => (
                    <Button
                      key={preset.mb}
                      type="button"
                      size="sm"
                      variant={choice === String(preset.mb) ? 'primary' : 'outline'}
                      onClick={() => setChoice(String(preset.mb))}
                      disabled={!canAct || busy !== null}
                      aria-pressed={choice === String(preset.mb)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant={choice === 'custom' ? 'primary' : 'outline'}
                    onClick={() => setChoice('custom')}
                    disabled={!canAct || busy !== null}
                    aria-pressed={choice === 'custom'}
                  >
                    Custom
                  </Button>
                </div>
              </div>

              {choice === 'custom' && (
                <Field label="Custom swap size (GB)" htmlFor="swap-custom-gb" hint="Between 0.25 GB and 64 GB.">
                  <input
                    id="swap-custom-gb"
                    className="input"
                    type="number"
                    min={0.25}
                    max={64}
                    step={0.25}
                    value={customGb}
                    onChange={(e) => setCustomGb(e.target.value)}
                    disabled={!canAct || busy !== null}
                  />
                </Field>
              )}

              <p className="muted small">
                Selected: <strong>{validSize ? formatSwapSize(requestedMb) : 'invalid size'}</strong> · Disk space needed:{' '}
                <strong>{validSize ? gb(requiredGb) : '—'}</strong> ({validSize ? formatSwapSize(requestedMb) : 'swap'} + 1 GB safety margin) · Free: {gb(stats.diskFreeGb)}
              </p>
              {!validSize && <Notice kind="error">Enter a custom size between 0.25 GB and 64 GB.</Notice>}
              {insufficientSpace && (
                <Notice kind="warning">
                  Not enough disk space. Free at least {gb(requiredGb)} (the swap size plus 1 GB safety margin); only {gb(stats.diskFreeGb)} is free.
                </Notice>
              )}
              {willReplace && (
                <Notice kind="warning">
                  A different-sized <code>/swapfile</code> already exists{existingSizeMb !== null ? ` (${formatSwapSize(Math.round(existingSizeMb))})` : ''}. Adding swap will ask you to confirm replacing it.
                </Notice>
              )}

              <div className="row wrap">
                <Button
                  type="submit"
                  loading={busy === 'add'}
                  disabled={!canAct || !validSize || insufficientSpace || busy !== null}
                  icon={<Plus size={16} />}
                >
                  {hasSwap ? 'Add / change swap' : 'Add swap'}
                </Button>
                {hasSwap && (
                  <Button
                    type="button"
                    variant="danger-outline"
                    loading={busy === 'remove'}
                    disabled={!canAct || busy !== null}
                    icon={<Trash2 size={15} />}
                    onClick={() => void removeSwap()}
                  >
                    Remove swap
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Info size={18} /> What is swap?
          </h2>
        </div>
        <div className="card-body stack">
          <p className="muted small" style={{ margin: 0 }}>
            Swap is disk space your VPS uses like extra memory (RAM) when RAM is full. It is much slower than RAM, but it helps stop programs from crashing when memory runs out.
          </p>
          <ul className="swap-info-list">
            <li>
              <strong>Good starting size:</strong> roughly the same as your RAM — for example 2 GB RAM → 2 GB swap. Swap is a safety net, not a speed boost.
            </li>
            <li>
              <strong>If swap stays busy:</strong> persistently high swap usage means your VPS needs more RAM, because disk is much slower than memory.
            </li>
            <li>
              <strong>Survives reboots:</strong> RealmPanel adds one <code>/etc/fstab</code> entry so the swap file is turned back on after every reboot.
            </li>
            <li>
              <strong>Disk space:</strong> keep at least 1 GB free beyond the swap size. RealmPanel refuses to create swap if the VPS does not have enough free disk space.
            </li>
            <li>
              <strong>Safe and separate:</strong> RealmPanel only manages <code>/swapfile</code>. Other swap devices or partitions are never changed or removed.
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}
