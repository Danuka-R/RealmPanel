import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, getToken, onUnauthorized, setToken, type Health, type TwoFactorStatus, type User } from './api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  needsSetup: boolean;
  health: Health | null;
  twoFactor: TwoFactorStatus | null;
  login: (username: string, password: string, code?: string) => Promise<User>;
  setup: (username: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  refreshMe: () => Promise<void>;
  setUser: (user: User | null) => void;
  setTwoFactor: (status: TwoFactorStatus | null) => void;
  /** True when the signed-in user's role grants the permission. Every permission is also enforced by the backend. */
  can: (permission: string) => boolean;
}

interface MeResponse {
  user: User;
  panelVersion?: string;
  twoFactor?: TwoFactorStatus;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [twoFactor, setTwoFactor] = useState<TwoFactorStatus | null>(null);

  const refreshHealth = useCallback(async () => {
    try {
      const h = await api.get<Health>('/api/health');
      setHealth(h);
      setNeedsSetup(h.needsSetup);
    } catch {
      /* keep the previous health value; the pages show their own connection errors */
    }
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const me = await api.get<MeResponse>('/api/auth/me', undefined, { silentAuth: true });
      setUser(me.user);
      setTwoFactor(me.twoFactor ?? null);
    } catch {
      /* keep the current user; a 401 is handled by the unauthorized listener */
    }
  }, []);

  // Initial session bootstrap: check whether setup is needed and whether the stored token is valid.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const h = await api.get<Health>('/api/health');
        if (cancelled) return;
        setHealth(h);
        setNeedsSetup(h.needsSetup);
        if (!h.needsSetup && getToken()) {
          try {
            const me = await api.get<MeResponse>('/api/auth/me', undefined, { silentAuth: true });
            if (!cancelled) {
              setUser(me.user);
              setTwoFactor(me.twoFactor ?? null);
            }
          } catch {
            setToken(null);
          }
        }
      } catch {
        /* backend unreachable: render the login screen which will show the network error */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // When any API call reports an expired/revoked session, drop back to the login screen.
  useEffect(() => {
    return onUnauthorized(() => {
      setToken(null);
      setUser(null);
      setTwoFactor(null);
    });
  }, []);

  const login = useCallback(async (username: string, password: string, code?: string) => {
    const body: { username: string; password: string; code?: string } = { username, password };
    if (code && code.trim()) body.code = code.trim();
    const res = await api.post<{ token: string; user: User }>('/api/auth/login', body);
    setToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    // The login response carries the user and permissions; fetch the 2FA status quietly for the account page.
    try {
      const status = await api.get<TwoFactorStatus>('/api/auth/2fa/status');
      setTwoFactor(status);
    } catch {
      setTwoFactor(null);
    }
    return res.user;
  }, []);

  const setup = useCallback(async (username: string, password: string) => {
    const res = await api.post<{ token: string; user: User }>('/api/setup', { username, password });
    setToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    try {
      const status = await api.get<TwoFactorStatus>('/api/auth/2fa/status');
      setTwoFactor(status);
    } catch {
      setTwoFactor(null);
    }
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      /* the local session is cleared either way */
    }
    setToken(null);
    setUser(null);
    setTwoFactor(null);
  }, []);

  const can = useCallback(
    (permission: string) => {
      if (!user) return false;
      const perms = user.permissions;
      if (Array.isArray(perms)) return perms.includes(permission) || perms.includes('*');
      // Fallback when a response somehow has no permissions array (older cached tokens): only the setup role is trusted.
      return user.role === 'owner' || user.role === 'admin';
    },
    [user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, needsSetup, health, twoFactor, login, setup, logout, refreshHealth, refreshMe, setUser, setTwoFactor, can }),
    [user, loading, needsSetup, health, twoFactor, login, setup, logout, refreshHealth, refreshMe, can],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Effective permissions for the currently open server (includes per-server sharing grants). */
const ServerPermissionsContext = createContext<string[] | null>(null);

export function ServerPermissionsProvider({ permissions, children }: { permissions: string[] | null; children: ReactNode }) {
  return <ServerPermissionsContext.Provider value={permissions}>{children}</ServerPermissionsContext.Provider>;
}

/**
 * Permission check for components that can render inside a server page.
 * On a server page the backend-provided effective permissions for that server are used;
 * everywhere else this falls back to the signed-in user's global role permissions.
 */
export function useCan(): (permission: string) => boolean {
  const { can } = useAuth();
  const serverPermissions = useContext(ServerPermissionsContext);
  if (!serverPermissions) return can;
  return (permission: string) => serverPermissions.includes(permission) || serverPermissions.includes('*');
}
