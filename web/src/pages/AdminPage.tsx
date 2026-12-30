import { useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Activity, ArrowUpCircle, ScrollText, Settings, Shield, ShieldCheck, UserCog, Users as UsersIcon } from 'lucide-react';
import { useAuth } from '../auth';
import { UsersTab } from './admin/UsersTab';
import { RolesTab } from './admin/RolesTab';
import { AuditTab } from './admin/AuditTab';
import { SecurityTab } from './admin/SecurityTab';
import { UpdateTab } from './admin/UpdateTab';
import { PanelSettingsTab } from './admin/PanelSettingsTab';
import { SystemTab } from './admin/SystemTab';

type AdminTab = 'users' | 'roles' | 'audit' | 'security' | 'update' | 'settings' | 'system';

const TABS: Array<{ id: AdminTab; label: string; icon: typeof UsersIcon; allowed: (can: (p: string) => boolean) => boolean }> = [
  { id: 'users', label: 'Users', icon: UsersIcon, allowed: (can) => can('panel.users') },
  { id: 'roles', label: 'Roles', icon: UserCog, allowed: (can) => can('panel.roles') || can('panel.users') },
  { id: 'audit', label: 'Audit log', icon: ScrollText, allowed: (can) => can('panel.audit') },
  { id: 'security', label: 'Security', icon: ShieldCheck, allowed: (can) => can('panel.security') },
  { id: 'update', label: 'Panel update', icon: ArrowUpCircle, allowed: (can) => can('panel.update') },
  { id: 'settings', label: 'Panel settings', icon: Settings, allowed: (can) => can('panel.settings') },
  { id: 'system', label: 'VPS stats', icon: Activity, allowed: (can) => can('panel.settings') },
];

export function AdminPage() {
  const { can } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const visibleTabs = useMemo(() => TABS.filter((t) => t.allowed(can)), [can]);
  const requested = searchParams.get('tab') as AdminTab | null;
  const activeTab: AdminTab | null = useMemo(() => {
    if (requested && visibleTabs.some((t) => t.id === requested)) return requested;
    return visibleTabs[0]?.id ?? null;
  }, [requested, visibleTabs]);

  useEffect(() => {
    document.title = 'Admin Panel · RealmPanel';
    return () => {
      document.title = 'RealmPanel';
    };
  }, []);

  const setTab = (tab: AdminTab) => {
    const next = new URLSearchParams(searchParams);
    const first = visibleTabs[0]?.id;
    if (tab === first) next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // Only roles with at least one panel-wide permission may open this area. The backend enforces the same rules on every admin API.
  if (visibleTabs.length === 0) {
    return (
      <div className="page">
        <div className="card">
          <div className="card-body">
            <h1 className="page-title">Administrators only</h1>
            <p className="muted">Your role does not include any panel administration permissions.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Shield size={24} /> Admin Panel
          </h1>
          <p className="page-subtitle">
            Manage users, roles, security, panel updates and settings. Admin tools never expose other users&apos; servers, files or consoles.
          </p>
        </div>
      </div>

      <div className="server-tabs" role="tablist" aria-label="Admin sections">
        {visibleTabs.map((t) => {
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

      <div className="tab-panel" role="tabpanel">
        {activeTab === 'users' && <UsersTab />}
        {activeTab === 'roles' && <RolesTab />}
        {activeTab === 'audit' && <AuditTab />}
        {activeTab === 'security' && <SecurityTab />}
        {activeTab === 'update' && <UpdateTab />}
        {activeTab === 'settings' && <PanelSettingsTab />}
        {activeTab === 'system' && <SystemTab />}
      </div>
    </div>
  );
}
