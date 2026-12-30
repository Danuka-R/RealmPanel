import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  errorMessage,
  getAlerts,
  getJvm,
  saveAlerts,
  saveJvm,
  testAlerts,
  type JvmSettings,
  type ServerAlerts,
} from '../../api';
import { Badge, Button, Card, ErrorView, LoadingView, Notice, SectionTitle, useToast } from '../../components/ui';
import { colors, radius, space } from '../../theme';

export function AlertsTab({ serverId, can }: { serverId: string; can: (permission: string) => boolean }) {
  const toast = useToast();
  const canManage = can('server.alerts');
  const [alerts, setAlerts] = useState<ServerAlerts | null>(null);
  const [jvm, setJvm] = useState<JvmSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable copies
  const [webhook, setWebhook] = useState('');
  const [alertCrash, setAlertCrash] = useState(true);
  const [alertJoin, setAlertJoin] = useState(false);
  const [alertSecurity, setAlertSecurity] = useState(true);
  const [crashRestartEnabled, setCrashRestartEnabled] = useState(false);
  const [crashRestartMax, setCrashRestartMax] = useState('3');
  const [crashRestartWindowMin, setCrashRestartWindowMin] = useState('10');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [aikarFlags, setAikarFlags] = useState(false);
  const [customJvmArgs, setCustomJvmArgs] = useState('');
  const [savingJvm, setSavingJvm] = useState(false);

  const applyAlerts = useCallback((a: ServerAlerts) => {
    setAlerts(a);
    setAlertCrash(a.alertCrash);
    setAlertJoin(a.alertJoin);
    setAlertSecurity(a.alertSecurity);
    setCrashRestartEnabled(a.crashRestartEnabled);
    setCrashRestartMax(String(a.crashRestartMax));
    setCrashRestartWindowMin(String(a.crashRestartWindowMin));
  }, []);

  const load = useCallback(async () => {
    try {
      const [a, j] = await Promise.all([getAlerts(serverId), getJvm(serverId)]);
      applyAlerts(a);
      setJvm(j);
      setAikarFlags(j.aikarFlags);
      setCustomJvmArgs(j.customJvmArgs ?? '');
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [serverId, applyAlerts]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (removeWebhook = false) => {
    if (!canManage) return;
    const max = Number(crashRestartMax);
    const win = Number(crashRestartWindowMin);
    if (!Number.isInteger(max) || max < 1 || max > 20) {
      toast.error('Restart attempts must be a whole number between 1 and 20.');
      return;
    }
    if (!Number.isInteger(win) || win < 1 || win > 1440) {
      toast.error('Restart window must be a whole number of minutes between 1 and 1440.');
      return;
    }
    setSaving(true);
    try {
      const body: Parameters<typeof saveAlerts>[1] = {
        alertCrash,
        alertJoin,
        alertSecurity,
        crashRestartEnabled,
        crashRestartMax: max,
        crashRestartWindowMin: win,
      };
      if (removeWebhook) body.discordWebhook = '';
      else if (webhook.trim()) body.discordWebhook = webhook.trim();
      const next = await saveAlerts(serverId, body);
      applyAlerts(next);
      setWebhook('');
      toast.success(removeWebhook ? 'Discord webhook removed.' : 'Alert settings saved.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const confirmRemoveWebhook = () => {
    Alert.alert('Remove Discord webhook', 'RealmPanel will stop sending server alerts to Discord.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void save(true) },
    ]);
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const r = await testAlerts(serverId);
      if (r.ok) toast.success('Test message sent to Discord.');
      else toast.error(`Discord answered with HTTP ${r.status || 'error'}. Check the webhook URL.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const saveJvmSettings = async () => {
    if (!canManage) return;
    setSavingJvm(true);
    try {
      const next = await saveJvm(serverId, { aikarFlags, customJvmArgs: customJvmArgs.trim() ? customJvmArgs.trim() : null });
      setJvm(next);
      setCustomJvmArgs(next.customJvmArgs ?? '');
      setAikarFlags(next.aikarFlags);
      toast.success('JVM settings saved. Restart the server to apply them.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingJvm(false);
    }
  };

  if (alerts === null && !error) return <LoadingView label="Loading alerts…" />;
  if (alerts === null && error) return <ErrorView message={error} onRetry={() => void load()} />;
  if (!alerts) return null;

  const disabled = !canManage;

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      {error ? <Notice kind="error" text={error} /> : null}
      {disabled ? <Notice kind="info" text="Your role can see alert settings but cannot change them." /> : null}

      <Card>
        <SectionTitle
          icon="notifications-outline"
          title="Discord alerts"
          right={alerts.configured ? <Badge label="Webhook set" tone="green" icon="checkmark-circle-outline" /> : <Badge label="Not set" tone="slate" />}
        />
        <Text style={styles.help}>
          RealmPanel sends a message to your Discord channel when the server crashes, when players join, or when something suspicious happens. Create a webhook in Discord
          (Channel settings → Integrations → Webhooks) and paste its URL here. The webhook is stored encrypted and never shown again.
        </Text>
        <TextInput
          style={styles.input}
          value={webhook}
          onChangeText={setWebhook}
          placeholder={alerts.configured ? 'Paste a new webhook URL to replace the saved one' : 'https://discord.com/api/webhooks/…'}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          editable={!disabled}
          accessibilityLabel="Discord webhook URL"
        />
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>Crash alerts</Text>
            <Text style={styles.switchHint}>Tell me when the server crashes or stops unexpectedly.</Text>
          </View>
          <Switch
            value={alertCrash}
            onValueChange={setAlertCrash}
            disabled={disabled}
            trackColor={{ false: colors.surface3, true: colors.accent2 }}
            thumbColor={alertCrash ? '#ecfeff' : '#cbd5e1'}
            accessibilityLabel="Crash alerts"
          />
        </View>
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>Join alerts</Text>
            <Text style={styles.switchHint}>Tell me when a player joins the server.</Text>
          </View>
          <Switch
            value={alertJoin}
            onValueChange={setAlertJoin}
            disabled={disabled}
            trackColor={{ false: colors.surface3, true: colors.accent2 }}
            thumbColor={alertJoin ? '#ecfeff' : '#cbd5e1'}
            accessibilityLabel="Join alerts"
          />
        </View>
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>Security alerts</Text>
            <Text style={styles.switchHint}>Blocked IPs, blocked joins, suspicious console commands and similar.</Text>
          </View>
          <Switch
            value={alertSecurity}
            onValueChange={setAlertSecurity}
            disabled={disabled}
            trackColor={{ false: colors.surface3, true: colors.accent2 }}
            thumbColor={alertSecurity ? '#ecfeff' : '#cbd5e1'}
            accessibilityLabel="Security alerts"
          />
        </View>
        <View style={styles.btnRow}>
          <Button title={saving ? 'Saving…' : 'Save alert settings'} icon="save-outline" loading={saving} disabled={disabled || !canManage} onPress={() => void save(false)} style={{ flex: 1 }} />
          <Button title="Send test" icon="paper-plane-outline" variant="outline" loading={testing} disabled={!alerts.configured} onPress={() => void sendTest()} />
          {alerts.configured ? <Button title="Remove webhook" icon="trash-outline" variant="danger-outline" disabled={disabled} onPress={confirmRemoveWebhook} /> : null}
        </View>
      </Card>

      <Card>
        <SectionTitle
          icon="refresh-circle-outline"
          title="Crash auto-restart"
          right={crashRestartEnabled ? <Badge label="On" tone="green" /> : <Badge label="Off" tone="slate" />}
        />
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>Restart automatically after a crash</Text>
            <Text style={styles.switchHint}>If the server crashes, start it again — but only up to the limit below so it never loops forever.</Text>
          </View>
          <Switch
            value={crashRestartEnabled}
            onValueChange={setCrashRestartEnabled}
            disabled={disabled}
            trackColor={{ false: colors.surface3, true: colors.accent2 }}
            thumbColor={crashRestartEnabled ? '#ecfeff' : '#cbd5e1'}
            accessibilityLabel="Crash auto-restart"
          />
        </View>
        <View style={styles.formRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldLabel}>Max restart attempts</Text>
            <TextInput
              style={styles.input}
              value={crashRestartMax}
              onChangeText={(v) => setCrashRestartMax(v.replace(/[^\d]/g, ''))}
              keyboardType="number-pad"
              maxLength={2}
              editable={!disabled && crashRestartEnabled}
              accessibilityLabel="Max restart attempts"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldLabel}>Within minutes</Text>
            <TextInput
              style={styles.input}
              value={crashRestartWindowMin}
              onChangeText={(v) => setCrashRestartWindowMin(v.replace(/[^\d]/g, ''))}
              keyboardType="number-pad"
              maxLength={4}
              editable={!disabled && crashRestartEnabled}
              accessibilityLabel="Restart window in minutes"
            />
          </View>
        </View>
        <Button title="Save crash restart" icon="save-outline" variant="outline" loading={saving} disabled={disabled} onPress={() => void save(false)} />
      </Card>

      {jvm ? (
        <Card>
          <SectionTitle icon="hardware-chip-outline" title="JVM flags (performance)" right={aikarFlags ? <Badge label="Aikar flags on" tone="teal" /> : undefined} />
          <Text style={styles.help}>
            Aikar&apos;s flags are well-tested Java settings that reduce lag spikes on Paper and Purpur servers. Custom JVM arguments are optional and every argument must start with “-”.
            Restart the server after saving.
          </Text>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.switchLabel}>Use Aikar&apos;s flags</Text>
              <Text style={styles.switchHint}>Adds -XX:+UseG1GC and related garbage-collector tuning.</Text>
            </View>
            <Switch
              value={aikarFlags}
              onValueChange={setAikarFlags}
              disabled={disabled}
              trackColor={{ false: colors.surface3, true: colors.accent2 }}
              thumbColor={aikarFlags ? '#ecfeff' : '#cbd5e1'}
              accessibilityLabel="Aikar flags"
            />
          </View>
          <Text style={styles.fieldLabel}>Custom JVM arguments (optional)</Text>
          <TextInput
            style={[styles.input, { fontFamily: 'monospace', fontSize: 13 }]}
            value={customJvmArgs}
            onChangeText={setCustomJvmArgs}
            placeholder="-XX:+UseG1GC -XX:MaxGCPauseMillis=200"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled}
            accessibilityLabel="Custom JVM arguments"
          />
          <Button title="Save JVM settings" icon="save-outline" variant="outline" loading={savingJvm} disabled={disabled} onPress={() => void saveJvmSettings()} />
        </Card>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingBottom: space.xxl, gap: 12 },
  help: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  input: {
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.inputBg,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 14.5,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchLabel: { color: colors.text, fontSize: 14, fontWeight: '600' },
  switchHint: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  formRow: { flexDirection: 'row', gap: 10 },
  fieldLabel: { color: colors.text2, fontSize: 12.5, fontWeight: '600', marginBottom: 5 },
});
