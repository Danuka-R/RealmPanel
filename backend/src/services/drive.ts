import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError, badRequest, conflict } from '../errors.js';
import type { AppContext } from '../context.js';
import { generateToken, sha256Hex, SecretBox } from '../crypto.js';
import { nowIso, sleep } from '../util.js';

const KEYS = {
  clientId: 'drive_client_id',
  clientSecret: 'drive_client_secret',
  refreshToken: 'drive_refresh_token',
  accessToken: 'drive_access_token',
  accessExpiresAt: 'drive_access_expires_at',
  email: 'drive_email',
  connectedAt: 'drive_connected_at',
  folderId: 'drive_folder_id',
  publicUrl: 'panel_public_url',
} as const;

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
export const DRIVE_FOLDER_NAME = 'RealmPanel Backups';

export interface DriveStatus {
  configured: boolean;
  connected: boolean;
  email: string | null;
  connectedAt: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  redirectUri: string;
  publicUrl: string | null;
  scope: string;
  apiError?: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/**
 * Google Drive integration using OAuth 2.0 (Authorization Code + PKCE) with the drive.file scope only.
 * Tokens and the OAuth client secret are encrypted with AES-256-GCM before being stored in SQLite
 * and are never returned by any API endpoint.
 */
export class DriveService {
  constructor(private readonly ctx: AppContext) {}

  private get settings() {
    return this.ctx.settings;
  }

  private decrypt(value: string | null): string | null {
    if (!value) return null;
    if (SecretBox.isEncrypted(value)) {
      try {
        return this.ctx.secretBox.decrypt(value);
      } catch {
        return null;
      }
    }
    return value;
  }

  getClientId(): string | null {
    const id = this.settings.get(KEYS.clientId)?.trim();
    return id ? id : null;
  }

  getClientSecret(): string | null {
    return this.decrypt(this.settings.get(KEYS.clientSecret));
  }

  isConfigured(): boolean {
    return Boolean(this.getClientId() && this.getClientSecret());
  }

  isConnected(): boolean {
    return Boolean(this.decrypt(this.settings.get(KEYS.refreshToken)));
  }

  getPublicUrl(): string | null {
    const v = this.settings.get(KEYS.publicUrl)?.trim();
    return v ? v.replace(/\/+$/, '') : null;
  }

  getRedirectUri(origin: string): string {
    const base = this.getPublicUrl() || origin.replace(/\/+$/, '');
    return `${base}/api/drive/callback`;
  }

  getStatus(origin: string): DriveStatus {
    const status: DriveStatus = {
      configured: this.isConfigured(),
      connected: this.isConnected(),
      email: this.decrypt(this.settings.get(KEYS.email)),
      connectedAt: this.settings.get(KEYS.connectedAt),
      clientId: this.getClientId(),
      hasClientSecret: Boolean(this.getClientSecret()),
      redirectUri: this.getRedirectUri(origin),
      publicUrl: this.getPublicUrl(),
      scope: DRIVE_SCOPE,
    };
    return status;
  }

  /** Stores the OAuth client credentials. clientSecret === undefined keeps the existing secret. */
  setClientConfig(clientId: string, clientSecret?: string | null): void {
    this.settings.set(KEYS.clientId, clientId.trim());
    if (clientSecret !== undefined) {
      if (clientSecret === null || clientSecret === '') this.settings.delete(KEYS.clientSecret);
      else this.settings.set(KEYS.clientSecret, this.ctx.secretBox.encrypt(clientSecret.trim()));
    }
  }

  setPublicUrl(url: string | null): void {
    if (url) this.settings.set(KEYS.publicUrl, url.replace(/\/+$/, ''));
    else this.settings.delete(KEYS.publicUrl);
  }

  buildAuthUrl(userId: string, origin: string): { url: string; redirectUri: string } {
    const clientId = this.getClientId();
    if (!clientId || !this.getClientSecret()) {
      throw badRequest('Google Drive is not configured. Add your Google OAuth Client ID and secret first.', 'DRIVE_NOT_CONFIGURED');
    }
    const redirectUri = this.getRedirectUri(origin);
    const state = generateToken(24);
    const verifier = generateToken(48);
    const challenge = sha256Hex(verifier).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const expires = new Date(this.ctx.now().getTime() + 10 * 60 * 1000).toISOString();
    this.ctx.db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(nowIso(this.ctx.now()));
    this.ctx.db
      .prepare('INSERT INTO oauth_states (state, user_id, redirect_uri, code_verifier, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(state, userId, redirectUri, verifier, expires);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return { url: `${AUTH_ENDPOINT}?${params.toString()}`, redirectUri };
  }

  private async tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
    let res: Response;
    try {
      res = await this.ctx.fetchImpl(TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(body).toString(),
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      throw new HttpError(502, `Could not reach Google: ${(err as Error).message}`, 'DRIVE_UNREACHABLE');
    }
    const data = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok || data.error) {
      throw new HttpError(400, `Google rejected the token request: ${data.error_description || data.error || res.status}`, 'DRIVE_TOKEN_ERROR');
    }
    return data;
  }

  /** Completes the OAuth flow. The state is single-use, short-lived and bound to the admin who started it. */
  async handleOAuthCallback(code: string, state: string): Promise<{ email: string | null; userId: string }> {
    const row = this.ctx.db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state) as
      | { state: string; user_id: string; redirect_uri: string; code_verifier: string; expires_at: string }
      | undefined;
    if (!row) throw badRequest('Invalid or already used OAuth state. Start the connection again from panel settings.', 'OAUTH_STATE');
    this.ctx.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
    if (row.expires_at < nowIso(this.ctx.now())) throw badRequest('The Google sign-in request expired. Please try again.', 'OAUTH_EXPIRED');

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    if (!clientId || !clientSecret) throw badRequest('Google Drive OAuth client is not configured', 'DRIVE_NOT_CONFIGURED');

    const tokens = await this.tokenRequest({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: row.redirect_uri,
      grant_type: 'authorization_code',
      code_verifier: row.code_verifier,
    });
    if (!tokens.access_token) throw badRequest('Google did not return an access token', 'DRIVE_TOKEN_ERROR');
    if (tokens.scope && !tokens.scope.split(' ').includes(DRIVE_SCOPE)) {
      throw badRequest('Google did not grant the drive.file scope. Please allow the requested permission.', 'DRIVE_SCOPE');
    }
    const existingRefresh = this.decrypt(this.settings.get(KEYS.refreshToken));
    const refreshToken = tokens.refresh_token || existingRefresh;
    if (!refreshToken) throw badRequest('Google did not return a refresh token. Remove RealmPanel from your Google account permissions and connect again.', 'DRIVE_TOKEN_ERROR');

    const expiresAt = new Date(this.ctx.now().getTime() + (tokens.expires_in ?? 3600) * 1000).toISOString();
    this.settings.set(KEYS.refreshToken, this.ctx.secretBox.encrypt(refreshToken));
    this.settings.set(KEYS.accessToken, this.ctx.secretBox.encrypt(tokens.access_token));
    this.settings.set(KEYS.accessExpiresAt, expiresAt);
    this.settings.set(KEYS.connectedAt, nowIso(this.ctx.now()));
    // Folder may belong to a different Google account now.
    this.settings.delete(KEYS.folderId);

    let email: string | null = null;
    try {
      email = await this.fetchUserEmail(tokens.access_token);
      if (email) this.settings.set(KEYS.email, email);
    } catch {
      // Email is informational only.
    }
    return { email, userId: row.user_id };
  }

  private async fetchUserEmail(accessToken: string): Promise<string | null> {
    try {
      const res = await this.ctx.fetchImpl(`${API}/about?fields=user(emailAddress)`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { user?: { emailAddress?: string } };
      return data.user?.emailAddress ?? null;
    } catch {
      return null;
    }
  }

  private clearTokens(): void {
    for (const k of [KEYS.refreshToken, KEYS.accessToken, KEYS.accessExpiresAt, KEYS.email, KEYS.connectedAt, KEYS.folderId]) {
      this.settings.delete(k);
    }
  }

  async disconnect(): Promise<void> {
    const refresh = this.decrypt(this.settings.get(KEYS.refreshToken));
    this.clearTokens();
    if (refresh) {
      try {
        await this.ctx.fetchImpl(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(refresh)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        // Best effort: local tokens are already gone.
      }
    }
  }

  /** Returns a valid access token, refreshing it when needed. */
  async getAccessToken(): Promise<string> {
    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    const refresh = this.decrypt(this.settings.get(KEYS.refreshToken));
    if (!clientId || !clientSecret || !refresh) {
      throw conflict('Google Drive is not connected. Connect it in panel settings.', 'DRIVE_NOT_CONNECTED');
    }
    const access = this.decrypt(this.settings.get(KEYS.accessToken));
    const expiresAt = Date.parse(this.settings.get(KEYS.accessExpiresAt) || '');
    if (access && Number.isFinite(expiresAt) && expiresAt - this.ctx.now().getTime() > 90_000) {
      return access;
    }
    let tokens: TokenResponse;
    try {
      tokens = await this.tokenRequest({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refresh,
        grant_type: 'refresh_token',
      });
    } catch (err) {
      if (err instanceof HttpError && err.code === 'DRIVE_TOKEN_ERROR') {
        this.clearTokens();
        throw conflict('Google Drive access expired or was revoked. Reconnect Google Drive in panel settings.', 'DRIVE_RECONNECT');
      }
      throw err;
    }
    if (!tokens.access_token) {
      this.clearTokens();
      throw conflict('Google Drive access expired or was revoked. Reconnect Google Drive in panel settings.', 'DRIVE_RECONNECT');
    }
    this.settings.set(KEYS.accessToken, this.ctx.secretBox.encrypt(tokens.access_token));
    this.settings.set(KEYS.accessExpiresAt, new Date(this.ctx.now().getTime() + (tokens.expires_in ?? 3600) * 1000).toISOString());
    return tokens.access_token;
  }

  private async apiFetch(url: string, init: RequestInit = {}, allow404 = false): Promise<Response> {
    let token = await this.getAccessToken();
    const doFetch = async (t: string) =>
      this.ctx.fetchImpl(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${t}` },
        signal: AbortSignal.timeout(60000),
      });
    let res: Response;
    try {
      res = await doFetch(token);
      if (res.status === 401) {
        // Force a refresh and retry once.
        this.settings.delete(KEYS.accessExpiresAt);
        token = await this.getAccessToken();
        res = await doFetch(token);
      }
    } catch (err) {
      throw new HttpError(502, `Google Drive request failed: ${(err as Error).message}`, 'DRIVE_UNREACHABLE');
    }
    if (res.status === 404 && allow404) return res;
    if (res.status === 401 || res.status === 403) {
      const text = await res.text().catch(() => '');
      throw new HttpError(502, `Google Drive denied the request (HTTP ${res.status}). ${text.slice(0, 200)}`, 'DRIVE_ERROR');
    }
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new HttpError(502, `Google Drive returned HTTP ${res.status}: ${text.slice(0, 200)}`, 'DRIVE_ERROR');
    }
    return res;
  }

  async ensureFolder(): Promise<string> {
    const existing = this.settings.get(KEYS.folderId);
    if (existing) {
      const res = await this.apiFetch(`${API}/files/${encodeURIComponent(existing)}?fields=id,trashed`, {}, true);
      if (res.ok) {
        const data = (await res.json()) as { id?: string; trashed?: boolean };
        if (data.id && !data.trashed) return data.id;
      }
      this.settings.delete(KEYS.folderId);
    }
    const q = encodeURIComponent(
      `name = '${DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='realmpanel' and value='backups' }`,
    );
    const listRes = await this.apiFetch(`${API}/files?q=${q}&fields=files(id,name)&spaces=drive&pageSize=10`);
    const list = (await listRes.json()) as { files?: Array<{ id: string }> };
    if (list.files?.length) {
      this.settings.set(KEYS.folderId, list.files[0]!.id);
      return list.files[0]!.id;
    }
    const createRes = await this.apiFetch(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
        description: 'Backups uploaded by RealmPanel',
        appProperties: { realmpanel: 'backups' },
      }),
    });
    const created = (await createRes.json()) as { id?: string };
    if (!created.id) throw new HttpError(502, 'Google Drive did not return a folder id', 'DRIVE_ERROR');
    this.settings.set(KEYS.folderId, created.id);
    return created.id;
  }

  /** Uploads a local backup zip into the "RealmPanel Backups" folder using a resumable upload. */
  async uploadBackup(backup: { id: string; serverId: string; serverName: string }, filePath: string, filename: string, size: number): Promise<{ fileId: string; size: number; uploadedAt: string }> {
    const token = await this.getAccessToken();
    const folderId = await this.ensureFolder();
    const metadata = {
      name: filename,
      parents: [folderId],
      description: `RealmPanel backup of ${backup.serverName}`,
      appProperties: { realmpanel: 'backup', serverId: backup.serverId, backupId: backup.id },
    };
    let init: Response;
    try {
      init = await this.ctx.fetchImpl(`${UPLOAD_API}/files?uploadType=resumable&fields=id,size,createdTime&supportsAllDrives=true`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/zip',
          'X-Upload-Content-Length': String(size),
        },
        body: JSON.stringify(metadata),
        signal: AbortSignal.timeout(60000),
      });
    } catch (err) {
      throw new HttpError(502, `Google Drive upload failed: ${(err as Error).message}`, 'DRIVE_UNREACHABLE');
    }
    if (!init.ok) {
      const text = await init.text().catch(() => '');
      throw new HttpError(502, `Google Drive refused the upload (HTTP ${init.status}): ${text.slice(0, 200)}`, 'DRIVE_ERROR');
    }
    const location = init.headers.get('location');
    if (!location) throw new HttpError(502, 'Google Drive did not return an upload URL', 'DRIVE_ERROR');

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const stream = fs.createReadStream(filePath);
        const put = await this.ctx.fetchImpl(location, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) },
          body: stream as unknown as NonNullable<RequestInit['body']>,
          // Required by Node's fetch when streaming a request body.
          ...({ duplex: 'half' } as object),
          signal: AbortSignal.timeout(30 * 60 * 1000),
        } as RequestInit);
        stream.destroy();
        if (!put.ok) {
          const text = await put.text().catch(() => '');
          throw new HttpError(502, `Google Drive upload failed (HTTP ${put.status}): ${text.slice(0, 200)}`, 'DRIVE_ERROR');
        }
        const data = (await put.json()) as { id?: string; size?: string | number };
        if (!data.id) throw new HttpError(502, 'Google Drive upload returned no file id', 'DRIVE_ERROR');
        return { fileId: data.id, size: Number(data.size ?? size), uploadedAt: nowIso(this.ctx.now()) };
      } catch (err) {
        lastErr = err as Error;
        if (err instanceof HttpError) throw err;
        await sleep(1000);
      }
    }
    throw new HttpError(502, `Google Drive upload failed: ${lastErr?.message ?? 'unknown error'}`, 'DRIVE_UNREACHABLE');
  }

  async downloadFile(fileId: string, destPath: string): Promise<void> {
    const res = await this.apiFetch(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`);
    if (!res.body) throw new HttpError(502, 'Google Drive returned an empty response', 'DRIVE_ERROR');
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), fs.createWriteStream(destPath));
  }

  async deleteFile(fileId: string): Promise<void> {
    const res = await this.apiFetch(`${API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, { method: 'DELETE' }, true);
    if (res.status === 404) return;
  }
}
