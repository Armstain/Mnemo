import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import { requireNativeModule } from 'expo';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Drive } from '../packages/sync-core/drive';
import { samples, verify } from '../packages/sync-core/probe';
import { createRun, receive, restoreRun, send, type Run } from './phone';

const storageKey = 'mnemo.probe.v1';
const auth = requireNativeModule<{ authorize(): Promise<string> }>('MnemoProbe');
const save = (r: Run) => SecureStore.setItemAsync(storageKey, JSON.stringify(r));

export default function ProbeScreen() {
  const dark = useColorScheme() === 'dark';
  const bg = dark ? '#121411' : '#faf8f3';
  const color = dark ? '#f6f3eb' : '#202720';
  const accent = dark ? '#8fe4bc' : '#086445';
  const [run, setRun] = useState<Run>();
  const [response, setResponse] = useState('');
  const [status, setStatus] = useState('Checking this device…');
  const [busy, setBusy] = useState(true);
  const [manual, setManual] = useState(true);

  useEffect(() => {
    SecureStore.getItemAsync(storageKey).then(raw => {
      if (raw) setRun(restoreRun(raw));
      setStatus(raw ? 'Test restored from this phone.' : 'Create a disposable test to begin.');
    }).catch(() => setStatus('Test unavailable. Start a new test.')).finally(() => setBusy(false));
  }, []);

  const perform = async (action: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setStatus('Working…');
    try {
      setStatus(await action());
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to finish the test.');
    } finally {
      setBusy(false);
    }
  };

  const button = (label: string, action: () => Promise<string>, primary = false) => (
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => perform(action)}
      style={({ pressed }) => [styles.button, { backgroundColor: primary ? accent : 'transparent', borderColor: accent, opacity: pressed || busy ? 0.6 : 1 }]}>
      <Text style={{ color: primary ? bg : accent, fontSize: 16, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: bg }}>
        <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
          <Text style={[styles.label, { color: accent }]}>MNEMO   /   PHASE 0</Text>
          <Text style={{ color, fontSize: 34, fontWeight: '600' }}>Sync Lab</Text>
          <Text style={[styles.body, { color }]}>This is a separate test app. Only two encrypted samples are exchanged. Your notebook stays untouched.</Text>
          <View style={[styles.box, { backgroundColor: dark ? '#19372c' : '#e4efe6' }]}>
            {busy && <ActivityIndicator color={accent} />}
            <Text accessibilityLiveRegion="polite" style={[styles.body, { color }]}>{status}</Text>
          </View>
          {!run ? button('Create local test', async () => {
            const next = createRun(n => Crypto.getRandomValues(new Uint8Array(n)));
            await save(next);
            setRun(next);
            return 'Test saved locally. Manual exchange is ready.';
          }, true) : (
            <>
              <Text style={[styles.label, { color: accent }]}>PRIVATE TEST CODE</Text>
              <Text selectable style={{ color, fontFamily: 'monospace', fontSize: 18 }}>{run.code.match(/.{4}/g)?.join(' ')}</Text>
              <Text style={[styles.body, { color }]}>Enter this code only in your Mnemo test extension. Sample: {samples.phone}</Text>
              {button(manual ? 'Switch to Google Drive' : 'Switch to manual exchange', async () => {
                setManual(!manual);
                return manual ? 'Drive test selected.' : 'Manual mode does not test Google Drive.';
              })}
              {manual ? (
                <>
                  <Text style={[styles.label, { color: accent }]}>ENCRYPTED PHONE MESSAGE</Text>
                  <Text selectable style={[styles.packet, { color }]}>{run.packet}</Text>
                  <TextInput multiline value={response} onChangeText={setResponse} accessibilityLabel="Encrypted Chrome reply"
                    placeholder="Paste encrypted Chrome reply" placeholderTextColor={accent} autoCorrect={false}
                    autoCapitalize="none" maxLength={512} style={[styles.box, styles.packet, { color, borderColor: accent, borderWidth: 1 }]} />
                  {button('Verify manual reply', async () => {
                    verify(run.code, response.trim(), run.packet);
                    return 'Manual reply verified · ' + samples.chrome + '. Drive was not tested.';
                  }, true)}
                </>
              ) : (
                <>
                  <Text style={[styles.body, { color }]}>Requires both test clients in one Google Cloud project. Use the same test account. Only the app data folder is requested.</Text>
                  {!run.sent ? button('Send test to Drive', async () => {
                    const next = await send(new Drive(await auth.authorize()), run);
                    await save(next);
                    setRun(next);
                    return 'Phone upload verified. Run the Chrome test, then check the reply here.';
                  }, true) : button('Check Drive for reply', async () => {
                    const feed = await receive(new Drive(await auth.authorize()), run);
                    return 'Drive round trip verified · ' + samples.chrome + '. ' + feed;
                  }, true)}
                </>
              )}
              {button('Forget this local test', async () => {
                await SecureStore.deleteItemAsync(storageKey);
                setRun(undefined);
                setResponse('');
                setManual(true);
                return 'Local test cleared. Encrypted Drive test files, if any, remain.';
              })}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: { padding: 24, gap: 16, paddingBottom: 48 },
  label: { fontSize: 13, fontWeight: '700', letterSpacing: 1.4 },
  button: { borderRadius: 28, minHeight: 50, padding: 12, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  body: { fontSize: 16, lineHeight: 23 },
  box: { borderRadius: 16, padding: 16, gap: 10 },
  packet: { fontFamily: 'monospace', fontSize: 14 },
});
