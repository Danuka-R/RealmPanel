import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, space } from '../theme';
import type { ServerPhase } from '../api';

export type IconName = keyof typeof Ionicons.glyphMap;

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
  const insets = useSafeAreaInsets();

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-2), { id, kind, message }]);
      setTimeout(() => dismiss(id), kind === 'error' ? 6000 : 4000);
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
      <View pointerEvents="box-none" style={[styles.toastStack, { bottom: insets.bottom + 74 }]}>
        {toasts.map((t) => (
          <Pressable
            key={t.id}
            onPress={() => dismiss(t.id)}
            accessibilityRole="alert"
            accessibilityLabel={t.message}
            style={[
              styles.toast,
              t.kind === 'success' && { borderColor: colors.greenBorder },
              t.kind === 'error' && { borderColor: colors.redBorder },
              t.kind === 'info' && { borderColor: colors.blueBorder },
            ]}
          >
            <Ionicons
              name={t.kind === 'success' ? 'checkmark-circle' : t.kind === 'error' ? 'alert-circle' : 'information-circle'}
              size={18}
              color={t.kind === 'success' ? colors.green : t.kind === 'error' ? colors.red : colors.blue}
              style={{ marginTop: 1 }}
            />
            <Text style={styles.toastText}>{t.message}</Text>
          </Pressable>
        ))}
      </View>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

export function Spinner({ size = 18, color = colors.accent }: { size?: number; color?: string }) {
  return <ActivityIndicator size={size} color={color} />;
}

type ButtonVariant = 'primary' | 'success' | 'outline' | 'ghost' | 'danger' | 'danger-outline';

interface ButtonProps extends Omit<PressableProps, 'style' | 'children'> {
  title?: string;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: IconName;
  loading?: boolean;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
}

const BUTTON_BG: Record<ButtonVariant, string> = {
  primary: colors.accent2,
  success: '#22c55e',
  outline: 'rgba(148, 163, 184, 0.08)',
  ghost: 'transparent',
  danger: colors.redStrong,
  'danger-outline': 'rgba(239, 68, 68, 0.1)',
};

const BUTTON_BORDER: Record<ButtonVariant, string> = {
  primary: 'transparent',
  success: 'transparent',
  outline: colors.borderStrong,
  ghost: 'transparent',
  danger: 'transparent',
  'danger-outline': colors.redBorder,
};

const BUTTON_FG: Record<ButtonVariant, string> = {
  primary: colors.accentInk,
  success: '#052e16',
  outline: colors.text,
  ghost: colors.text2,
  danger: colors.white,
  'danger-outline': colors.redSoft,
};

export function Button({
  title,
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  fullWidth = false,
  disabled,
  style,
  compact = false,
  ...rest
}: ButtonProps) {
  const isDisabled = Boolean(disabled) || loading;
  const fg = BUTTON_FG[variant];
  const dims = size === 'sm' ? { minHeight: 36, paddingHorizontal: 11 } : { minHeight: 46, paddingHorizontal: 16 };
  const iconOnly = !title;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title ?? rest.accessibilityLabel}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.button,
        dims,
        {
          backgroundColor: BUTTON_BG[variant],
          borderColor: BUTTON_BORDER[variant],
          opacity: isDisabled ? 0.45 : pressed ? 0.82 : 1,
        },
        iconOnly && { width: size === 'sm' ? 36 : 44, paddingHorizontal: 0 },
        fullWidth && { alignSelf: 'stretch' },
        compact && { minHeight: 32, paddingHorizontal: 9 },
        style,
      ]}
      {...rest}
    >
      {loading ? (
        <ActivityIndicator size="small" color={fg} />
      ) : icon ? (
        <Ionicons name={icon} size={size === 'sm' ? 15 : 17} color={fg} />
      ) : null}
      {title ? (
        <Text numberOfLines={1} style={[styles.buttonText, { color: fg, fontSize: size === 'sm' ? 13 : 15 }]}>
          {title}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function Badge({ label, tone = 'slate', icon }: { label: string; tone?: 'slate' | 'teal' | 'green' | 'amber' | 'red' | 'blue'; icon?: IconName }) {
  const map = {
    slate: { bg: colors.slateBg, border: colors.slateBorder, fg: '#cbd5e1' },
    teal: { bg: colors.accentBg, border: colors.accentBorder, fg: '#7ff0e2' },
    green: { bg: colors.greenBg, border: colors.greenBorder, fg: '#86efac' },
    amber: { bg: colors.amberBg, border: colors.amberBorder, fg: '#fcd34d' },
    red: { bg: colors.redBg, border: colors.redBorder, fg: colors.redSoft },
    blue: { bg: colors.blueBg, border: colors.blueBorder, fg: '#7dd3fc' },
  }[tone];
  return (
    <View style={[styles.badge, { backgroundColor: map.bg, borderColor: map.border }]}>
      {icon ? <Ionicons name={icon} size={11} color={map.fg} /> : null}
      <Text style={[styles.badgeText, { color: map.fg }]}>{label}</Text>
    </View>
  );
}

const PHASE_LABEL: Record<ServerPhase, string> = {
  online: 'Online',
  offline: 'Offline',
  starting: 'Starting…',
  stopping: 'Stopping…',
  installing: 'Installing…',
  install_failed: 'Install failed',
};

export function phaseLabel(state: ServerPhase): string {
  return PHASE_LABEL[state] ?? state;
}

export function StatusPill({ state }: { state: ServerPhase }) {
  const map: Record<ServerPhase, { bg: string; border: string; fg: string }> = {
    online: { bg: colors.greenBg, border: colors.greenBorder, fg: '#6ee7b7' },
    offline: { bg: 'rgba(148,163,184,0.1)', border: colors.slateBorder, fg: '#a9b6c9' },
    starting: { bg: colors.amberBg, border: colors.amberBorder, fg: '#fcd34d' },
    stopping: { bg: colors.amberBg, border: colors.amberBorder, fg: '#fcd34d' },
    installing: { bg: colors.blueBg, border: colors.blueBorder, fg: '#7dd3fc' },
    install_failed: { bg: colors.redBg, border: colors.redBorder, fg: colors.redSoft },
  };
  const tone = map[state] ?? map.offline;
  return (
    <View style={[styles.statusPill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
      <View style={[styles.statusDot, { backgroundColor: tone.fg }]} />
      <Text style={[styles.statusText, { color: tone.fg }]}>{phaseLabel(state)}</Text>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionTitle({ icon, title, right }: { icon?: IconName; title: string; right?: ReactNode }) {
  return (
    <View style={styles.sectionTitleRow}>
      <View style={styles.sectionTitleLeft}>
        {icon ? <Ionicons name={icon} size={18} color={colors.accent} /> : null}
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {right}
    </View>
  );
}

export function Notice({ kind = 'info', text, children, action }: { kind?: 'info' | 'success' | 'warning' | 'error'; text?: string; children?: ReactNode; action?: ReactNode }) {
  const map = {
    info: { bg: 'rgba(56, 189, 248, 0.07)', border: 'rgba(56, 189, 248, 0.26)', icon: 'information-circle' as IconName, fg: '#7dd3fc' },
    success: { bg: 'rgba(52, 211, 153, 0.08)', border: colors.greenBorder, icon: 'checkmark-circle' as IconName, fg: colors.green },
    warning: { bg: 'rgba(251, 191, 36, 0.07)', border: colors.amberBorder, icon: 'warning' as IconName, fg: colors.amber },
    error: { bg: 'rgba(248, 113, 113, 0.08)', border: colors.redBorder, icon: 'alert-circle' as IconName, fg: colors.red },
  }[kind];
  return (
    <View style={[styles.notice, { backgroundColor: map.bg, borderColor: map.border }]}>
      <Ionicons name={map.icon} size={17} color={map.fg} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        {text ? <Text style={[styles.noticeText, kind === 'error' && { color: '#fecaca' }]}>{text}</Text> : children}
      </View>
      {action ? <View style={{ alignSelf: 'center' }}>{action}</View> : null}
    </View>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: IconName; title: string; text?: string; action?: ReactNode }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Ionicons name={icon} size={30} color={colors.accent} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {text ? <Text style={styles.emptyText}>{text}</Text> : null}
      {action ? <View style={{ marginTop: 12 }}>{action}</View> : null}
    </View>
  );
}

export function LoadingView({ label = 'Loading…' }: { label?: string }) {
  return (
    <View style={styles.loading}>
      <ActivityIndicator size="large" color={colors.accent} />
      <Text style={{ color: colors.muted, marginTop: 10 }}>{label}</Text>
    </View>
  );
}

export function Field({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string | null;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
      {error ? (
        <Text style={styles.fieldError}>{error}</Text>
      ) : hint ? (
        <Text style={styles.fieldHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

export function Mono({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[{ fontFamily: 'monospace', fontSize: 13, color: colors.text2 }, style]}>{children}</Text>;
}

export function formatMb(mb: number): string {
  const n = Number(mb) || 0;
  if (n >= 1024) return `${(n / 1024).toFixed(n % 1024 === 0 ? 0 : 1)} GB`;
  return `${Math.round(n)} MB`;
}

export function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diff = Date.now() - t;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60000);
  let label: string;
  if (mins < 1) label = 'just now';
  else if (mins < 60) label = `${mins} min`;
  else if (mins < 1440) label = `${Math.floor(mins / 60)} h`;
  else label = `${Math.floor(mins / 1440)} d`;
  if (label === 'just now') return label;
  return future ? `in ${label}` : `${label} ago`;
}

export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={{ padding: space.lg }}>
      <Notice kind="error" text={message} action={onRetry ? <Button title="Try again" variant="outline" size="sm" onPress={onRetry} /> : undefined} />
    </View>
  );
}

/** Keeps a value fresh on an interval while `active` is true. */
export function useInterval(fn: () => void, ms: number | null): void {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (ms === null) return;
    const timer = setInterval(() => saved.current(), ms);
    return () => clearInterval(timer);
  }, [ms]);
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

export const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  buttonText: { fontWeight: '700', letterSpacing: 0.1 },

  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  badgeText: { fontSize: 11.5, fontWeight: '700' },

  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: 12.5, fontWeight: '700' },

  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: 12,
  },

  sectionTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  sectionTitleLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  sectionTitle: { color: colors.text, fontSize: 16.5, fontWeight: '700', flexShrink: 1 },

  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  noticeText: { color: colors.text2, fontSize: 13.5, lineHeight: 19.5 },

  empty: { alignItems: 'center', paddingVertical: 38, paddingHorizontal: 20, gap: 7 },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    marginBottom: 4,
  },
  emptyTitle: { color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  emptyText: { color: colors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center', maxWidth: 320 },

  loading: { alignItems: 'center', justifyContent: 'center', paddingVertical: 44 },

  fieldLabel: { color: colors.text2, fontSize: 13.5, fontWeight: '600' },
  fieldError: { color: colors.redSoft, fontSize: 12.5, lineHeight: 18 },
  fieldHint: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },

  toastStack: { position: 'absolute', left: 12, right: 12, gap: 8, zIndex: 50 },
  toast: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    paddingHorizontal: 13,
    paddingVertical: 11,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  toastText: { flex: 1, color: colors.text, fontSize: 13.5, lineHeight: 19.5 },

  input: {
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.inputBg,
    paddingHorizontal: 13,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
  },
  inputError: { borderColor: 'rgba(248, 113, 113, 0.65)' },
  segmented: {
    flexDirection: 'row',
    backgroundColor: 'rgba(7, 13, 24, 0.6)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
    gap: 3,
  },
  segment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: radius.sm + 1,
  },
  segmentActive: { backgroundColor: colors.accentBg, borderWidth: 1, borderColor: colors.accentBorder },
  segmentText: { color: colors.muted, fontSize: 12.5, fontWeight: '700' },
  segmentTextActive: { color: '#ccfbf1' },

  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  muted: { color: colors.muted },
  small: { fontSize: 12.5 },
  flex1: { flex: 1, minWidth: 0 },
});
