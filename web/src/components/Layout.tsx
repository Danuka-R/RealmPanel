import { useMemo } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { CircleUser, LayoutGrid, LogOut, Plus, Shield } from 'lucide-react';
import { api, type RolesResponse } from '../api';
import { useAuth } from '../auth';
import { useResource } from '../hooks';

export const BUILTIN_ROLE_LABELS: Record<string, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  moderator: 'Moderator',
  helper: 'Helper',
  viewer: 'Viewer',
  user: 'Member',
};

/** Human-friendly name for a role key, using the live roles list when it is available. */
export function roleDisplayName(key: string | undefined, roles?: Array<{ key: string; name: string }> | null): string {
  if (!key) return 'Member';
  const match = roles?.find((r) => r.key === key);
  if (match) return match.name;
  return BUILTIN_ROLE_LABELS[key] ?? 'Custom role';
}

export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id="rp-brand-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2dd4bf" />
          <stop offset="1" stopColor="#059669" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="#0f1b2d" />
      <path d="M32 9 53 21v22L32 55 11 43V21z" fill="none" stroke="url(#rp-brand-grad)" strokeWidth="4" strokeLinejoin="round" />
      <path d="M32 9v46M11 21l21 12 21-12" fill="none" stroke="url(#rp-brand-grad)" strokeWidth="3" strokeLinejoin="round" opacity=".75" />
      <circle cx="32" cy="33" r="5" fill="#5eead4" />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="brand">
      <BrandMark size={compact ? 26 : 32} />
      {!compact && (
        <span className="brand-text">
          Realm<span>Panel</span>
        </span>
      )}
    </span>
  );
}

export function AppShell() {
  const { user, logout, can } = useAuth();
  const navigate = useNavigate();

  // "Admin Panel" is shown only when the role grants at least one panel-wide permission.
  const hasPanelAccess = Boolean(user?.permissions?.some((p) => p.startsWith('panel.') || p === '*'));
  const canCreate = can('server.create');
  const canListRoles = can('panel.roles') || can('panel.users');
  const rolesRes = useResource<RolesResponse>(() => api.get<RolesResponse>('/api/roles'), [], { enabled: canListRoles });
  const roleName = useMemo(() => roleDisplayName(user?.role, rolesRes.data?.roles), [user?.role, rolesRes.data?.roles]);

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Brand />
        </div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          <div className="nav-section-label">Manage</div>
          <NavLink to="/" end className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <LayoutGrid size={18} />
            <span>My Servers</span>
          </NavLink>
          {canCreate && (
            <NavLink to="/servers/new" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Plus size={18} />
              <span>New Server</span>
            </NavLink>
          )}
          {hasPanelAccess && (
            <>
              <div className="nav-section-label">Administration</div>
              <NavLink to="/admin" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <Shield size={18} />
                <span>Admin Panel</span>
              </NavLink>
            </>
          )}
          <div className="nav-section-label">Account</div>
          <NavLink to="/account" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <CircleUser size={18} />
            <span>Profile &amp; Security</span>
          </NavLink>
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">
              {(user?.username ?? '?').slice(0, 1).toUpperCase()}
            </span>
            <span className="user-chip-text">
              <span className="user-chip-name">{user?.username}</span>
              <span className="user-chip-role">{roleName}</span>
            </span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm btn-block" onClick={() => void handleLogout()}>
            <LogOut size={15} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <header className="mobile-topbar">
        <Brand compact />
        <span className="mobile-topbar-title">RealmPanel</span>
        <button type="button" className="icon-btn" onClick={() => void handleLogout()} aria-label="Sign out" title="Sign out">
          <LogOut size={18} />
        </button>
      </header>

      <main className="main">
        <Outlet />
      </main>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <NavLink to="/" end className={({ isActive }) => `mobile-nav-link ${isActive ? 'active' : ''}`}>
          <LayoutGrid size={20} />
          <span>Servers</span>
        </NavLink>
        {canCreate && (
          <NavLink to="/servers/new" className={({ isActive }) => `mobile-nav-link ${isActive ? 'active' : ''}`}>
            <Plus size={20} />
            <span>New</span>
          </NavLink>
        )}
        {hasPanelAccess && (
          <NavLink to="/admin" className={({ isActive }) => `mobile-nav-link ${isActive ? 'active' : ''}`}>
            <Shield size={20} />
            <span>Admin</span>
          </NavLink>
        )}
        <NavLink to="/account" className={({ isActive }) => `mobile-nav-link ${isActive ? 'active' : ''}`}>
          <CircleUser size={20} />
          <span>Account</span>
        </NavLink>
      </nav>
    </div>
  );
}
