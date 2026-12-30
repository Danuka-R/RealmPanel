import * as SecureStore from 'expo-secure-store';
import type { User } from './api';

const KEYS = {
  baseUrl: 'realmpanel.baseUrl',
  token: 'realmpanel.token',
  user: 'realmpanel.user',
  username: 'realmpanel.username',
} as const;

export interface StoredSession {
  baseUrl: string;
  token: string;
  user: User;
  username: string;
}

async function safeGet(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

export async function loadSession(): Promise<StoredSession | null> {
  const [baseUrl, token, userRaw, username] = await Promise.all([
    safeGet(KEYS.baseUrl),
    safeGet(KEYS.token),
    safeGet(KEYS.user),
    safeGet(KEYS.username),
  ]);
  if (!baseUrl || !token || !userRaw) return null;
  try {
    const user = JSON.parse(userRaw) as User;
    if (!user || typeof user.id !== 'string' || typeof user.username !== 'string') return null;
    return { baseUrl, token, user, username: username ?? user.username };
  } catch {
    return null;
  }
}

export async function saveSession(session: StoredSession): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(KEYS.baseUrl, session.baseUrl),
    SecureStore.setItemAsync(KEYS.token, session.token),
    SecureStore.setItemAsync(KEYS.user, JSON.stringify(session.user)),
    SecureStore.setItemAsync(KEYS.username, session.username),
  ]);
}

export async function updateStoredUser(user: User): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEYS.user, JSON.stringify(user));
  } catch {
    /* non-fatal */
  }
}

export async function clearSession(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(KEYS.token).catch(() => undefined),
    SecureStore.deleteItemAsync(KEYS.user).catch(() => undefined),
  ]);
}

/** Last panel address + username typed by the user, used to prefill the sign-in form. */
export async function loadLastLogin(): Promise<{ baseUrl: string; username: string }> {
  const [baseUrl, username] = await Promise.all([safeGet(KEYS.baseUrl), safeGet(KEYS.username)]);
  return { baseUrl: baseUrl ?? '', username: username ?? '' };
}

/** Remembers the address even after signing out so the next login is quicker. */
export async function rememberLogin(baseUrl: string, username: string): Promise<void> {
  try {
    await Promise.all([SecureStore.setItemAsync(KEYS.baseUrl, baseUrl), SecureStore.setItemAsync(KEYS.username, username)]);
  } catch {
    /* non-fatal */
  }
}
