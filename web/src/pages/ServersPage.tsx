import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, CircleAlert, Cpu, Plus, Server as ServerIcon, Users } from 'lucide-react';
import { api, errorMessage, type Server } from '../api';
import { useAuth } from '../auth';
import { useResource } from '../hooks';
import { Badge, Button, EmptyState, LoadingBlock, Notice, PowerButtons, ProgressBar, StatusPill, useConfirm, useToast } from '../ui';
import { formatDuration, formatMb } from '../format';

export function ServersPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canCreate = can('server.create');
  const [searchParams] = useSearchParams();
  const driveResult = searchParams.get('drive');
  const driveMessage = searchParams.get('message');

  useEffect(() => {
    document.title = 'My Servers · RealmPanel';
    return () => {
      document.title = 'RealmPanel';
    };
  }, []);

  // When the Google OAuth callback redirects back to the panel in the same tab, continue in Admin → Panel settings.
  useEffect(() => {
    if (!driveResult) return;
    const qs = new URLSearchParams({ tab: 'settings', drive: driveResult });
    if (driveMessage) qs.set('message', driveMessage);
    navigate(`/admin?${qs.toString()}`, { replace: true });
  }, [driveResult, driveMessage, navigate]);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const res = useResource<{ servers: Server[] }>(() => api.get('/api/servers'), [], { intervalMs: 4000 });
  const servers = useMemo(() => res.data?.servers ?? [], [res.data]);

  const summary = useMemo(() => {
    const online = servers.filter((s) => s.status.state === 'online');
    return {
      total: servers.length,
      online: online.length,
      players: online.reduce((n, s) => n + s.status.playerCount, 0),
      ram: online.reduce((n, s) => n + s.status.ramMb, 0),
      ramAllocated: servers.reduce((n, s) => n + s.ramMb, 0),
    };
  }, [servers]);

  const power = async (server: Server, action: 'start' | 'stop' | 'restart' | 'kill') => {
    if (action === 'kill') {
      const ok = await confirm({
        title: `Force kill “${server.name}”?`,
        message: 'Killing stops the server immediately without saving the world. Players may lose recent progress. Use it only if a normal stop does not work.',
        confirmLabel: 'Force kill',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy((b) => ({ ...b, [server.id]: action }));
    try {
      const res2 = await api.post<{ server: Server }>(`/api/servers/${server.id}/power`, { action });
      res.setData((cur) => (cur ? { servers: cur.servers.map((s) => (s.id === server.id ? res2.server : s)) } : cur));
      toast.success(`${server.name}: ${action === 'kill' ? 'force killed' : action === 'stop' ? 'stopping…' : action === 'restart' ? 'restarting…' : 'starting…'}`);
      void res.reload({ quiet: true });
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

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">My Servers</h1>
          <p className="page-subtitle">Start, stop and manage your Minecraft servers.</p>
        </div>
        {canCreate && (
          <Button onClick={() => navigate('/servers/new')} icon={<Plus size={17} />}>
            New Server
          </Button>
        )}
      </div>

      {res.error && !res.data && (
        <Notice
          kind="error"
          action={
            <Button size="sm" variant="outline" onClick={() => void res.reload()}>
              Try again
            </Button>
          }
        >
          {res.error}
        </Notice>
      )}

      {res.loading && !res.data ? (
        <LoadingBlock label="Loading your servers…" />
      ) : servers.length === 0 && !res.error ? (
        <div className="card">
          <EmptyState
            icon={<ServerIcon size={34} />}
            title={canCreate ? 'No servers yet' : 'No servers to show'}
            text={
              canCreate
                ? 'Create your first Minecraft server. Pick Paper, Fabric, Forge, Vanilla or upload your own jar — RealmPanel installs everything for you.'
                : 'Servers shared with your account will appear here. Ask the server owner to share a server with you.'
            }
            action={
              canCreate ? (
                <Button onClick={() => navigate('/servers/new')} icon={<Plus size={17} />} size="lg">
                  Create your first server
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <div className="summary-row" aria-label="Server summary">
            <div className="summary-chip">
              <ServerIcon size={16} />
              <span>
                <strong>{summary.total}</strong> server{summary.total === 1 ? '' : 's'}
              </span>
            </div>
            <div className="summary-chip">
              <Activity size={16} />
              <span>
                <strong>{summary.online}</strong> online
              </span>
            </div>
            <div className="summary-chip">
              <Users size={16} />
              <span>
                <strong>{summary.players}</strong> player{summary.players === 1 ? '' : 's'} online
              </span>
            </div>
            <div className="summary-chip">
              <Cpu size={16} />
              <span>
                <strong>{formatMb(summary.ram)}</strong> used of {formatMb(summary.ramAllocated)}
              </span>
            </div>
          </div>

          <div className="server-grid">
            {servers.map((s) => {
              const st = s.status;
              const installing = s.installState === 'installing' || st.state === 'installing';
              const crashed = st.state === 'offline' && st.lastCrash;
              const serverCan = (permission: string) => (s.permissions ? s.permissions.includes(permission) || s.permissions.includes('*') : can(permission));
              const allowed = { start: serverCan('server.start'), stop: serverCan('server.stop'), restart: serverCan('server.restart'), kill: serverCan('server.kill') };
              return (
                <article
                  key={s.id}
                  className="server-card"
                  role="link"
                  tabIndex={0}
                  aria-label={`Open ${s.name}`}
                  onClick={() => navigate(`/servers/${s.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/servers/${s.id}`);
                    }
                  }}
                >
                  <div className="server-card-head">
                    <div className="server-card-title-wrap">
                      <h2 className="server-card-title">{s.name}</h2>
                      <div className="server-card-tags">
                        <Badge tone="teal">{s.typeLabel}</Badge>
                        <span className="muted small">{s.versionLabel}</span>
                        {s.shared && (
                          <Badge tone="blue">Shared · {s.roleLabel ?? s.role ?? 'Access'}</Badge>
                        )}
                      </div>
                    </div>
                    <StatusPill state={st.state} />
                  </div>

                  <p className="server-card-motd">{s.motd || 'No MOTD set'}</p>

                  {installing ? (
                    <div className="server-card-install">
                      <ProgressBar indeterminate label={s.installProgress || st.installProgress || 'Installing server files…'} />
                      <p className="muted small">The server will be ready to start in a moment.</p>
                    </div>
                  ) : s.installState === 'failed' ? (
                    <Notice kind="error">
                      Installation failed{s.installError ? `: ${s.installError}` : '.'} Open the server to retry.
                    </Notice>
                  ) : crashed ? (
                    <Notice kind="warning">
                      <CircleAlert size={14} /> The server stopped unexpectedly {st.lastCrash ? `(exit code ${st.lastCrash.exitCode ?? 'unknown'})` : ''}. Check the console.
                    </Notice>
                  ) : (
                    <div className="server-card-stats">
                      <div className="mini-stat">
                        <span className="mini-stat-label">Players</span>
                        <span className="mini-stat-value">
                          {st.state === 'online' ? `${st.playerCount} / ${s.maxPlayers}` : `— / ${s.maxPlayers}`}
                        </span>
                      </div>
                      <div className="mini-stat">
                        <span className="mini-stat-label">CPU</span>
                        <span className="mini-stat-value">{st.state === 'online' ? `${Math.round(st.cpuPercent)}%` : '—'}</span>
                      </div>
                      <div className="mini-stat">
                        <span className="mini-stat-label">Memory</span>
                        <span className="mini-stat-value">
                          {st.state === 'online' ? `${formatMb(st.ramMb)} / ${formatMb(s.ramMb)}` : formatMb(s.ramMb)}
                        </span>
                      </div>
                      <div className="mini-stat">
                        <span className="mini-stat-label">Uptime</span>
                        <span className="mini-stat-value">{st.state === 'online' ? formatDuration(st.uptimeSeconds) : '—'}</span>
                      </div>
                    </div>
                  )}

                  <div className="server-card-foot">
                    <span className="muted small mono">Port {s.port}</span>
                    <PowerButtons
                      state={st.state}
                      busy={busy[s.id] ?? null}
                      allowed={allowed}
                      onAction={(action) => void power(s, action)}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
