import { useCallback, useEffect, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  createBackup,
  deleteBackup,
  errorMessage,
  listBackups,
  restoreBackup,
  restoreBackupFromDrive,
  setBackupEncryption,
  type Backup,
  type BackupList,
  type ServerPhase,
} from '../../api';
import { Badge, Button, Card, ErrorView, LoadingView, Notice, SectionTitle, formatBytes, timeAgo, useToast } from '../../components/ui';
import { colors, space } from '../../theme';

const KIND_LABEL: Record<Backup['kind'], string> = {
  world: 'World',
  full: 'Full',
  auto: 'Automatic',
  pre_change: 'Before version change',
};

const KIND_TONE: Record<Backup['kind'], 'teal' | 'blue' | 'slate' | 'amber'> = {
  world: 'teal',
  full: 'blue',
  auto: 'slate',
  pre_change: 'amber',
};

export function BackupsTab({ serverId, serverState, encryptBackups }: { serverId: string; serverState: ServerPhase; encryptBackups?: boolean }) {
  const toast = useToast();
  const [data, setData] = useState<BackupList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState<'world' | 'full' | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [encrypt, setEncrypt] = useState(Boolean(encryptBackups));
  const [savingEncrypt, setSavingEncrypt] = useState(false);
  const stopped = serverState === 'offline' || serverState === 'install_failed';

  const changeEncryption = async (enabled: boolean) => {
    if (savingEncrypt) return;
    setSavingEncrypt(true);
    try {
      const next = await setBackupEncryption(serverId, enabled);
      setEncrypt(next);
      toast.success(next ? 'New backups will be encrypted.' : 'New backups will be saved as normal zip files.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingEncrypt(false);
    }
  };

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      try {
        const res = await listBackups(serverId);
        setData(res);
        setError(null);
      } catch (err) {
        if (!opts.silent) setError(errorMessage(err));
      }
    },
    [serverId],
  );

  useEffect(() => {
    void load();
  }, [load, serverState]);

  const refresh = async () => {
    setRefreshing(true);
    await load({ silent: true });
    setRefreshing(false);
  };

  const doCreate = async (kind: 'world' | 'full') => {
    setCreating(kind);
    setWorking(kind === 'world' ? 'Creating a world backup…' : 'Creating a full backup…');
    try {
      const b = await createBackup(serverId, kind);
      toast.success(`${KIND_LABEL[b.kind]} backup created (${formatBytes(b.size)}).`);
      await load({ silent: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCreating(null);
      setWorking(null);
    }
  };

  const confirmCreate = (kind: 'world' | 'full') => {
    if (kind === 'world') {
      Alert.alert('Backup world', 'Save your world folders into a backup? Plugins and settings are not included.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Back up world', onPress: () => void doCreate('world') },
      ]);
    } else {
      Alert.alert('Full backup', 'Save the whole server folder — world, plugins, mods and settings — into one backup?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Back up everything', onPress: () => void doCreate('full') },
      ]);
    }
  };

  const doRestore = async (b: Backup, fromDrive: boolean) => {
    setBusyId(b.id);
    setWorking(fromDrive ? 'Downloading from Google Drive and restoring…' : 'Restoring backup…');
    try {
      if (fromDrive) await restoreBackupFromDrive(serverId, b.id);
      else await restoreBackup(serverId, b.id);
      toast.success(fromDrive ? 'Backup restored from Google Drive.' : 'Backup restored. Start the server to load it.');
      await load({ silent: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
      setWorking(null);
    }
  };

  const confirmRestore = (b: Backup, fromDrive: boolean) => {
    const worldOnly = b.kind === 'world';
    const when = new Date(b.created_at).toLocaleString();
    const detail = worldOnly
      ? 'Only the world folders in this backup are replaced. Plugins, mods and settings stay as they are.'
      : 'Everything in the server folder (world, plugins, mods and settings) is replaced with the contents of this backup.';
    Alert.alert(
      fromDrive ? 'Restore from Google Drive?' : 'Restore this backup?',
      `${when} — ${KIND_LABEL[b.kind]} backup.\n\n${detail}\n\nYour current files will be overwritten.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore', style: 'destructive', onPress: () => void doRestore(b, fromDrive) },
      ],
    );
  };

  const doDelete = async (b: Backup) => {
    setBusyId(b.id);
    setWorking('Deleting backup…');
    try {
      const target = b.hasLocal && b.hasDrive ? 'both' : b.hasDrive ? 'drive' : 'local';
      await deleteBackup(serverId, b.id, target);
      toast.success('Backup deleted.');
      await load({ silent: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
      setWorking(null);
    }
  };

  const confirmDelete = (b: Backup) => {
    const where = b.hasLocal && b.hasDrive ? 'from this panel and from Google Drive' : b.hasDrive ? 'from Google Drive' : 'from this panel';
    Alert.alert('Delete backup', `Delete the ${KIND_LABEL[b.kind].toLowerCase()} backup from ${new Date(b.created_at).toLocaleDateString()} ${where}? This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void doDelete(b) },
    ]);
  };

  if (data === null && !error) return <LoadingView label="Loading backups…" />;
  if (data === null && error) return <ErrorView message={error} onRetry={() => void load()} />;
  if (!data) return null;

  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} />}
    >
      {working ? (
        <Notice
          kind="info"
          text={working}
          action={<Button title="Refresh list" size="sm" variant="outline" onPress={() => void load({ silent: true })} />}
        />
      ) : null}

      <Card>
        <SectionTitle icon="cloud-upload-outline" title="Create a backup" />
        <Text style={styles.help}>
          Backups can be made while the server runs. A world backup is small and quick; a full backup copies everything.
        </Text>
        <View style={styles.btnRow}>
          <Button
            title="Back up world"
            icon="earth-outline"
            variant="primary"
            loading={creating === 'world'}
            disabled={creating !== null || busyId !== null || serverState === 'installing'}
            onPress={() => confirmCreate('world')}
          />
          <Button
            title="Full backup"
            icon="archive-outline"
            variant="outline"
            loading={creating === 'full'}
            disabled={creating !== null || busyId !== null || serverState === 'installing'}
            onPress={() => confirmCreate('full')}
          />
        </View>
      </Card>

      <Card>
        <SectionTitle
          icon="lock-closed-outline"
          title="Backup encryption"
          right={<Badge label={encrypt ? 'On' : 'Off'} tone={encrypt ? 'green' : 'slate'} />}
        />
        <View style={styles.encryptRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.encryptLabel}>Encrypt new backups</Text>
            <Text style={styles.help}>
              New backups are encrypted before they are saved on the panel or uploaded to Google Drive. Restoring and downloading through RealmPanel decrypts them automatically.
            </Text>
          </View>
          <Switch
            value={encrypt}
            onValueChange={(v) => void changeEncryption(v)}
            disabled={savingEncrypt}
            trackColor={{ false: colors.surface3, true: colors.accent2 }}
            thumbColor={encrypt ? '#ecfeff' : '#cbd5e1'}
            accessibilityLabel="Encrypt new backups"
          />
        </View>
      </Card>

      {data.driveConnected && data.driveBackupEnabled ? (
        <Notice kind="success" text="Google Drive backup is on for this server. New backups are copied to your Drive automatically." />
      ) : data.driveConnected ? (
        <Notice kind="info" text="Google Drive is connected. Turn on “Drive backup” for this server in the web panel to copy new backups automatically." />
      ) : null}

      <View style={styles.listHead}>
        <Text style={styles.listTitle}>Saved backups ({data.backups.length})</Text>
      </View>

      {data.backups.length === 0 ? (
        <Card>
          <View style={styles.empty}>
            <Ionicons name="archive-outline" size={28} color={colors.accent} />
            <Text style={styles.emptyTitle}>No backups yet</Text>
            <Text style={styles.emptyText}>Create your first backup above. Automatic daily backups can be switched on in the web panel.</Text>
          </View>
        </Card>
      ) : (
        data.backups.map((b) => {
          const isBusy = busyId === b.id;
          const canRestoreLocal = b.hasLocal && stopped;
          const canRestoreDrive = !b.hasLocal && b.hasDrive && stopped;
          return (
            <Card key={b.id} style={{ opacity: isBusy ? 0.6 : 1 }}>
              <View style={styles.itemHead}>
                <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                  <View style={styles.badgeRow}>
                    <Badge label={KIND_LABEL[b.kind]} tone={KIND_TONE[b.kind]} />
                    {b.hasLocal ? <Badge label="On panel" tone="slate" icon="server-outline" /> : null}
                    {b.hasDrive ? <Badge label="Google Drive" tone="green" icon="cloud-done-outline" /> : null}
                    {b.isEncrypted ? <Badge label="Encrypted" tone="blue" icon="lock-closed-outline" /> : null}
                  </View>
                  <Text style={styles.itemDate}>{new Date(b.created_at).toLocaleString()}</Text>
                  <Text style={styles.itemMeta} numberOfLines={1}>
                    {timeAgo(b.created_at)} · {formatBytes(b.size)}
                  </Text>
                  {b.note ? <Text style={styles.itemNote}>{b.note}</Text> : null}
                </View>
              </View>
              <View style={styles.btnRow}>
                {canRestoreLocal ? (
                  <Button
                    title="Restore"
                    icon="time-outline"
                    size="sm"
                    variant="outline"
                    loading={isBusy}
                    disabled={busyId !== null || creating !== null}
                    onPress={() => confirmRestore(b, false)}
                  />
                ) : null}
                {canRestoreDrive ? (
                  <Button
                    title="Restore from Drive"
                    icon="cloud-download-outline"
                    size="sm"
                    variant="outline"
                    loading={isBusy}
                    disabled={busyId !== null || creating !== null}
                    onPress={() => confirmRestore(b, true)}
                  />
                ) : null}
                {!stopped && (b.hasLocal || b.hasDrive) ? (
                  <Text style={styles.stopHint}>Stop the server to restore</Text>
                ) : null}
                <View style={{ flex: 1 }} />
                <Button
                  icon="trash-outline"
                  size="sm"
                  variant="danger-outline"
                  accessibilityLabel="Delete backup"
                  disabled={busyId !== null || creating !== null}
                  onPress={() => confirmDelete(b)}
                />
              </View>
            </Card>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: space.xxl, gap: 12 },
  help: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2, marginTop: 2 },
  listTitle: { color: colors.text2, fontSize: 13.5, fontWeight: '700', letterSpacing: 0.2 },
  empty: { alignItems: 'center', paddingVertical: 16, gap: 6 },
  emptyTitle: { color: colors.text, fontSize: 15.5, fontWeight: '700' },
  emptyText: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  itemHead: { flexDirection: 'row', gap: 10 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  itemDate: { color: colors.text, fontSize: 15, fontWeight: '600' },
  itemMeta: { color: colors.muted, fontSize: 12.5 },
  itemNote: { color: colors.text2, fontSize: 13, fontStyle: 'italic' },
  stopHint: { color: colors.amber, fontSize: 12.5 },
  encryptRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  encryptLabel: { color: colors.text, fontSize: 14, fontWeight: '600', marginBottom: 3 },
});
