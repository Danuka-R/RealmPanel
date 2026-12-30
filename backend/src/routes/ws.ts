import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { HttpError } from '../errors.js';
import type { BackupActor } from '../services/backups.js';
import type { ConsoleEvent } from '../services/servers.js';
import type { ServerRow, UserRow } from '../types.js';

interface WsClientMessage {
  type?: string;
  command?: string;
}

function sendJson(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    /* ignore closed sockets */
  }
}

export async function wsRoutes(app: FastifyInstance): Promise<void> {
  const { ctx } = app;

  app.get('/api/ws/servers/:id', { websocket: true }, (socket: WebSocket, req) => {
    const fail = (code: number, reason: string) => {
      sendJson(socket, { type: 'error', code, message: reason });
      try {
        // 4401 = sign in again, 4403 = signed in but the role is not allowed, 4404 = not your server / not found.
        socket.close(code === 404 ? 4404 : code === 403 ? 4403 : 4401, reason.slice(0, 100));
      } catch {
        /* ignore */
      }
    };

    const token = (req.query as { token?: string }).token;
    const auth = ctx.auth.authenticate(typeof token === 'string' ? token : null);
    if (!auth) {
      fail(401, 'Authentication required');
      return;
    }
    const user: UserRow = auth.user;
    const permissions = ctx.roles.permissionsForUser(user);
    const serverId = (req.params as { id: string }).id;
    const server = ctx.db.prepare('SELECT * FROM servers WHERE id = ? AND user_id = ?').get(serverId, user.id) as ServerRow | undefined;
    if (!server) {
      fail(404, 'Server not found');
      return;
    }
    if (!permissions.includes('server.view')) {
      fail(403, 'Your role does not allow viewing this server');
      return;
    }
    const canSendConsole = permissions.includes('server.console');

    const actor: BackupActor = { user: { id: user.id, username: user.username }, ip: req.ip ?? null };
    let closed = false;
    let unsubscribe: (() => void) | null = null;
    let statusTimer: NodeJS.Timeout | null = null;
    let sending = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribe = null;
      if (statusTimer) clearInterval(statusTimer);
      statusTimer = null;
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);

    void (async () => {
      try {
        const status = await ctx.servers.getStatus(server, { sample: true });
        if (closed) return;
        sendJson(socket, { type: 'init', lines: ctx.servers.getConsoleBuffer(server.id, 200), status });
        const onEvent = (evt: ConsoleEvent) => {
          if (closed) return;
          if (evt.type === 'log') sendJson(socket, { type: 'log', line: evt.line, ts: Date.now() });
          else if (evt.type === 'status') sendJson(socket, { type: 'status', status: evt.status });
          else sendJson(socket, { type: 'clear' });
        };
        unsubscribe = ctx.servers.subscribe(server.id, onEvent);
        // Periodic refresh keeps CPU/RAM graphs and player counts live even when nothing is logged.
        statusTimer = setInterval(() => {
          if (closed || sending) return;
          sending = true;
          const row = ctx.servers.getServerRow(server.id);
          if (!row) {
            cleanup();
            return;
          }
          void ctx.servers
            .getStatus(row, { sample: true })
            .then((st) => {
              if (!closed) sendJson(socket, { type: 'status', status: st });
            })
            .catch(() => undefined)
            .finally(() => {
              sending = false;
            });
        }, 3000);
        statusTimer.unref?.();
      } catch (err) {
        ctx.log?.warn?.({ err, serverId }, 'Console WebSocket init failed');
        if (!closed) {
          sendJson(socket, { type: 'error', message: 'Could not load the server status' });
          try {
            socket.close(1011);
          } catch {
            /* ignore */
          }
        }
      }
    })();

    socket.on('message', (raw: Buffer | string) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as WsClientMessage;
      } catch {
        sendJson(socket, { type: 'error', message: 'Invalid message' });
        return;
      }
      if (msg.type === 'ping') {
        sendJson(socket, { type: 'pong', ts: Date.now() });
        return;
      }
      if (msg.type === 'command') {
        // Permission checks are repeated on every message so a role change applies immediately.
        const fresh = ctx.auth.getUser(user.id);
        if (!fresh || !ctx.roles.hasPermission(fresh, 'server.console')) {
          sendJson(socket, { type: 'error', code: 'PERMISSION_DENIED', message: 'Your role does not allow sending console commands' });
          return;
        }
        if (!canSendConsole) {
          sendJson(socket, { type: 'error', code: 'PERMISSION_DENIED', message: 'Your role does not allow sending console commands' });
          return;
        }
        const row = ctx.servers.getServerRow(server.id);
        if (!row) {
          sendJson(socket, { type: 'error', message: 'Server not found' });
          return;
        }
        ctx.servers
          .sendCommand(row, String(msg.command ?? ''), actor)
          .catch((err: unknown) => {
            const message = err instanceof HttpError ? err.message : 'Could not send the command';
            sendJson(socket, { type: 'error', message });
          });
      }
    });
  });
}
