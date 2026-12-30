import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ApiError,
  checkHealth,
  configureApi,
  errorMessage,
  fetchMe,
  login as apiLogin,
  logout as apiLogout,
  normalizeBaseUrl,
  setUnauthorizedHandler,
} from './api';
import { clearSession, loadSession, rememberLogin, saveSession, updateStoredUser, type StoredSession } from './storage';

interface AuthState {
  /** True while the saved session is being read from secure storage at app start. */
  booting: boolean;
  session: StoredSession | null;
  /** Set when the user was signed out automatically (expired session). */
  expiryNotice: string | null;
  /** True when the signed-in user's role includes the permission key (the backend enforces the same list). */
  can: (permission: string) => boolean;
  signIn: (baseUrl: string, username: string, password: string, code?: string) => Promise<void>;
  signOut: (opts?: { expired?: boolean }) => Promise<void>;
  clearExpiryNotice: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [expiryNotice, setExpiryNotice] = useState<string | null>(null);
  const sessionRef = useRef<StoredSession | null>(null);
  sessionRef.current = session;

  const signOut = useCallback(async (opts?: { expired?: boolean }) => {
    const hadSession = sessionRef.current !== null;
    sessionRef.current = null;
    if (hadSession && !opts?.expired) {
      await apiLogout();
    }
    configureApi('', null);
    await clearSession();
    setSession(null);
    if (opts?.expired) {
      setExpiryNotice('Your session has ended. Please sign in again.');
    }
  }, []);

  // Register the global 401 handler once.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (sessionRef.current) void signOut({ expired: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [signOut]);

  // Restore the saved session from secure storage on start.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await loadSession();
        if (cancelled || !saved) return;
        configureApi(saved.baseUrl, saved.token);
        sessionRef.current = saved;
        setSession(saved);
        // Refresh the profile in the background; a 401 signs the user out through the handler above,
        // any network failure simply keeps the saved session usable for the next attempt.
        void fetchMe()
          .then(async (me) => {
            if (cancelled || sessionRef.current !== saved) return;
            const updated = { ...saved, user: me.user };
            sessionRef.current = updated;
            setSession(updated);
            await updateStoredUser(me.user);
          })
          .catch((err: unknown) => {
            if (err instanceof ApiError && err.status === 401) void signOut({ expired: true });
          });
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const can = useCallback((permission: string) => {
    const perms = sessionRef.current?.user.permissions;
    return Array.isArray(perms) ? perms.includes(permission) : false;
  }, []);

  const signIn = useCallback(async (rawBaseUrl: string, username: string, password: string, code?: string) => {
    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    const name = username.trim();
    if (!name) throw new Error('Enter your username');
    if (!password) throw new Error('Enter your password');

    const health = await checkHealth(baseUrl);
    if (health.needsSetup) {
      throw new Error('This panel has not been set up yet. Open the panel in a web browser and create the administrator account first.');
    }

    try {
      const result = await apiLogin(baseUrl, name, password, code);
      configureApi(baseUrl, result.token);
      const next: StoredSession = { baseUrl, token: result.token, user: result.user, username: result.user.username };
      await saveSession(next);
      await rememberLogin(baseUrl, result.user.username);
      setExpiryNotice(null);
      sessionRef.current = next;
      setSession(next);
    } catch (err) {
      // Two-factor errors keep their code so the sign-in screen can ask for the 6-digit code.
      if (err instanceof ApiError && (err.code === 'TOTP_REQUIRED' || err.code === 'INVALID_TOTP')) throw err;
      if (err instanceof ApiError && err.status === 401) {
        throw new Error('Wrong username or password.');
      }
      if (err instanceof ApiError && err.status === 429) {
        throw new Error(err.message || 'Too many sign-in attempts. Wait a few minutes and try again.');
      }
      throw new Error(errorMessage(err));
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      booting,
      session,
      expiryNotice,
      can,
      signIn,
      signOut,
      clearExpiryNotice: () => setExpiryNotice(null),
    }),
    [booting, session, expiryNotice, can, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
