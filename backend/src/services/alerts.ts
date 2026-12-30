import { badRequest, notFound } from '../errors.js';
import type { AppContext } from '../context.js';
import type { ServerRow } from '../types.js';

const WEBHOOK_RE = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_.-]{20,200}$/;

/** Valid Discord webhook URL (never logs or returns the token after saving). */
export function validateDiscordWebhook(input: string): string {
  const url = String(input ?? '').trim();
  if (!WEBHOOK_RE.test(url)) {
    throw badRequest('Enter a full Discord webhook URL (https://discord.com/api/webhooks/...) from Channel settings → Integrations → Webhooks.', 'INVALID_WEBHOOK');
  }
  return url;
}

export type AlertKind = 'crash' | 'join' | 'security' | 'test' | 'player' | 'backup' | 'performance';

export interface AlertPayload {
  title: string;
  description: string;
  color?: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
}

/** Sends plain messages to Discord webhooks (server alerts + panel-wide suspicious activity alerts). */
export class AlertService {
  constructor(private readonly ctx: AppContext) {}

  /** Validates and stores a server webhook encrypted at rest. Pass null to remove it. */
  setServerWebhook(server: ServerRow, rawUrl: string | null): void {
    if (rawUrl === null || rawUrl.trim() === '') {
      this.ctx.db.prepare('UPDATE servers SET discord_webhook = NULL WHERE id = ?').run(server.id);
      return;
    }
    const url = validateDiscordWebhook(rawUrl);
    this.ctx.db.prepare('UPDATE servers SET discord_webhook = ? WHERE id = ?').run(this.ctx.secretBox.encrypt(url), server.id);
  }

  serverWebhook(server: Pick<ServerRow, 'discord_webhook'>): string | null {
    if (!server.discord_webhook) return null;
    try {
      return this.ctx.secretBox.decrypt(server.discord_webhook);
    } catch {
      return null;
    }
  }

  setPanelWebhook(rawUrl: string | null): void {
    if (rawUrl === null || rawUrl.trim() === '') {
      this.ctx.settings.delete('panel_discord_webhook');
      return;
    }
    const url = validateDiscordWebhook(rawUrl);
    this.ctx.settings.set('panel_discord_webhook', this.ctx.secretBox.encrypt(url));
  }

  panelWebhook(): string | null {
    const stored = this.ctx.settings.get('panel_discord_webhook');
    if (!stored) return null;
    try {
      return this.ctx.secretBox.decrypt(stored);
    } catch {
      return null;
    }
  }

  private async post(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number }> {
    try {
      const res = await this.ctx.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'RealmPanel/1.0' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      this.ctx.log?.warn?.({ err }, 'Discord webhook request failed');
      return { ok: false, status: 0 };
    }
  }

  private async sendEmbed(url: string, payload: AlertPayload): Promise<{ ok: boolean; status: number }> {
    return this.post(url, {
      username: 'RealmPanel',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: payload.title.slice(0, 256),
          description: payload.description.slice(0, 1500),
          color: payload.color ?? 0x14b8a6,
          fields: (payload.fields ?? []).slice(0, 12).map((f) => ({ name: f.name.slice(0, 256), value: String(f.value).slice(0, 1000), inline: Boolean(f.inline) })),
          timestamp: this.ctx.now().toISOString(),
          footer: { text: 'RealmPanel' },
        },
      ],
    });
  }

  /** Sends an alert for a server if its webhook is configured and that alert type is enabled. Never throws. */
  async serverAlert(serverId: string, kind: AlertKind, payload: AlertPayload): Promise<{ sent: boolean }> {
    try {
      const server = this.ctx.db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
      if (!server) return { sent: false };
      const url = this.serverWebhook(server);
      if (!url) return { sent: false };
      if (kind === 'crash' && server.alert_crash !== 1) return { sent: false };
      if (kind === 'join' && server.alert_join !== 1) return { sent: false };
      if (kind === 'security' && server.alert_security !== 1) return { sent: false };
      const res = await this.sendEmbed(url, payload);
      return { sent: res.ok };
    } catch (err) {
      this.ctx.log?.warn?.({ err, serverId }, 'Failed to send server alert');
      return { sent: false };
    }
  }

  /** Sends a panel-wide security alert to the configured admin webhook. Never throws. */
  async panelAlert(title: string, description: string, fields?: AlertPayload['fields'], color = 0xef4444): Promise<{ sent: boolean }> {
    try {
      const url = this.panelWebhook();
      if (!url) return { sent: false };
      const res = await this.sendEmbed(url, { title, description, fields, color });
      return { sent: res.ok };
    } catch (err) {
      this.ctx.log?.warn?.({ err }, 'Failed to send panel alert');
      return { sent: false };
    }
  }

  /** Sends a message directly to a (validated) webhook URL. Used for the "Send test" button. */
  async sendTo(url: string, payload: AlertPayload): Promise<{ ok: boolean; status: number }> {
    const valid = validateDiscordWebhook(url);
    return this.sendEmbed(valid, payload);
  }

  async testServerWebhook(server: ServerRow): Promise<{ ok: boolean; status: number }> {
    const url = this.serverWebhook(server);
    if (!url) throw notFound('No Discord webhook is configured for this server');
    return this.sendTo(url, { title: 'RealmPanel test alert', description: `Alerts for "${server.name}" will appear here.`, color: 0x14b8a6 });
  }
}
