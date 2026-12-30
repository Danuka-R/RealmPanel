import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CircleAlert, Cpu, Eraser, MemoryStick, RefreshCw, Send, Terminal, Users, Wifi, WifiOff } from 'lucide-react';
import { api, errorMessage, type Server, type ServerStatus } from '../../api';
import { useAuth } from '../../auth';
import { useConsoleSocket } from '../../hooks';
import { Button, EmptyState, Notice, ProgressBar, StatusPill, useToast } from '../../ui';
import { MetricChart } from '../../components/Charts';
import { formatDuration, formatMb } from '../../format';

function lineClass(line: string): string {
  if (line.startsWith('> ')) return 'log-cmd';
  if (/\b(ERROR|FATAL|Exception|Caused by:)\b/i.test(line)) return 'log-error';
  if (/\bWARN(ING)?\b/i.test(line)) return 'log-warn';
  if (/\[RealmPanel\]|Done \([^)]+\)!/.test(line)) return 'log-ok';
  return '';
}

const MAX_LINES = 1000;

export function ConsoleTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const canSendCommands = can('server.console');
  const canRetryInstall = can('server.properties');
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState<ServerStatus>(server.status);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [autoScroll, setAutoScroll] = useState(true);

  const bufferRef = useRef<string[]>([]);
  const consoleRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const sock = useConsoleSocket(server.id, {
    onInit: (initLines, initStatus) => {
      bufferRef.current = [];
      setLines(initLines.slice(-MAX_LINES));
      setStatus(initStatus);
      setAutoScroll(true);
    },
    onLog: (line) => {
      bufferRef.current.push(line);
    },
    onStatus: (next) => setStatus(next),
    onClear: () => {
      bufferRef.current = [];
      setLines([]);
    },
    onError: (message) => toast.error(message),
  });

  // Batch incoming log lines so heavy console output does not re-render on every single line.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (bufferRef.current.length === 0) return;
      const batch = bufferRef.current;
      bufferRef.current = [];
      setLines((cur) => {
        const next = cur.concat(batch);
        return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
      });
    }, 120);
    return () => window.clearInterval(timer);
  }, []);

  // Keep the parent server object in sync when live status shows a state change (e.g. start finished).
  useEffect(() => {
    if (status.state !== server.status.state) {
      onServerChange({ ...server, status });
    }
  }, [status.state]);

  useEffect(() => {
    const el = consoleRef.current;
    if (el && autoScroll) el.scrollTop = el.scrollHeight;
  }, [lines, autoScroll]);

  const onScroll = useCallback(() => {
    const el = consoleRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAutoScroll(nearBottom);
  }, []);

  const scrollToBottom = () => {
    const el = consoleRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setAutoScroll(true);
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const cmd = command.trim();
    if (!cmd || sending) return;
    if (status.state !== 'online' && status.state !== 'starting') {
      toast.error('Start the server before sending commands.');
      return;
    }
    setSending(true);
    setCommand('');
    setHistory((h) => [cmd, ...h.filter((c) => c !== cmd)].slice(0, 50));
    setHistoryIdx(-1);
    try {
      const sentViaSocket = sock.state === 'open' && sock.sendCommand(cmd);
      if (!sentViaSocket) await api.post(`/api/servers/${server.id}/console`, { command: cmd });
      bufferRef.current.push(`> ${cmd}`);
      scrollToBottom();
    } catch (err) {
      setCommand(cmd);
      toast.error(errorMessage(err));
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (!history.length) return;
      e.preventDefault();
      const nextIdx = Math.min(historyIdx + 1, history.length - 1);
      setHistoryIdx(nextIdx);
      setCommand(history[nextIdx] ?? '');
    } else if (e.key === 'ArrowDown') {
      if (historyIdx < 0) return;
      e.preventDefault();
      const nextIdx = historyIdx - 1;
      setHistoryIdx(nextIdx);
      setCommand(nextIdx < 0 ? '' : history[nextIdx] ?? '');
    }
  };

  const retryInstall = async () => {
    setRetrying(true);
    try {
      const r = await api.post<{ server: Server }>(`/api/servers/${server.id}/retry-install`);
      onServerChange(r.server);
      toast.info('Installing again…');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRetrying(false);
    }
  };

  const installing = server.installState === 'installing' || status.state === 'installing';
  const failed = server.installState === 'failed' || status.state === 'install_failed';
  const online = status.state === 'online';
  const canType = canSendCommands && (online || status.state === 'starting');

  const connLabel = useMemo(() => {
    if (sock.state === 'open') return 'Live';
    if (sock.state === 'connecting') return 'Connecting…';
    if (sock.state === 'reconnecting') return 'Reconnecting…';
    return 'Disconnected';
  }, [sock.state]);

  if (installing) {
    return (
      <div className="card">
        <div className="card-body">
          <EmptyState
            icon={<RefreshCw size={30} className="spin-slow" />}
            title="Installing your server…"
            text={
              <>
                {server.installProgress || status.installProgress || 'Downloading server files and preparing the container.'} This usually takes less than a minute. The page updates automatically.
              </>
            }
            action={
              <div className="install-progress">
                <ProgressBar indeterminate label="Installing — please wait" />
              </div>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      {failed && (
        <Notice
          kind="error"
          action={
            canRetryInstall ? (
              <Button size="sm" variant="outline" onClick={() => void retryInstall()} loading={retrying} icon={<RefreshCw size={14} />}>
                Retry install
              </Button>
            ) : undefined
          }
        >
          <strong>Installation failed.</strong> {server.installError || status.installError || 'The download or setup did not finish.'}
        </Notice>
      )}

      {status.lastCrash && status.state === 'offline' && (
        <Notice kind="warning">
          <strong>The server crashed recently</strong> (exit code {status.lastCrash.exitCode ?? 'unknown'}, {new Date(status.lastCrash.at).toLocaleString()}). Check the console output below for the cause, then start it again.
        </Notice>
      )}

      {/* Live status cards */}
      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-card-top">
            <span className="stat-label">Status</span>
            <StatusPill state={status.state} />
          </div>
          <div className="stat-value stat-value-sm">{online ? `Up ${formatDuration(status.uptimeSeconds)}` : status.state === 'starting' ? 'Starting up…' : status.state === 'stopping' ? 'Saving world…' : 'Not running'}</div>
          <div className="stat-foot muted small">{online ? 'Accepting connections' : 'Start the server to play'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-top">
            <span className="stat-label">Players</span>
            <Users size={16} className="muted" />
          </div>
          <div className="stat-value">
            {online ? status.playerCount : 0} <span className="stat-value-sub">/ {server.maxPlayers}</span>
          </div>
          <div className="stat-foot muted small player-chips">
            {online && status.players.length > 0 ? status.players.slice(0, 8).map((p) => <span key={p} className="player-chip">{p}</span>) : online ? 'No players online' : '—'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-top">
            <span className="stat-label">CPU</span>
            <Cpu size={16} className="muted" />
          </div>
          <div className="stat-value">
            {online ? Math.round(status.cpuPercent) : 0}
            <span className="stat-value-unit">%</span>
          </div>
          <div className="stat-foot muted small">Share of one CPU core</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-top">
            <span className="stat-label">Memory</span>
            <MemoryStick size={16} className="muted" />
          </div>
          <div className="stat-value">
            {online ? formatMb(status.ramMb) : '0 MB'} <span className="stat-value-sub">/ {formatMb(server.ramMb)}</span>
          </div>
          <div className="stat-foot muted small">Container limit {formatMb(server.ramMb)}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header card-header-between">
          <h2 className="card-title">
            <Terminal size={18} /> Live console
            <span className={`conn-badge conn-${sock.state}`}>
              {sock.state === 'open' ? <Wifi size={13} /> : <WifiOff size={13} />} {connLabel}
            </span>
          </h2>
          <div className="row">
            {sock.state === 'closed' && (
              <Button size="sm" variant="outline" onClick={sock.reconnect} icon={<RefreshCw size={14} />}>
                Reconnect
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setLines([])} icon={<Eraser size={14} />} disabled={lines.length === 0}>
              Clear view
            </Button>
          </div>
        </div>

        <div className="console-wrap">
          <div className="console" ref={consoleRef} onScroll={onScroll} tabIndex={0} aria-label="Server console output">
            {lines.length === 0 ? (
              <div className="console-empty">
                {online ? 'Console is empty. Type a command below to get started.' : failed ? 'No console output — the installation failed.' : 'No console output yet. Start the server to see its log here.'}
              </div>
            ) : (
              lines.map((line, i) => (
                <div key={i} className={`log-line ${lineClass(line)}`}>
                  {line || '\u00a0'}
                </div>
              ))
            )}
          </div>
          {!autoScroll && lines.length > 0 && (
            <button type="button" className="scroll-bottom-btn" onClick={scrollToBottom}>
              Jump to latest ↓
            </button>
          )}
        </div>

        {canSendCommands ? (
          <>
            <form className="console-form" onSubmit={(e) => void send(e)}>
              <span className="console-prompt" aria-hidden="true">
                &gt;
              </span>
              <input
                ref={inputRef}
                className="console-input"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={canType ? 'Type a command (no slash needed), e.g. say Hello or list' : 'Start the server to send commands'}
                disabled={!canType}
                maxLength={500}
                aria-label="Console command"
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="submit" size="sm" loading={sending} disabled={!canType || !command.trim()} icon={<Send size={14} />}>
                Send
              </Button>
            </form>
            <div className="console-hint muted small">
              <CircleAlert size={13} /> Commands run exactly as if typed in the server console (no leading slash needed). Press ↑ / ↓ to browse previous commands.
            </div>
          </>
        ) : (
          <div className="console-hint muted small" style={{ padding: '12px 16px' }}>
            <CircleAlert size={13} /> Your role can read this console but cannot send commands. Ask the server owner if you need to run commands.
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">CPU &amp; memory</h2>
          <span className="muted small">Live samples every 3 seconds while this tab is open</span>
        </div>
        <div className="card-body">
          <MetricChart history={online || status.state === 'starting' ? status.history : []} ramLimitMb={server.ramMb} />
        </div>
      </div>
    </div>
  );
}
