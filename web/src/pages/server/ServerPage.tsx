import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowLeft,
  ArrowRightLeft,
  Bell,
  CalendarClock,
  FileArchive,
  FolderOpen,
  Gauge,
  Globe2,
  Puzzle,
  RefreshCw,
  Server as ServerIcon,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
} from 'lucide-react';
import { api, errorMessage, type Server } from '../../api';
import { ServerPermissionsProvider, useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, LoadingBlock, Notice, PowerButtons, StatusPill, useConfirm, useToast } from '../../ui';
import { formatMb } from '../../format';
import { ConsoleTab } from './ConsoleTab';
import { FilesTab } from './FilesTab';
import { AddonsTab } from './AddonsTab';
import { PlayersTab } from './PlayersTab';
import { BackupsTab } from './BackupsTab';
import { PropertiesTab } from './PropertiesTab';
import { VersionTab } from './VersionTab';
import { ScheduleTab } from './ScheduleTab';
import { ServerSettingsTab } from './SettingsTab';
import { WorldTab } from './WorldTab';
import { PerformanceTab } from './PerformanceTab';
import { ServerSecurityTab } from './SecurityTab';
import { AlertsTab } from './AlertsTab';
import { DatapacksTab } from './DatapacksTab';

type TabId =
  | 'console'
  | 'files'
  | 'addons'
  | 'players'
  | 'backups'
  | 'world'
  | 'datapacks'
  | 'performance'
  | 'alerts'
  | 'security'
  | 'properties'
  | 'version'
  | 'schedule'
  | 'settings';

interface TabDef {
  id: TabId;
  label: string;
  icon: typeof Terminal;
}

export function ServerPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { can: globalCan } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [powerBusy, setPowerBusy] = useState<string | null>(null);

  const res = useResource<{ server: Server }>(() => api.get<{ server: Server }>(`/api/servers/${id}`), [id], { intervalMs: 5000, enabled: Boolean(id) });
  const server = res.data?.server ?? null;
  const serverPermissions = server?.permissions;

  // Shared servers use the effective per-server role returned by the backend; owned servers fall back to the panel role.
  const can = useCallback(
    (permission: string) => {
      if (serverPermissions) return serverPermissions.includes(permission) || serverPermissions.includes('*');
      return globalCan(permission);
    },
    [serverPermissions, globalCan],
  );

  // Every tab and button follows the effective role permissions for this server. The backend enforces the same rules on every request.
  const tabs = useMemo<TabDef[]>(() => {
    const list: TabDef[] = [];
    if (can('server.view')) {
      list.push({ id: 'console', label: 'Console', icon: Terminal });
      list.push({ id: 'performance', label: 'Performance', icon: Gauge });
    }
    if (can('server.files.read')) list.push({ id: 'files', label: 'Files', icon: FolderOpen });
    if (can('server.addons.view') && server?.addonKind) {
      list.push({ id: 'addons', label: server.addonKind === 'mod' ? 'Mods' : 'Plugins', icon: Puzzle });
    }
    if (can('server.players')) list.push({ id: 'players', label: 'Players', icon: Users });
    if (can('server.backups')) list.push({ id: 'backups', label: 'Backups', icon: Archive });
    if (can('server.world')) list.push({ id: 'world', label: 'World', icon: Globe2 });
    if (can('server.datapacks')) list.push({ id: 'datapacks', label: 'Datapacks', icon: FileArchive });
    if (can('server.alerts')) list.push({ id: 'alerts', label: 'Alerts & JVM', icon: Bell });
    if (can('server.security')) list.push({ id: 'security', label: 'Security', icon: ShieldCheck });
    if (can('server.properties')) list.push({ id: 'properties', label: 'Properties', icon: SlidersHorizontal });
    if (can('server.versions')) list.push({ id: 'version', label: 'Version', icon: ArrowRightLeft });
    if (can('server.schedules')) list.push({ id: 'schedule', label: 'Schedules', icon: CalendarClock });
    if (can('server.properties') || can('server.clone') || can('server.delete') || server?.isOwner) {
      list.push({ id: 'settings', label: 'Settings', icon: Settings });
    }
    return list;
  }, [server?.addonKind, server?.isOwner, can]);

  const requestedTab = (searchParams.get('tab') ?? 'console') as TabId;
  const activeTab: TabId | null = tabs.some((t) => t.id === requestedTab) ? requestedTab : (tabs[0]?.id ?? null);

  useEffect(() => {
    document.title = server ? `${server.name} · RealmPanel` : 'RealmPanel';
    return () => {
      document.title = 'RealmPanel';
    };
  }, [server]);

  const setTab = (tab: TabId) => {
    const next = new URLSearchParams(searchParams);
    if (tab === tabs[0]?.id) next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const updateServer = useCallback(
    (next: Server) => {
      res.setData((cur) => ({ server: cur ? { ...cur.server, ...next } : next }));
    },
    [res],
  );

  const power = async (action: 'start' | 'stop' | 'restart' | 'kill') => {
    if (!server) return;
    if (action === 'kill') {
      const ok = await confirm({
        title: `Force kill “${server.name}”?`,
        message: 'Killing stops the server immediately without saving the world. Players may lose recent progress. Use it only if a normal stop does not work.',
        confirmLabel: 'Force kill',
        danger: true,
      });
      if (!ok) return;
    }
    setPowerBusy(action);
    try {
      const r = await api.post<{ server: Server }>(`/api/servers/${server.id}/power`, { action });
      updateServer(r.server);
      toast.success(action === 'kill' ? 'Server force killed' : action === 'stop' ? 'Stopping the server…' : action === 'restart' ? 'Restarting the server…' : 'Starting the server…');
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPowerBusy(null);
    }
  };

  if (!id) return null;

  if (res.loading && !server) {
    return (
      <div className="page">
        <div className="card">
          <LoadingBlock label="Opening server…" />
        </div>
      </div>
    );
  }

  if (!server) {
    return (
      <div className="page">
        <div className="card">
          <EmptyState
            icon={<ServerIcon size={34} />}
            title="Server not found"
            text={res.error && !/not found/i.test(res.error) ? res.error : 'This server does not exist, or it has not been shared with your account. Ask the server owner to grant you access.'}
            action={
              <div className="row">
                <Button variant="outline" icon={<ArrowLeft size={16} />} onClick={() => navigate('/')}>
                  Back to my servers
                </Button>
                {res.error && !/not found/i.test(res.error) && (
                  <Button icon={<RefreshCw size={15} />} onClick={() => void res.reload()}>
                    Try again
                  </Button>
                )}
              </div>
            }
          />
        </div>
      </div>
    );
  }

  const st = server.status;
  const powerAllowed = { start: can('server.start'), stop: can('server.stop'), restart: can('server.restart'), kill: can('server.kill') };
  const canSendCommands = can('server.console');

  return (
    <div className="page">
      <div className="server-header">
        <div className="server-header-top">
          <div className="server-header-title">
            <Link to="/" className="link-back">
              <ArrowLeft size={15} /> My servers
            </Link>
            <div className="server-name-row">
              <span className="server-avatar" aria-hidden="true">
                {server.name.slice(0, 1).toUpperCase()}
              </span>
              <div>
                <h1 className="page-title">{server.name}</h1>
                <div className="server-badges">
                  <Badge tone="teal">{server.typeLabel}</Badge>
                  <Badge tone="slate">{server.versionLabel}</Badge>
                  <Badge tone="slate">Java {server.javaVersion}</Badge>
                  <span className="muted small">Port {server.port}</span>
                  <span className="muted small">Max {formatMb(server.ramMb)} RAM</span>
                  {server.shared && <Badge tone="blue">Shared · {server.roleLabel ?? server.role ?? 'Access'}</Badge>}
                  {server.lockdownMode && <Badge tone="red">Lockdown on</Badge>}
                </div>
              </div>
            </div>
          </div>
          <div className="server-header-power">
            <div className="server-header-status">
              <StatusPill state={st.state} />
              {st.state === 'online' && (
                <span className="muted small">
                  {st.playerCount}/{server.maxPlayers} players
                </span>
              )}
            </div>
            <PowerButtons state={st.state} busy={powerBusy} allowed={powerAllowed} onAction={(a) => void power(a)} size="md" variant="full" />
          </div>
        </div>

        {st.state === 'install_failed' && activeTab !== 'console' && (
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => setTab('console')}>Open console</Button>}>
            Installation failed{server.installError ? `: ${server.installError}` : '.'} Open the Console tab to see details and retry.
          </Notice>
        )}
      </div>

      {tabs.length === 0 ? (
        <div className="card">
          <div className="card-body">
            <EmptyState
              icon={<ShieldCheck size={32} />}
              title="Nothing to show for your role"
              text="Your role can open this server, but none of its sections are allowed. Ask the server owner to give your role more permissions."
            />
          </div>
        </div>
      ) : (
        <>
          <div className="server-tabs" role="tablist" aria-label="Server sections">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button key={t.id} type="button" role="tab" aria-selected={active} className={`server-tab ${active ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                  <Icon size={16} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <ServerPermissionsProvider permissions={server.permissions ?? null}>
            <div className="tab-panel" role="tabpanel">
              {activeTab === 'console' && <ConsoleTab server={server} onServerChange={updateServer} />}
            {activeTab === 'performance' && <PerformanceTab serverId={server.id} />}
            {activeTab === 'files' && <FilesTab server={server} />}
            {activeTab === 'addons' && server.addonKind && <AddonsTab server={server} />}
            {activeTab === 'players' && <PlayersTab server={server} />}
            {activeTab === 'backups' && <BackupsTab server={server} onServerChange={updateServer} />}
            {activeTab === 'world' && <WorldTab server={server} onServerChange={updateServer} />}
            {activeTab === 'datapacks' && <DatapacksTab serverId={server.id} />}
            {activeTab === 'alerts' && <AlertsTab serverId={server.id} />}
            {activeTab === 'security' && <ServerSecurityTab server={server} onServerChange={updateServer} />}
            {activeTab === 'properties' && <PropertiesTab server={server} onServerChange={updateServer} />}
            {activeTab === 'version' && (
              <VersionTab
                server={server}
                onServerChange={(next) => {
                  updateServer(next);
                  void res.reload({ quiet: true });
                }}
                onGoConsole={() => setTab('console')}
              />
            )}
              {activeTab === 'schedule' && <ScheduleTab server={server} />}
              {activeTab === 'settings' && <ServerSettingsTab server={server} onServerChange={updateServer} />}
            </div>
          </ServerPermissionsProvider>
        </>
      )}
      {!canSendCommands && st.state === 'online' && activeTab === 'console' && (
        <p className="muted small" style={{ marginTop: 10 }}>
          Your role can watch this console but cannot type commands.
        </p>
      )}
    </div>
  );
}
