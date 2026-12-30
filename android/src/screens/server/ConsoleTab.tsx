import { useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
  type ScrollViewInstance,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ConsoleSocket } from '../../useConsoleSocket';
import type { ServerPhase } from '../../api';
import { Button, Notice, useToast } from '../../components/ui';
import { colors, radius, space } from '../../theme';

function lineColor(line: string): string {
  if (/\[ERROR\]|\bERROR\b|Exception|Caused by:|FAILED/i.test(line)) return colors.redSoft;
  if (/\[WARN(ING)?\]|\bWARN\b/i.test(line)) return colors.amber;
  if (/joined the game/i.test(line)) return '#6ee7b7';
  if (/left the game|lost connection/i.test(line)) return colors.muted;
  if (/\bDone \(/.test(line) || /Starting minecraft server/i.test(line)) return colors.tealSoft;
  return colors.text2;
}

export function ConsoleTab({ socket, serverState, canSend }: { socket: ConsoleSocket; serverState: ServerPhase; canSend: boolean }) {
  const toast = useToast();
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const atBottom = useRef(true);

  const colored = useMemo(() => socket.lines.map((line) => ({ line, color: lineColor(line) })), [socket.lines]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
  };

  const onContentSizeChange = () => {
    if (atBottom.current) scrollRef.current?.scrollToEnd({ animated: false });
  };

  const jumpToBottom = () => {
    atBottom.current = true;
    scrollRef.current?.scrollToEnd({ animated: true });
  };

  const submit = async (preset?: string) => {
    if (!canSend) {
      toast.error('Your role cannot send console commands.');
      return;
    }
    let cmd = (preset ?? command).replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) return;
    // Minecraft console commands always begin with a slash; add it if the user forgot.
    if (!cmd.startsWith('/')) cmd = `/${cmd}`;
    setSending(true);
    const result = await socket.send(cmd);
    setSending(false);
    if (!result.ok) {
      toast.error(result.error || 'Could not send the command.');
      return;
    }
    setCommand('');
    setHistory((h) => [cmd, ...h.filter((x) => x !== cmd)].slice(0, 6));
  };

  const placeholder =
    serverState === 'online'
      ? 'Type a command, e.g. /say hello'
      : 'The server is offline — commands work once it is online';

  return (
    <View style={styles.wrap}>
      <View style={styles.statusRow}>
        <View style={styles.connRow}>
          <View style={[styles.connDot, { backgroundColor: socket.connected ? colors.green : colors.amber }]} />
          <Text style={styles.connText}>{socket.connected ? 'Live console connected' : 'Connecting to live console…'}</Text>
        </View>
        <Pressable onPress={socket.clear} hitSlop={8} style={styles.clearBtn} accessibilityRole="button" accessibilityLabel="Clear console view">
          <Ionicons name="trash-outline" size={14} color={colors.muted} />
          <Text style={styles.clearText}>Clear view</Text>
        </Pressable>
      </View>

      {socket.error ? (
        <View style={{ marginBottom: 8 }}>
          <Notice
            kind="warning"
            text={socket.error}
            action={<Button title="Retry" size="sm" variant="outline" onPress={socket.reconnect} />}
          />
        </View>
      ) : null}

      <View style={styles.console}>
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={styles.consoleContent}
          onScroll={onScroll}
          scrollEventThrottle={80}
          onContentSizeChange={onContentSizeChange}
          accessibilityLabel="Server console output"
        >
          {colored.length === 0 ? (
            <Text style={styles.emptyConsole}>
              {serverState === 'online' ? 'No console output yet.' : 'No console output yet. Start the server to see its log here.'}
            </Text>
          ) : (
            colored.map((item, i) => (
              <Text key={i} selectable style={[styles.line, { color: item.color }]}>
                {item.line}
              </Text>
            ))
          )}
        </ScrollView>
        {colored.length > 6 ? (
          <Pressable onPress={jumpToBottom} style={styles.jumpBtn} accessibilityRole="button" accessibilityLabel="Scroll to newest output">
            <Ionicons name="arrow-down" size={16} color={colors.text} />
          </Pressable>
        ) : null}
      </View>

      {canSend ? (
        <>
          {history.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.historyRow} keyboardShouldPersistTaps="handled">
              {history.map((h) => (
                <Pressable key={h} onPress={() => setCommand(h)} style={styles.historyChip} accessibilityRole="button" accessibilityLabel={`Use command ${h}`}>
                  <Text style={styles.historyText} numberOfLines={1}>
                    {h}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              value={command}
              onChangeText={setCommand}
              placeholder={placeholder}
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              blurOnSubmit={false}
              onSubmitEditing={() => void submit()}
              editable={!sending}
              accessibilityLabel="Console command"
            />
            <Pressable
              onPress={() => void submit()}
              disabled={sending || !command.trim()}
              style={({ pressed }) => [styles.sendBtn, (sending || !command.trim()) && { opacity: 0.45 }, pressed && { opacity: 0.8 }]}
              accessibilityRole="button"
              accessibilityLabel="Send command"
            >
              <Ionicons name="send" size={17} color={colors.accentInk} />
            </Pressable>
          </View>
        </>
      ) : (
        <View style={{ marginTop: 8 }}>
          <Notice kind="info" text="Your role can watch the console but cannot send commands." />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, paddingHorizontal: 2 },
  connRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  connDot: { width: 7, height: 7, borderRadius: 4 },
  connText: { color: colors.muted, fontSize: 12.5 },
  clearBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4, paddingHorizontal: 6 },
  clearText: { color: colors.muted, fontSize: 12.5, fontWeight: '600' },
  console: {
    flex: 1,
    backgroundColor: colors.consoleBg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  consoleContent: { padding: space.md, gap: 2, flexGrow: 1 },
  emptyConsole: { color: colors.muted, fontSize: 13, fontFamily: 'monospace', lineHeight: 19 },
  line: { fontFamily: 'monospace', fontSize: 12, lineHeight: 17.5 },
  jumpBtn: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface3,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  historyRow: { gap: 6, paddingTop: 8 },
  historyChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    maxWidth: 190,
  },
  historyText: { color: colors.text2, fontSize: 12, fontFamily: 'monospace' },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  input: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.inputBg,
    paddingHorizontal: 13,
    color: colors.text,
    fontSize: 14.5,
    fontFamily: 'monospace',
  },
  sendBtn: {
    width: 46,
    height: 46,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent2,
  },
});
