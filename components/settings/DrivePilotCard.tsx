import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, View } from 'react-native';
import { requireNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { transferLimit } from '@/packages/sync-core/transfer';
import { Button } from '@/components/ui/Button';
import { Surface } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { TextInput } from '@/components/ui/TextInput';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useThemeColors } from '@/hooks/use-theme';
import { DriveSession, PilotError } from '@/packages/sync-core/drive-provider';
import { disconnectPilot, inspectDrive, pausePilot, pilotStatus, phoneFile, previewFile, resolvePilot, syncNow } from '@/lib/sync/pilot';

type Setup = Awaited<ReturnType<typeof inspectDrive>>;
type Preview = Awaited<ReturnType<Setup['prepare']>>;
type Incoming = Awaited<ReturnType<typeof syncNow>>;
type State = Awaited<ReturnType<typeof pilotStatus>>;

async function connect() {
  try {
    const auth = requireNativeModule<{ authorize(): Promise<string> }>('MnemoProbe');
    return new DriveSession(await auth.authorize());
  } catch {
    throw new PilotError('No Drive connection. Choose your Google test account and allow hidden app data access.');
  }
}

function Detail({ children }: { children: React.ReactNode }) {
  return <Text className="font-sans text-sm leading-relaxed text-fg-secondary">{children}</Text>;
}

function Counts({ data }: { data: Incoming | Preview }) {
  return (
    <Surface tone="lowest" className="rounded-md p-4 gap-1">
      <Text className="font-sans-semi text-fg">Changes on this phone</Text>
      <Detail>{data.added} new · {data.matching} matching · {data.changed} updated</Detail>
      <Detail>{data.removed} removed · {data.reviews} to review</Detail>
      {data.removed > 0 && <Detail>Applying this will remove records deleted on another device. Back up first.</Detail>}
      {data.reviews > 0 && <Detail>Competing versions stay in the encrypted history. Review them after applying.</Detail>}
    </Surface>
  );
}

export function DrivePilotCard() {
  const colors = useThemeColors();
  const { reloadAfterSync, pendingDelete } = useMnemoStore();
  const [state, setState] = useState<State>();
  const [setup, setSetup] = useState<Setup>();
  const [preview, setPreview] = useState<Preview>();
  const [incoming, setIncoming] = useState<Incoming>();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [usage, setUsage] = useState<DriveSession['usage']>();
  const [hide, setHide] = useState(false);
  useEffect(() => {
    pilotStatus().then(setState).catch(() => setMessage('Unable to read sync settings. Reopen Settings to retry.'));
    const sub = AppState.addEventListener('change', value => setHide(value !== 'active'));
    return () => sub.remove();
  }, []);

  function reset() {
    setInput('');
    setReviewing(false);
    setSetup(undefined);
    setPreview(undefined);
    setIncoming(undefined);
    setMessage('');
  }

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof PilotError ? error.message :
        'Sync stopped. Check free space, finish Undo and retry with a small text-only notebook. Keep a separate backup.');
    } finally {
      try { setState(await pilotStatus()); }
      catch { setMessage('Unable to check local status. Reopen Settings.'); }
      setBusy(false);
      lock.current = false;
    }
  }

  async function transfer() {
    setUsage(undefined);
    const session = await connect();
    const result = await syncNow(session).finally(() => setUsage(session.usage));
    if (result.apply) setIncoming(result);
    else setMessage('Drive exchange verified. Your phone is up to date.');
  }

  function disconnect() {
    Alert.alert('Disconnect this phone?',
      (state?.pending || state?.dirty || state?.locked || state?.review
        ? 'Unsynced changes or unresolved versions could be lost. Sync first if possible. ' : '') +
      'Your visible notes and Drive files will stay. This removes the phone key, local sync history and upload queue. Back up first and keep your recovery code.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => run(async () => {
        await disconnectPilot();
        setUsage(undefined);
        reset();
        setMessage('Disconnected. Your notes are on this phone.');
      }) }]);
  }
  const blocked = busy || !!pendingDelete;
  const cancel = <Button variant="quiet" disabled={busy} onPress={reset}>Cancel</Button>;
  return (
    <Surface tone="soft" className="rounded-lg p-5 gap-3">
      <Text className="font-sans-semi text-body text-fg">Encrypted Google Drive sync</Text>
      <Detail>Private beta · Use disposable notes only. Sync runs here when you request it.</Detail>
      {pendingDelete && <Detail>Finish Undo before syncing.</Detail>}
      {state === null && !setup && !preview && <>
        <Detail>Off. Your notes stay on this phone. Only hidden Drive app data is requested.</Detail>
        <Button disabled={blocked} onPress={() => run(async () => setSetup(await inspectDrive(await connect())))}>Set up sync</Button>
      </>}
      {setup && !preview && <>
        <Text className="font-sans-semi text-sm text-fg">{setup.account.label}</Text>
        {setup.code ? <>
          <Detail>Write down this private recovery code. Losing it and every connected device means losing access to your encrypted data. Keep it outside Drive.</Detail>
          {!hide && <Text style={{ color: colors.accent, fontFamily: 'monospace', fontSize: 17, lineHeight: 26 }}>
            {setup.code.match(/.{4}/g)?.join(' ')}
          </Text>}
          <Detail>Enter the last eight characters to confirm you saved it.</Detail>
        </> : <Detail>Vault found. Enter your private 32-character recovery code to preview this notebook.</Detail>}
        <TextInput accessibilityLabel={setup.code ? 'Last eight characters' : 'Recovery code'}
          autoCapitalize="none" autoCorrect={false} secureTextEntry autoComplete="off" importantForAutofill="no"
          value={input} maxLength={48} editable={!busy} onChangeText={setInput}
          className="font-sans text-body rounded-md px-4 h-12"
          style={{ color: colors.fg, backgroundColor: colors.surfaceLowest, borderColor: colors.border, borderWidth: 1 }} />
        <Button disabled={blocked || !input.trim()} onPress={() => run(async () => {
          setPreview(await setup.prepare(input));
          setInput('');
        })}>Preview sync</Button>
        {cancel}
      </>}
      {preview && <>
        <Detail>{setup?.account.label}</Detail>
        <Detail>{preview.threads} threads · {preview.entries} notes on this phone. {preview.outgoing} records to send, about {Math.ceil(preview.bytes / 1024)} KB before encryption.</Detail>
        <Detail>Includes text, tags, links, checklists and steps. Photos, audio, drafts, reminders and keys stay here. Export an independent backup below first.</Detail>
        <Counts data={preview} />
        <Button disabled={blocked} onPress={() => run(async () => {
          await preview.confirm();
          reset();
          reloadAfterSync();
          await transfer();
        })}>Turn on sync</Button>
        {cancel}
      </>}
      {incoming && <>
        <Counts data={incoming} />
        <Button disabled={blocked} onPress={() => run(async () => {
          await incoming.apply!();
          reset();
          reloadAfterSync();
          setMessage('Updates saved on this phone. Sync any waiting changes to share them.');
        })}>Apply to this phone</Button>
        <Button variant="quiet" disabled={busy} onPress={reset}>Review later</Button>
      </>}
      {state && !incoming && <View className="gap-3">
        <Detail>Drive account ending in {state.account} · {state.paused ? 'Paused' : 'Connected'}</Detail>
        <Detail>{state.locked ? 'Phone key or journal unavailable. Keep a backup.' :
          state.dirty ? 'Saved on this phone. Changes need another check.' : state.pending + ' batches waiting · ' + state.review + ' to review'}</Detail>
        <Detail>{state.last ? 'Last synced ' + new Date(state.last).toLocaleString() : 'First exchange pending'}</Detail>
        {usage && <Detail>Last sync attempt · {usage.requests} Drive requests · {usage.uploads} upload attempts</Detail>}
        {!state.paused && <Button disabled={blocked || state.locked} onPress={() => run(transfer)}>Sync now</Button>}
        {!state.paused && !state.locked && <>
          {state.review > 0 && <>
            <Button variant="tonal" disabled={blocked || state.dirty} onPress={() => setReviewing(!reviewing)}>
              {reviewing ? 'Hide changes' : 'Review changes'}
            </Button>
            {reviewing && !hide && state.choices.map(review => (
              <Surface key={review.choices[0].id} tone="lowest" className="rounded-md p-4 gap-3">
                <Text className="font-sans-semi text-fg">{review.title}</Text>
                <Detail>{review.reason}</Detail>
                {review.choices.map(choice => <View key={choice.id} className="gap-2">
                  <Detail>{choice.detail}</Detail>
                  <Button disabled={blocked || state.dirty} variant="tonal" onPress={() =>
                    Alert.alert(choice.label + '?', 'This choice will be sent on the next sync.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Apply', onPress: () => run(async () => {
                        await resolvePilot(choice.id);
                        reloadAfterSync();
                        setMessage('Saved on this phone. Sync to share the change.');
                      }) },
                    ])}>{choice.label}</Button>
                </View>)}
              </Surface>
            ))}
          </>}
          <Button variant="tonal" disabled={blocked} onPress={() => setFiles(!files)}>
            {files ? 'Hide file exchange' : 'Exchange with a browser'}
          </Button>
          {files && <>
            <Detail>Sync first, then share the phone file with your browser. It contains encrypted history and account IDs. Keep your recovery code separate.</Detail>
            <Button variant="quiet" disabled={blocked || !!state.pending || state.dirty || !state.last}
              onPress={() => run(async () => {
                const raw = await phoneFile();
                const file = new File(Paths.cache, 'mnemo-phone.json');
                file.create({ overwrite: true });
                file.write(raw);
                await Sharing.shareAsync(file.uri, { mimeType: 'application/json' });
              })}>Export phone file</Button>
            <Detail>Import the return file here, sync to Drive, then send a fresh phone file back to confirm delivery.</Detail>
            <Button variant="quiet" disabled={blocked} onPress={() => run(async () => {
              const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
              if (result.canceled) return;
              const file = new File(result.assets[0].uri);
              try {
                if (!file.size || file.size > transferLimit) throw new PilotError('Choose a small Mnemo browser file.');
                const next = await previewFile(await file.text());
                if (next.apply) setIncoming(next);
                else setMessage('This file is already on your phone.');
              } finally {
                if (file.uri.startsWith(Paths.cache.uri + '/') && file.exists) file.delete();
              }
            })}>Import browser file</Button>
          </>}
        </>}
        <Button disabled={busy} variant="tonal" onPress={() => run(() => pausePilot(!state.paused))}>
          {state.paused ? 'Resume sync' : 'Pause sync'}
        </Button>
        <Button disabled={busy} variant="quiet" onPress={disconnect}>Disconnect</Button>
      </View>}
      {busy && <ActivityIndicator color={colors.accent} />}
      {!!message && <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-fg">{message}</Text>}
    </Surface>
  );
}
