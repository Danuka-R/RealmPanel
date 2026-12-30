import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  addBlacklist,
  errorMessage,
  getPlayersManage,
  playerManage,
  removeBlacklist,
  whitelistRemove,
  type PlayersManageResponse,
  type ServerPhase,
} from '../../api';
import { Badge, Button, Card, ErrorView, LoadingView, Notice, SectionTitle, useInterval, useToast, type IconName } from '../../components/ui';
import { colors, radius, space } from '../../theme';

const PLAYER_RE = /^[A-Za-z0-9_]{1,16}$/;

function fmtExpiry(expires: string): string | null {
  if (!expires || expires === 'forever') return null;
  const d = new Date(expires);
  if (Number.isNaN(d.getTime())) return null;
  return `until ${d.toLocaleString()}`;
}

export function PlayersTab({ serverId, serverState }: { serverId: string; serverState: ServerPhase }) {
  const toast = useToast();
  const [data, setData] = useState<PlayersManageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [blKind, setBlKind] = useState<'player' | 'ip'>('player');
  const [blValue, setBlValue] = useState('');
  const online = serverState === 'online';

  const load = useCallback(
    async (silent = false) => {
      try {
        const res = await getPlayersManage(serverId);
        setData(res);
        setError(null);
      } catch (err) {
        if (!silent) setError(errorMessage(err));
      }
    },
    [serverId],
  );

  useEffect(() => {
    void load();
  }, [load, serverState]);

  useInterval(
    () => {
      void load(true);
    },
    online ? 6000 : null,
  );

  const run = async (key: string, fn: () => Promise<void>, success: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(success);
      await load(true);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const confirm = (title: string, message: string, verb: string, danger: boolean, fn: () => void) => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: verb, style: danger ? 'destructive' : 'default', onPress: fn },
    ]);
  };

  const submitName = (kind: 'whitelist' | 'op' | 'ban' | 'mute') => {
    const player = name.trim();
    if (!PLAYER_RE.test(player)) {
      setNameError('Use 1-16 letters, numbers or underscores (the exact Minecraft name).');
      return;
    }
    setNameError(null);
    const meta = {
      whitelist: { title: 'Add to whitelist', msg: `Add ${player} to the whitelist?`, verb: 'Add', danger: false, done: `${player} added to the whitelist.` },
      op: { title: 'Make operator', msg: `Give ${player} full operator powers (level 4)?`, verb: 'Make op', danger: false, done: `${player} is now an operator.` },
      ban: { title: 'Ban player', msg: `Ban ${player} from this server?`, verb: 'Ban', danger: true, done: `${player} was banned.` },
      mute: { title: 'Mute player', msg: `Mute ${player} until you unmute them?`, verb: 'Mute', danger: false, done: `${player} is now muted.` },
    }[kind];
    confirm(meta.title, meta.msg, meta.verb, meta.danger, () => {
      void run(`new-${kind}`, async () => {
        if (kind === 'whitelist') await playerManage(serverId, { kind: 'whitelist', player });
        else if (kind === 'op') await playerManage(serverId, { kind: 'op', player, level: 4 });
        else if (kind === 'ban') await playerManage(serverId, { kind: 'ban', player });
        else await playerManage(serverId, { kind: 'mute', player });
      }, meta.done).then(() => setName(''));
    });
  };

  const submitBlacklist = () => {
    const value = blValue.trim();
    if (!value) {
      toast.error(blKind === 'ip' ? 'Enter an IP address.' : 'Enter a player name.');
      return;
    }
    void run('blacklist-add', async () => {
      await addBlacklist(blKind, value);
    }, `${value} added to your shared blacklist.`).then(() => setBlValue(''));
  };

  if (data === null && !error) return <LoadingView label="Loading players…" />;
  if (data === null && error) return <ErrorView message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const renderList = <T,>(
    title: string,
    icon: IconName,
    entries: T[],
    keyOf: (e: T, i: number) => string,
    nameOf: (e: T) => string,
    detailOf: (e: T) => string | null,
    emptyText: string,
    actions: (e: T, key: string) => ReactNode,
  ) => (
    <Card>
      <SectionTitle icon={icon} title={`${title} (${entries.length})`} />
      {entries.length === 0 ? (
        <Text style={styles.emptyText}>{emptyText}</Text>
      ) : (
        entries.map((e, i) => {
          const key = keyOf(e, i);
          const detail = detailOf(e);
          return (
            <View key={key} style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowName} numberOfLines={1}>
                  {nameOf(e)}
                </Text>
                {detail ? (
                  <Text style={styles.rowDetail} numberOfLines={2}>
                    {detail}
                  </Text>
                ) : null}
              </View>
              <View style={styles.rowActions}>{actions(e, key)}</View>
            </View>
          );
        })
      )}
    </Card>
  );

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      {error ? <Notice kind="error" text={error} /> : null}
      {data.lockdownMode ? <Notice kind="warning" text="Lockdown is on: new players are kicked when they try to join. Turn it off in the web panel under Security." /> : null}
      {data.whitelistEnforced ? <Notice kind="info" text="The whitelist is enforced: only players on the whitelist can join." /> : null}

      <Card>
        <SectionTitle icon="people-outline" title={`Online now (${data.online.length})`} right={online ? <Badge label={`${data.online.length}/${data.maxPlayers}`} tone={data.online.length ? 'green' : 'slate'} /> : undefined} />
        {!online ? (
          <Text style={styles.emptyText}>The server is offline, so nobody is playing. The lists below come from its saved files and can be changed at any time.</Text>
        ) : data.online.length === 0 ? (
          <Text style={styles.emptyText}>Nobody is playing right now.</Text>
        ) : (
          data.online.map((player) => {
            const key = `on-${player}`;
            return (
              <View key={key} style={styles.row}>
                <Text style={[styles.rowName, { flex: 1 }]} numberOfLines={1}>
                  {player}
                </Text>
                <View style={styles.rowActions}>
                  <Button
                    title="Kick"
                    size="sm"
                    variant="outline"
                    disabled={!online || busy !== null}
                    loading={busy === `kick-${key}`}
                    onPress={() =>
                      confirm('Kick player', `Kick ${player} from the server? They can rejoin right away.`, 'Kick', false, () =>
                        void run(`kick-${key}`, () => playerManage(serverId, { kind: 'kick', player }), `Kicked ${player}.`),
                      )
                    }
                  />
                  <Button
                    title="Mute"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    loading={busy === `mute-${key}`}
                    onPress={() => void run(`mute-${key}`, () => playerManage(serverId, { kind: 'mute', player }), `${player} is now muted.`)}
                  />
                  <Button
                    icon="ban-outline"
                    size="sm"
                    variant="danger-outline"
                    accessibilityLabel={`Ban ${player}`}
                    disabled={busy !== null}
                    loading={busy === `ban-${key}`}
                    onPress={() =>
                      confirm('Ban player', `Ban ${player} from this server?`, 'Ban', true, () =>
                        void run(`ban-${key}`, () => playerManage(serverId, { kind: 'ban', player }), `Banned ${player}.`),
                      )
                    }
                  />
                </View>
              </View>
            );
          })
        )}
      </Card>

      <Card>
        <SectionTitle icon="person-add-outline" title="Manage a player by name" />
        <Text style={styles.help}>Works for players who are offline too. Type their exact Minecraft name.</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={(v) => {
            setName(v);
            setNameError(null);
          }}
          placeholder="Player name"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={16}
          accessibilityLabel="Player name"
        />
        {nameError ? <Text style={styles.err}>{nameError}</Text> : null}
        <View style={styles.btnRow}>
          <Button title="Whitelist add" size="sm" variant="outline" disabled={busy !== null} loading={busy === 'new-whitelist'} onPress={() => submitName('whitelist')} />
          <Button title="Make op" size="sm" variant="outline" disabled={busy !== null} loading={busy === 'new-op'} onPress={() => submitName('op')} />
          <Button title="Mute" size="sm" variant="outline" disabled={busy !== null} loading={busy === 'new-mute'} onPress={() => submitName('mute')} />
          <Button title="Ban" size="sm" variant="danger-outline" disabled={busy !== null} loading={busy === 'new-ban'} onPress={() => submitName('ban')} />
        </View>
      </Card>

      {renderList(
        'Whitelist',
        'checkmark-done-outline',
        data.whitelist,
        (w) => `wl-${w.uuid}`,
        (w) => w.name,
        () => null,
        'Nobody is on the whitelist yet.',
        (w) => (
          <Button
            title="Remove"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            loading={busy === `wl-${w.name}`}
            onPress={() => void run(`wl-${w.name}`, () => whitelistRemove(serverId, w.name), `${w.name} removed from the whitelist.`)}
          />
        ),
      )}

      {renderList(
        'Operators',
        'shield-outline',
        data.ops,
        (o) => `op-${o.uuid}`,
        (o) => o.name,
        (o) => `Level ${o.level}`,
        'No operators yet.',
        (o) => (
          <Button
            title="Deop"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            loading={busy === `deop-${o.name}`}
            onPress={() => void run(`deop-${o.name}`, () => playerManage(serverId, { kind: 'deop', player: o.name }), `${o.name} is no longer an operator.`)}
          />
        ),
      )}

      {renderList(
        'Banned players',
        'ban-outline',
        data.banned,
        (b) => `ban-${b.uuid || b.name}`,
        (b) => b.name || b.uuid,
        (b) => [b.reason && b.reason !== 'Banned by an operator.' ? b.reason : null, fmtExpiry(b.expires)].filter(Boolean).join(' · ') || null,
        'Nobody is banned.',
        (b) => (
          <Button
            title="Unban"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            loading={busy === `unban-${b.name}`}
            onPress={() => void run(`unban-${b.name}`, () => playerManage(serverId, { kind: 'unban', player: b.name }), `${b.name} is unbanned.`)}
          />
        ),
      )}

      {renderList(
        'Banned IP addresses',
        'globe-outline',
        data.bannedIps,
        (b) => `banip-${b.ip}`,
        (b) => b.ip,
        (b) => [b.reason && b.reason !== 'Banned by an operator.' ? b.reason : null, fmtExpiry(b.expires)].filter(Boolean).join(' · ') || null,
        'No IP addresses are banned.',
        (b) => (
          <Button
            title="Unban IP"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            loading={busy === `unbanip-${b.ip}`}
            onPress={() => void run(`unbanip-${b.ip}`, () => playerManage(serverId, { kind: 'unban-ip', ip: b.ip }), `Unbanned ${b.ip}.`)}
          />
        ),
      )}

      {renderList(
        'Muted players',
        'volume-mute-outline',
        data.mutes,
        (m) => `mute-${m.id}`,
        (m) => m.player,
        (m) => [m.active ? 'Muted' : 'Expired', m.reason, m.until ? `until ${new Date(m.until).toLocaleString()}` : 'permanent'].filter(Boolean).join(' · '),
        'No players are muted.',
        (m) =>
          m.active ? (
            <Button
              title="Unmute"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              loading={busy === `unmute-${m.player}`}
              onPress={() => void run(`unmute-${m.player}`, () => playerManage(serverId, { kind: 'unmute', player: m.player }), `${m.player} is no longer muted.`)}
            />
          ) : null,
      )}

      <Card>
        <SectionTitle icon="shield-half-outline" title={`Shared blacklist (${data.blacklist.length})`} />
        <Text style={styles.help}>
          Players and IP addresses on this list are kicked automatically from every server on your account when they try to join. It works across all of your servers.
        </Text>
        <View style={styles.btnRow}>
          <Button title="Player" size="sm" variant={blKind === 'player' ? 'primary' : 'outline'} onPress={() => setBlKind('player')} />
          <Button title="IP address" size="sm" variant={blKind === 'ip' ? 'primary' : 'outline'} onPress={() => setBlKind('ip')} />
        </View>
        <View style={styles.addRow}>
          <TextInput
            style={[styles.input, { flex: 1 }]}
            value={blValue}
            onChangeText={setBlValue}
            placeholder={blKind === 'ip' ? '203.0.113.10' : 'Player name'}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={64}
            accessibilityLabel="Blacklist value"
          />
          <Button title="Add" icon="add-outline" size="sm" loading={busy === 'blacklist-add'} disabled={busy !== null || !blValue.trim()} onPress={submitBlacklist} />
        </View>
        {data.blacklist.length === 0 ? (
          <Text style={styles.emptyText}>Your shared blacklist is empty.</Text>
        ) : (
          data.blacklist.map((e) => (
            <View key={e.id} style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={styles.rowName} numberOfLines={1}>
                    {e.value}
                  </Text>
                  <Badge label={e.kind === 'ip' ? 'IP' : 'Player'} tone={e.kind === 'ip' ? 'blue' : 'amber'} />
                </View>
                {e.reason ? <Text style={styles.rowDetail}>{e.reason}</Text> : null}
              </View>
              <Button
                icon="trash-outline"
                size="sm"
                variant="danger-outline"
                accessibilityLabel={`Remove ${e.value} from blacklist`}
                disabled={busy !== null}
                loading={busy === `bl-${e.id}`}
                onPress={() => void run(`bl-${e.id}`, () => removeBlacklist(e.id), `${e.value} removed from the blacklist.`)}
              />
            </View>
          ))
        )}
      </Card>

      <Text style={styles.footNoteText}>Lists refresh automatically while the server is online.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: space.xxl, gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowName: { color: colors.text, fontSize: 14.5, fontWeight: '600' },
  rowDetail: { color: colors.muted, fontSize: 12, marginTop: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
  emptyText: { color: colors.muted, fontSize: 13.5, lineHeight: 19 },
  help: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  input: {
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.inputBg,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 15,
  },
  err: { color: colors.redSoft, fontSize: 12.5 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footNoteText: { color: colors.muted, fontSize: 12, paddingHorizontal: 4 },
});
