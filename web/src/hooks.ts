import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { ApiError, consoleSocketUrl, errorMessage, type ServerStatus } from './api';

// ---------------------------------------------------------------------------
// Reusable data loader with optional polling
// ---------------------------------------------------------------------------

export interface Resource<T> {
  data: T | null;
  error: string | null;
  /** True only while the first load is in flight (no data yet). */
  loading: boolean;
  reload: (opts?: { quiet?: boolean }) => Promise<void>;
  setData: Dispatch<SetStateAction<T | null>>;
}

export function useResource<T>(
  loader: () => Promise<T>,
  deps: readonly unknown[],
  opts: { intervalMs?: number; enabled?: boolean } = {},
): Resource<T> {
  const { intervalMs, enabled = true } = opts;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const seq = useRef(0);
  const mounted = useRef(true);
  const dataRef = useRef<T | null>(null);
  dataRef.current = data;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async (o?: { quiet?: boolean }) => {
    const mySeq = ++seq.current;
    if (!o?.quiet) setLoading((prev) => (dataRef.current === null ? true : prev));
    try {
      const result = await loaderRef.current();
      if (!mounted.current || mySeq !== seq.current) return;
      setData(result);
      setError(null);
    } catch (err) {
      if (!mounted.current || mySeq !== seq.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(errorMessage(err));
    } finally {
      if (mounted.current && mySeq === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void reload();
  }, [...deps, enabled]);

  useEffect(() => {
    if (!enabled || !intervalMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void reload({ quiet: true });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs, ...deps]);

  return { data, error, loading, reload, setData };
}

/** Re-renders periodically so relative timestamps ("2 minutes ago") stay fresh. */
export function useTicker(intervalMs = 15000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// ---------------------------------------------------------------------------
// Console WebSocket
// ---------------------------------------------------------------------------

export type SocketState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ConsoleSocketHandlers {
  onInit?: (lines: string[], status: ServerStatus) => void;
  onLog?: (line: string) => void;
  onStatus?: (status: ServerStatus) => void;
  onClear?: () => void;
  onError?: (message: string) => void;
}

export interface ConsoleSocket {
  state: SocketState;
  sendCommand: (command: string) => boolean;
  reconnect: () => void;
}

export function useConsoleSocket(serverId: string | null, handlers: ConsoleSocketHandlers, enabled = true): ConsoleSocket {
  const [state, setState] = useState<SocketState>('connecting');
  const socketRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const attemptsRef = useRef(0);
  const reconnectTimer = useRef<number | null>(null);
  const pingTimer = useRef<number | null>(null);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!serverId || !enabled) {
      setState('closed');
      return;
    }
    let disposed = false;
    let socket: WebSocket | null = null;
    attemptsRef.current = 0;

    const clearTimers = () => {
      if (pingTimer.current) window.clearInterval(pingTimer.current);
      pingTimer.current = null;
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    };

    const connect = () => {
      if (disposed) return;
      setState(attemptsRef.current === 0 ? 'connecting' : 'reconnecting');
      try {
        socket = new WebSocket(consoleSocketUrl(serverId));
      } catch {
        scheduleReconnect();
        return;
      }
      socketRef.current = socket;

      socket.onopen = () => {
        if (disposed) return;
        attemptsRef.current = 0;
        setState('open');
        pingTimer.current = window.setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
        }, 25000);
      };

      socket.onmessage = (evt) => {
        if (disposed) return;
        let msg: { type?: string; lines?: string[]; status?: ServerStatus; line?: string; message?: string };
        try {
          msg = JSON.parse(String(evt.data)) as typeof msg;
        } catch {
          return;
        }
        const h = handlersRef.current;
        if (msg.type === 'init' && Array.isArray(msg.lines) && msg.status) h.onInit?.(msg.lines, msg.status);
        else if (msg.type === 'log' && typeof msg.line === 'string') h.onLog?.(msg.line);
        else if (msg.type === 'status' && msg.status) h.onStatus?.(msg.status);
        else if (msg.type === 'clear') h.onClear?.();
        else if (msg.type === 'error' && msg.message) h.onError?.(msg.message);
      };

      socket.onclose = (evt) => {
        if (socketRef.current === socket) socketRef.current = null;
        if (pingTimer.current) window.clearInterval(pingTimer.current);
        pingTimer.current = null;
        if (disposed) return;
        // 4401 = bad token, 4404 = not the owner: reconnecting cannot help.
        if (evt.code === 4401 || evt.code === 4404) {
          setState('closed');
          if (evt.code === 4401) handlersRef.current.onError?.('Your session expired. Sign in again to see the live console.');
          return;
        }
        scheduleReconnect();
      };

      socket.onerror = () => {
        /* onclose follows and handles reconnection */
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      setState('reconnecting');
      const delay = Math.min(1000 * 2 ** attemptsRef.current, 6000);
      attemptsRef.current += 1;
      reconnectTimer.current = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      const s = socket;
      socket = null;
      if (socketRef.current === s) socketRef.current = null;
      if (s) {
        s.onopen = null;
        s.onmessage = null;
        s.onclose = null;
        s.onerror = null;
        if (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING) s.close();
      }
    };
  }, [serverId, enabled, generation]);

  const sendCommand = useCallback((command: string): boolean => {
    const s = socketRef.current;
    if (!s || s.readyState !== WebSocket.OPEN) return false;
    s.send(JSON.stringify({ type: 'command', command }));
    return true;
  }, []);

  const reconnect = useCallback(() => {
    setGeneration((g) => g + 1);
  }, []);

  return { state, sendCommand, reconnect };
}

/** Keeps a ref of the latest value (used for socket handlers that must not retrigger effects). */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}
