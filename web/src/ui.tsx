import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Info,
  Play,
  RotateCw,
  Skull,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import type { ServerPhase } from './api';

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  push: (kind: ToastKind, message: string) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-4), { id, kind, message }]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 7000 : 4500);
    },
    [dismiss],
  );

  const apiValue = useMemo<ToastApi>(
    () => ({
      push,
      success: (m) => push('success', m),
      error: (m) => push('error', m),
      info: (m) => push('info', m),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={apiValue}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span className="toast-icon" aria-hidden="true">
              {t.kind === 'success' ? <CheckCircle2 size={18} /> : t.kind === 'error' ? <XCircle size={18} /> : <Info size={18} />}
            </span>
            <span className="toast-message">{t.message}</span>
            <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

// ---------------------------------------------------------------------------
// Confirm dialog
// ---------------------------------------------------------------------------

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  pendingRef.current = pending;

  const confirm = useCallback<ConfirmFn>((opts) => {
    return new Promise<boolean>((resolve) => {
      // If another dialog is somehow open, resolve it negatively first.
      pendingRef.current?.resolve(false);
      setPending({ ...opts, resolve });
    });
  }, []);

  const close = useCallback((value: boolean) => {
    setPending((cur) => {
      cur?.resolve(value);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, close]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending &&
        createPortal(
          <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
            <div className={`modal modal-sm ${pending.danger ? 'modal-danger' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
              <div className="modal-header">
                <h2 id="confirm-title" className="modal-title">
                  {pending.danger && <AlertTriangle size={18} className="text-danger" aria-hidden="true" />}
                  {pending.title}
                </h2>
                <button type="button" className="icon-btn" onClick={() => close(false)} aria-label="Close dialog">
                  <X size={18} />
                </button>
              </div>
              {pending.message && <div className="modal-body confirm-body">{pending.message}</div>}
              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => close(false)} autoFocus>
                  {pending.cancelLabel ?? 'Cancel'}
                </button>
                <button type="button" className={`btn ${pending.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => close(true)}>
                  {pending.confirmLabel ?? 'Confirm'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside ConfirmProvider');
  return ctx;
}

// ---------------------------------------------------------------------------
// Basic building blocks
// ---------------------------------------------------------------------------

export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner" style={{ width: size, height: size }} role={label ? 'status' : undefined} aria-label={label}>
      <span className="sr-only">{label ?? ''}</span>
    </span>
  );
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading-block" role="status">
      <Spinner size={22} />
      <span>{label}</span>
    </div>
  );
}

type ButtonVariant = 'primary' | 'outline' | 'ghost' | 'danger' | 'danger-outline' | 'success';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: ReactNode;
  block?: boolean;
}

export function Button({ variant = 'primary', size = 'md', loading = false, icon, block = false, children, className = '', disabled, type = 'button', ...rest }: ButtonProps) {
  const classes = ['btn', `btn-${variant}`, size !== 'md' ? `btn-${size}` : '', block ? 'btn-block' : '', className].filter(Boolean).join(' ');
  return (
    <button type={type} className={classes} disabled={disabled || loading} {...rest}>
      {loading ? <Spinner size={size === 'sm' ? 14 : 16} /> : icon ? <span className="btn-icon">{icon}</span> : null}
      {children !== undefined && children !== null && <span>{children}</span>}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  busy?: boolean;
  icon?: ReactNode;
}

export function Modal({ title, onClose, children, footer, size = 'md', busy = false, icon }: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Move focus into the dialog for keyboard users.
    const timer = window.setTimeout(() => {
      const root = dialogRef.current;
      if (!root) return;
      const target = root.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), select, textarea, button.btn-primary, button');
      target?.focus();
    }, 30);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, busy]);

  return createPortal(
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={dialogRef} className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">
            {icon}
            {title}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close dialog">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3 className="empty-title">{title}</h3>
      {text && <p className="empty-text">{text}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Notice({ kind = 'info', children, action }: { kind?: 'info' | 'success' | 'warning' | 'error'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      <span className="notice-icon" aria-hidden="true">
        {kind === 'error' ? <XCircle size={17} /> : kind === 'warning' ? <AlertTriangle size={17} /> : kind === 'success' ? <CheckCircle2 size={17} /> : <Info size={17} />}
      </span>
      <div className="notice-text">{children}</div>
      {action && <div className="notice-action">{action}</div>}
    </div>
  );
}

export function Badge({ tone = 'slate', children, className = '' }: { tone?: 'slate' | 'teal' | 'green' | 'amber' | 'red' | 'blue'; children: ReactNode; className?: string }) {
  return <span className={`badge badge-${tone} ${className}`}>{children}</span>;
}

const PHASE_LABEL: Record<ServerPhase, string> = {
  online: 'Online',
  offline: 'Offline',
  starting: 'Starting…',
  stopping: 'Stopping…',
  installing: 'Installing…',
  install_failed: 'Install failed',
};

export function StatusPill({ state, showDot = true }: { state: ServerPhase; showDot?: boolean }) {
  return (
    <span className={`status-pill status-${state}`}>
      {showDot && <span className="status-dot" aria-hidden="true" />}
      {PHASE_LABEL[state]}
    </span>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`switch ${checked ? 'switch-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  required,
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
  required?: boolean;
  className?: string;
}) {
  return (
    <div className={`field ${error ? 'field-invalid' : ''} ${className}`}>
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {required && <span className="req" aria-hidden="true"> *</span>}
      </label>
      {children}
      {error ? <div className="field-error" role="alert">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

export function PasswordInput({
  value,
  onChange,
  id,
  placeholder,
  autoComplete,
  disabled,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  placeholder?: string;
  autoComplete?: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="password-wrap">
      <input
        id={id}
        className="input"
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        disabled={disabled}
        required={required}
        spellCheck={false}
      />
      <button type="button" className="password-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} tabIndex={-1}>
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

export function CopyButton({ value, label = 'Copy', compact = false }: { value: string; label?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      // Fallback for browsers/contexts without the async clipboard API.
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <button type="button" className={compact ? 'icon-btn' : 'btn btn-outline btn-sm'} onClick={() => void copy()} aria-label={copied ? 'Copied' : label} title={copied ? 'Copied' : label}>
      {copied ? <Check size={compact ? 15 : 14} /> : <Copy size={compact ? 15 : 14} />}
      {!compact && <span>{copied ? 'Copied' : label}</span>}
    </button>
  );
}

export function ProgressBar({ value = 0, label, indeterminate = false }: { value?: number; label?: string; indeterminate?: boolean }) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return (
    <div className="progress-wrap">
      {indeterminate ? (
        <div className="progress progress-indeterminate" role="progressbar" aria-label={label ?? 'In progress'}>
          <div className="progress-bar" />
        </div>
      ) : (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)} aria-label={label ?? 'Progress'}>
          <div className={`progress-bar ${clamped >= 100 ? 'progress-bar-done' : ''}`} style={{ width: `${clamped}%` }} />
        </div>
      )}
      {label && <div className="progress-label">{label}</div>}
    </div>
  );
}

export function PowerButtons({
  state,
  busy,
  onAction,
  size = 'sm',
  variant = 'icons',
  allowed = {},
}: {
  state: ServerPhase;
  busy?: string | null;
  onAction: (action: 'start' | 'stop' | 'restart' | 'kill') => void;
  size?: 'sm' | 'md';
  /** "icons" shows compact icon buttons (server cards); "full" shows labelled buttons (server detail header). */
  variant?: 'icons' | 'full';
  /** Which actions the signed-in role may use. Actions set to false are not rendered; omitted means allowed. */
  allowed?: Partial<Record<'start' | 'stop' | 'restart' | 'kill', boolean>>;
}) {
  const installing = state === 'installing';
  const may = (a: 'start' | 'stop' | 'restart' | 'kill') => allowed[a] !== false;
  const canStart = !installing && may('start') && (state === 'offline' || state === 'install_failed');
  const canStop = !installing && may('stop') && (state === 'online' || state === 'starting');
  const canRestart = !installing && may('restart') && state === 'online';
  const canKill = !installing && may('kill') && (state === 'online' || state === 'starting' || state === 'stopping');
  const any = may('start') || may('stop') || may('restart') || may('kill');
  if (!any) return null;

  if (variant === 'icons') {
    return (
      <div className="power-buttons" onClick={(e) => e.stopPropagation()}>
        {may('start') && <Button size={size} variant={canStart ? 'success' : 'outline'} icon={<Play size={15} />} disabled={!canStart} loading={busy === 'start'} onClick={() => onAction('start')} aria-label="Start server" title="Start" />}
        {may('restart') && <Button size={size} variant="outline" icon={<RotateCw size={15} />} disabled={!canRestart} loading={busy === 'restart'} onClick={() => onAction('restart')} aria-label="Restart server" title="Restart" />}
        {may('stop') && <Button size={size} variant="outline" icon={<Square size={14} />} disabled={!canStop} loading={busy === 'stop'} onClick={() => onAction('stop')} aria-label="Stop server" title="Stop" />}
        {may('kill') && <Button size={size} variant="danger-outline" icon={<Skull size={15} />} disabled={!canKill} loading={busy === 'kill'} onClick={() => onAction('kill')} aria-label="Force kill server" title="Force kill" />}
      </div>
    );
  }

  return (
    <div className="power-buttons power-buttons-full">
      {may('start') && (
        <Button variant={canStart ? 'success' : 'outline'} icon={<Play size={16} />} disabled={!canStart} loading={busy === 'start'} onClick={() => onAction('start')}>
          Start
        </Button>
      )}
      {may('restart') && (
        <Button variant="outline" icon={<RotateCw size={16} />} disabled={!canRestart} loading={busy === 'restart'} onClick={() => onAction('restart')}>
          Restart
        </Button>
      )}
      {may('stop') && (
        <Button variant="outline" icon={<Square size={15} />} disabled={!canStop} loading={busy === 'stop'} onClick={() => onAction('stop')}>
          Stop
        </Button>
      )}
      {may('kill') && (
        <Button variant="danger-outline" icon={<Skull size={16} />} disabled={!canKill} loading={busy === 'kill'} onClick={() => onAction('kill')}>
          Kill
        </Button>
      )}
    </div>
  );
}

/** Small inline "copyable" read-only value (redirect URI etc.). */
export function CopyField({ value, label }: { value: string; label?: string }) {
  return (
    <div className="copy-field">
      <code className="copy-field-value">{value}</code>
      <CopyButton value={value} label={label ?? 'Copy'} compact />
    </div>
  );
}
