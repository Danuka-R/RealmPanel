import { useCallback, useEffect, useRef, useState } from 'react';
import { consoleSocketUrl, sendConsoleCommand, type ServerStatus } from './api';

export interface ConsoleSocket {
  connected: boolean;
  lines: string[];
  status: ServerStatus | null;
  error: string | null;
  send: (command: string) => Promise<{ ok: boolean; error?: string }>;
  clear: () => void;
  reconnect: () => void;
}

const MAX_LINES = 400;

/**
 * Keeps one WebSocket open to /api/ws/servers/:id for the lifetime of the server screen.
 * Incoming log lines, status updates and errors are exposed as state; the socket reconnects
 * automatically with a small backoff unless the server rejected the session.
 */
export function useConsoleSocket(serverId: string): ConsoleSocket {
  const [connected, setConnected] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const closedRef = useRef(false);
  const attemptsRef = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const generationRef = useRef(0);

  const cleanupSocket = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (pingTimer.current) {
      clearInterval(pingTimer.current);
      pingTimer.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }, []);

  const connect = useCallback(() => {
    cleanupSocket();
    if (closedRef.current) return;
    const generation = ++generationRef.current;
    const url = consoleSocketUrl(serverId);
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      setError('Could not open the live console connection.');
      retryTimer.current = setTimeout(() => {
        if (!closedRef.current && generation === generationRef.current) connect();
      }, 3000);
      return;
    }
    wsRef.current = ws;

    ws.onopen = () => {
      if (generation !== generationRef.current) return;
      attemptsRef.current = 0;
      setConnected(true);
      setError(null);
      pingTimer.current = setInterval(() => {
        if (ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            /* ignore */
          }
        }
      }, 25_000);
    };

    ws.onmessage = (event) => {
      if (generation !== generationRef.current) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === 'init') {
        const initLines = Array.isArray(msg.lines) ? (msg.lines as unknown[]).map((l) => String(l)) : [];
        setLines(initLines.slice(-MAX_LINES));
        if (msg.status && typeof msg.status === 'object') setStatus(msg.status as ServerStatus);
      } else if (msg.type === 'log') {
        const line = String(msg.line ?? '');
        setLines((cur) => {
          const next = cur.length >= MAX_LINES ? cur.slice(cur.length - MAX_LINES + 1) : cur.slice();
          next.push(line);
          return next;
        });
      } else if (msg.type === 'status') {
        if (msg.status && typeof msg.status === 'object') setStatus(msg.status as ServerStatus);
      } else if (msg.type === 'clear') {
        setLines([]);
      } else if (msg.type === 'error') {
        setError(String(msg.message ?? 'The console connection reported an error.'));
      }
    };

    ws.onerror = () => {
      if (generation !== generationRef.current) return;
      setConnected(false);
    };

    ws.onclose = (event) => {
      if (generation !== generationRef.current) return;
      setConnected(false);
      if (pingTimer.current) {
        clearInterval(pingTimer.current);
        pingTimer.current = null;
      }
      if (closedRef.current) return;
      // 4401 = bad/expired token, 4404 = server not found: retrying will not help.
      if (event.code === 4401 || event.code === 4404) {
        setError(
          event.code === 4401
            ? 'Your session is not allowed to open this console. Sign in again.'
            : 'This server no longer exists.',
        );
        return;
      }
      const delay = Math.min(8000, 1500 + attemptsRef.current * 1500);
      attemptsRef.current += 1;
      retryTimer.current = setTimeout(() => {
        if (!closedRef.current && generation === generationRef.current) connect();
      }, delay);
    };
  }, [cleanupSocket, serverId]);

  useEffect(() => {
    closedRef.current = false;
    attemptsRef.current = 0;
    setLines([]);
    setStatus(null);
    setError(null);
    connect();
    return () => {
      closedRef.current = true;
      generationRef.current += 1;
      cleanupSocket();
    };
  }, [connect, cleanupSocket]);

  const send = useCallback(
    async (command: string): Promise<{ ok: boolean; error?: string }> => {
      const cmd = command.replace(/[\r\n]+/g, ' ').trim();
      if (!cmd) return { ok: false, error: 'Type a command first.' };
      const ws = wsRef.current;
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ type: 'command', command: cmd }));
          return { ok: true };
        } catch {
          /* fall through to HTTP */
        }
      }
      try {
        await sendConsoleCommand(serverId, cmd);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not send the command.';
        return { ok: false, error: message };
      }
    },
    [serverId],
  );

  const clear = useCallback(() => setLines([]), []);
  const reconnect = useCallback(() => {
    attemptsRef.current = 0;
    setError(null);
    connect();
  }, [connect]);

  return { connected, lines, status, error, send, clear, reconnect };
}
