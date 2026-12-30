import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../auth';
import { ApiError, checkHealth, errorMessage, normalizeBaseUrl } from '../api';
import { loadLastLogin } from '../storage';
import { Button, Field, Notice, styles as ui } from '../components/ui';
import { colors, radius, space } from '../theme';

export function LoginScreen() {
  const { signIn, expiryNotice, clearExpiryNotice } = useAuth();
  const insets = useSafeAreaInsets();
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  const userRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    let cancelled = false;
    void loadLastLogin().then((last) => {
      if (cancelled) return;
      if (last.baseUrl) setBaseUrl((v) => v || last.baseUrl);
      if (last.username) setUsername((v) => v || last.username);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const testConnection = async () => {
    setError(null);
    setTestResult(null);
    if (!baseUrl.trim()) {
      setError('Enter the address of your RealmPanel server first.');
      return;
    }
    setTesting(true);
    try {
      const clean = normalizeBaseUrl(baseUrl);
      setBaseUrl(clean);
      const health = await checkHealth(clean);
      setTestResult({
        ok: true,
        text: health.needsSetup
          ? 'Server found (version ' + health.version + '), but it has not been set up yet. Open it in a web browser first.'
          : 'Connected to RealmPanel ' + health.version + '.',
      });
    } catch (err) {
      setTestResult({ ok: false, text: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    setError(null);
    clearExpiryNotice();
    setBusy(true);
    try {
      await signIn(baseUrl, username, password, needsCode ? code : undefined);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'TOTP_REQUIRED' || err.code === 'INVALID_TOTP')) {
        // Two-factor authentication is switched on for this account: ask for the authenticator / recovery code.
        setNeedsCode(true);
        if (err.code === 'INVALID_TOTP') setCode('');
        setError(errorMessage(err));
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar style="light" />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 34, paddingBottom: insets.bottom + 28 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brand}>
          <View style={styles.logo}>
            <Ionicons name="cube" size={34} color={colors.accent} />
          </View>
          <Text style={styles.title}>RealmPanel</Text>
          <Text style={styles.subtitle}>Manage your Minecraft servers from your phone.</Text>
        </View>

        {expiryNotice ? (
          <View style={{ marginBottom: 14 }}>
            <Notice kind="warning" text={expiryNotice} />
          </View>
        ) : null}

        <View style={styles.card}>
          <Field label="Panel address" hint="For example http://192.168.1.50:3001 or https://panel.example.com">
            <TextInput
              style={ui.input}
              value={baseUrl}
              onChangeText={(v) => {
                setBaseUrl(v);
                setTestResult(null);
              }}
              placeholder="http://your-server-ip:3001"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              inputMode="url"
              textContentType="URL"
              returnKeyType="next"
              onSubmitEditing={() => userRef.current?.focus()}
              editable={!busy}
              accessibilityLabel="Panel address"
            />
          </Field>

          <Pressable
            onPress={testing || busy ? undefined : testConnection}
            style={styles.testLink}
            accessibilityRole="button"
            accessibilityLabel="Test connection"
            hitSlop={8}
          >
            <Ionicons name="pulse-outline" size={15} color={colors.accent} />
            <Text style={styles.testLinkText}>{testing ? 'Checking the address…' : 'Test connection'}</Text>
          </Pressable>

          {testResult ? (
            <Notice kind={testResult.ok ? 'success' : 'error'} text={testResult.text} />
          ) : null}

          <Field label="Username">
            <TextInput
              ref={userRef}
              style={ui.input}
              value={username}
              onChangeText={setUsername}
              placeholder="Your username"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              textContentType="username"
              returnKeyType="next"
              onSubmitEditing={() => passwordRef.current?.focus()}
              editable={!busy}
              accessibilityLabel="Username"
            />
          </Field>

          <Field label="Password">
            <View>
              <TextInput
                ref={passwordRef}
                style={[ui.input, { paddingRight: 48 }]}
                value={password}
                onChangeText={setPassword}
                placeholder="Your password"
                placeholderTextColor={colors.muted}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => {
                  if (!busy) void submit();
                }}
                editable={!busy}
                accessibilityLabel="Password"
              />
              <Pressable
                onPress={() => setShowPassword((v) => !v)}
                style={styles.eye}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
              >
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.muted} />
              </Pressable>
            </View>
          </Field>

          {needsCode ? (
            <Field label="Authenticator code" hint="Enter the 6-digit code from your authenticator app, or one of your saved recovery codes.">
              <TextInput
                style={ui.input}
                value={code}
                onChangeText={setCode}
                placeholder="123456"
                placeholderTextColor={colors.muted}
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                returnKeyType="go"
                onSubmitEditing={() => {
                  if (!busy) void submit();
                }}
                editable={!busy}
                autoFocus
                accessibilityLabel="Authenticator code"
              />
            </Field>
          ) : null}

          {error ? <Notice kind="error" text={error} /> : null}

          <Button title="Sign in" icon="log-in-outline" onPress={submit} loading={busy} fullWidth />
        </View>

        <View style={styles.foot}>
          <Ionicons name="shield-checkmark-outline" size={15} color={colors.muted} />
          <Text style={styles.footText}>
            Your sign-in token is stored encrypted on this device. Server addresses are never shared.
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: space.xl, flexGrow: 1 },
  brand: { alignItems: 'center', marginBottom: space.xxl },
  logo: {
    width: 72,
    height: 72,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    marginBottom: 14,
  },
  title: { color: colors.text, fontSize: 30, fontWeight: '800', letterSpacing: -0.4 },
  subtitle: { color: colors.muted, fontSize: 14.5, marginTop: 6, textAlign: 'center' },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.xl,
    gap: 14,
  },
  testLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: -4 },
  testLinkText: { color: colors.accent, fontSize: 13.5, fontWeight: '600' },
  eye: { position: 'absolute', right: 6, top: 0, bottom: 0, justifyContent: 'center', paddingHorizontal: 10 },
  foot: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 18, paddingHorizontal: 6 },
  footText: { flex: 1, color: colors.muted, fontSize: 12.5, lineHeight: 18 },
});
