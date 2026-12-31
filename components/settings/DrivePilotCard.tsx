import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, View } from 'react-native';
import { requireNativeModule } from 'expo';
import { useFocusEffect, useIsFocused } from 'expo-router';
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
import { onSyncEvent } from '@/lib/sync/events';
import { scanBrowser, prepareRotation, setAutomatic, checkHistory, disconnectPilot, inspectDrive, pausePilot, pilotStatus, phoneFile, previewFile, resolvePilot, syncNow, viewRecoveryCode } from '@/lib/sync/pilot';

type Setup = Awaited<ReturnType<typeof inspectDrive>>;
type Preview = Awaited<ReturnType<Setup['prepare']>>;
type Incoming = Awaited<ReturnType<typeof syncNow>>;
type State = Awaited<ReturnType<typeof pilotStatus>>;

async function connect() {
  try {
    const auth = requireNativeModule<{ authorize(): Promise<string> }>('MnemoProbe');
    return new DriveSession(await auth.authorize());
  } catch {
    throw new PilotError('No Drive connection. Choose your Google account and allow hidden app data access.');
  }
}

function Detail({ children }: { children: React.ReactNode }) {
  return <Text className="font-sans text-sm leading-relaxed text-fg-secondary">{children}</Text>;
}

function PrivateCode({ code }: { code: string }) {
  const colors = useThemeColors();
  const [protectedScreen, setProtectedScreen] = useState<boolean>();
  useEffect(() => {
    let mounted = true;
    const screen = requireNativeModule<{ protectRecoveryScreen(on: boolean): Promise<boolean> }>('MnemoProbe');
    screen.protectRecoveryScreen(true).catch(() => false).then(ok => {
      if (mounted) setProtectedScreen(ok);
    });
    return () => {
      mounted = false;
      void screen.protectRecoveryScreen(false).catch(() => {});
    };
  }, []);
  if (protectedScreen === undefined) return <ActivityIndicator color={colors.accent} />;
  if (!protectedScreen) return <Detail>Could not protect the screen. Reopen Settings to try again.</Detail>;
  return (
    <Surface tone="lowest" className="rounded-md p-4 gap-1">
      <Text className="font-sans-semi text-fg">Recovery code</Text>
      <Text style={{ color: colors.accent, fontFamily: 'monospace', fontSize: 17, lineHeight: 26 }}>
        {code.match(/.{4}/g)?.join(' ')}
      </Text>
    </Surface>
  );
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
  const [rotation, setRotation] = useState<Awaited<ReturnType<typeof prepareRotation>>>();
  const [devices, setDevices] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [usage, setUsage] = useState<DriveSession['usage']>();
  const [hide, setHide] = useState(false);
  const [revealed, setRevealed] = useState('');
  const [link, setLink] = useState<Awaited<ReturnType<typeof scanBrowser>>>();
  const [linkNote, setLinkNote] = useState('');
  const focused = useIsFocused();
  useFocusEffect(React.useCallback(() => () => setRevealed(''), []));
  useEffect(() => {
    if (!revealed) return;
    const timeout = setTimeout(() => setRevealed(''), 30000);
    return () => clearTimeout(timeout);
  }, [revealed]);
  useEffect(() => {
    pilotStatus().then(setState).catch(() => setMessage('Unable to read sync settings. Reopen Settings to retry.'));
    const sub = AppState.addEventListener('change', value => {
      setHide(value !== 'active');
      if (value !== 'active') setRevealed('');
    });
    const blur = AppState.addEventListener('blur', () => setRevealed(''));
    const stop = onSyncEvent(event => {
      if (!lock.current && event !== 'ready') void pilotStatus().then(value => {
        if (!lock.current) setState(value);
      }).catch(() => {});
    });
    return () => { stop(); sub.remove(); blur.remove(); };
  }, []);

  function reset() {
    setRotation(undefined);
    setRevealed('');
    setInput('');
    setReviewing(false);
    setSetup(undefined);
    setPreview(undefined);
    setIncoming(undefined);
    setMessage('');
    setLink(undefined);
    setLinkNote('');
  }

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setRevealed('');
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof PilotError ? error.message :
        'Sync stopped. Check free space, finish Undo and retry with a smaller notebook. Keep a separate backup.');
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
    else setMessage('Drive exchange verified. Your phone is up to date.' + (result.held
      ? ` ${result.held} ${result.held === 1 ? 'note is' : 'notes are'} still being written out and will sync when finished.` : ''));
  }

  async function linkBrowser() {
    // Not an alert: Android drops one that is asked for before the scanner has
    // finished closing. What happened is said here too, where people look.
    await pairingStep(async () => setLink(await scanBrowser(connect)));
  }

  async function pairingStep(action: () => Promise<void>) {
    setLinkNote('');
    try { await action(); }
    catch (error) {
      setLink(undefined);
      setLinkNote(error instanceof PilotError ? error.message : 'Pairing stopped. Show a new QR in Mnemo and scan again.');
    }
  }

  function reveal() {
    void run(async () => {
      const code = await viewRecoveryCode();
      setRevealed(code);
    });
  }

  function disconnect() {
    setRevealed('');
    Alert.alert('Disconnect and remove your saved code?',
      'Without your 32-character recovery code or another connected phone that can show it, you may permanently lose access to the encrypted notes in Drive.\n\n' +
      (state?.pending || state?.dirty || state?.locked || state?.review
        ? 'Unsynced changes or unresolved versions could be lost. Sync first if possible.\n\n' : '') +
      'Disconnecting removes the saved code, phone key, sync history and upload queue. Your visible notes and Drive files stay. Pause sync to keep access.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'View code', onPress: reveal },
        { text: 'Disconnect anyway', style: 'destructive', onPress: () => run(async () => {
          await disconnectPilot();
          setUsage(undefined);
          reset();
          setMessage('Disconnected. Your notes are on this phone.');
        }) }]);
  }

  function forgotCode() {
    const start = setup?.startFresh;
    if (!start) return;
    Alert.alert('Start a separate vault?',
      'Your existing Drive vault stays encrypted. You can reopen it later with its original code. Notes only in that vault will stay there.\n\n' +
      'The new vault will start with the notes on this phone. You will save a new code and review the counts before anything is uploaded.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Get new code', onPress: () => run(async () => {
        setInput('');
        setSetup({ ...start(), startFresh: undefined });
      }) }]);
  }
  const blocked = busy || !!pendingDelete;
  const cancel = <Button variant="quiet" disabled={busy} onPress={reset}>Cancel</Button>;
  return (
    <Surface tone="soft" className="rounded-lg p-5 gap-3">
      <Text className="font-sans-semi text-body text-fg">Encrypted Google Drive sync</Text>
      <Detail>Private beta · Use disposable notes only. When connected, text and categories sync automatically. Audio and reminders stay on this phone.</Detail>
      {pendingDelete && <Detail>Finish Undo before syncing.</Detail>}
      {state === null && !setup && !preview && <>
        <Detail>Off. Your notes stay on this phone. Only hidden Drive app data is requested.</Detail>
        <Button disabled={blocked} onPress={() => run(async () => setSetup(await inspectDrive(await connect())))}>Set up sync</Button>
      </>}
      {setup && !preview && <>
        <Text className="font-sans-semi text-sm text-fg">{setup.account.label}</Text>
        {setup.code ? <>
          <Detail>Write down this private recovery code. Losing it and every connected device means losing access to your encrypted data. Keep it outside Drive.</Detail>
          {setup.separate && <Detail>This new code opens a separate vault. Keep any older codes too.</Detail>}
          {!hide && focused && <PrivateCode code={setup.code} />}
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
        {setup.startFresh && <Button variant="tonal" disabled={busy} onPress={forgotCode}>Forgot recovery code?</Button>}
        {cancel}
      </>}
      {preview && <>
        <Detail>{setup?.account.label}</Detail>
        {setup?.separate && <Detail>New vault from this phone only. Your existing Drive vault will stay unchanged.</Detail>}
        <Detail>Confirming turns on automatic sync for this notebook. Drive receives encrypted text, categories and links. You can pause sync in Settings.</Detail>
        <Detail>{preview.threads} threads · {preview.entries} notes on this phone. {preview.outgoing} records to send, about {Math.ceil(preview.bytes / 1024)} KB before encryption.</Detail>
        <Detail>Includes text, tags, web links, checklists and steps. Photos, private links, audio, drafts, reminders and keys stay here. Export an independent backup below first.</Detail>
        {!!preview.attachments && <Detail>{preview.attachments} phone-only {preview.attachments === 1 ? 'attachment' : 'attachments'} will appear as placeholders elsewhere.</Detail>}
        <Counts data={preview} />
        <Button disabled={blocked} onPress={() => run(async () => {
          await preview.confirm();
          reset();
          reloadAfterSync();
          await transfer();
        })}>{setup?.separate ? 'Create vault & sync' : 'Turn on sync'}</Button>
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
      {rotation && <>
        <Detail>Keep your previous recovery code. Save this new one separately. Only devices you pair with it will see future changes.</Detail>
        {!hide && focused && <PrivateCode code={rotation.code} />}
        <TextInput accessibilityLabel="Last eight characters of new code" placeholder="Last eight characters"
          autoCapitalize="none" autoCorrect={false} secureTextEntry autoComplete="off" importantForAutofill="no"
          value={input} maxLength={12} editable={!busy} onChangeText={setInput}
          className="font-sans text-body rounded-md px-4 h-12" style={{ color: colors.fg, backgroundColor: colors.surfaceLowest }} />
        <Button disabled={blocked || !input.trim()} onPress={() => run(async () => {
          await rotation.confirm(input);
          reset();
          setDevices(false);
          setMessage('Verified the new vault. Pair each trusted browser in a fresh profile with the new code.');
        })}>Move and resume sync</Button>
        {cancel}
      </>}
      {state && !rotation && !incoming && <View className="gap-3">
        <Detail>Drive account ending in {state.account} · {state.paused ? 'Paused' : 'Connected'}</Detail>
        <Detail>{state.locked ? 'Phone key or journal unavailable. Keep a backup.' :
          state.dirty ? 'Saved on this phone. Changes need another check.' : state.pending + ' batches waiting · ' + state.review + ' to review'}</Detail>
        <Detail>{state.last ? 'Last synced ' + new Date(state.last).toLocaleString() : 'First exchange pending'}</Detail>
        <Detail>{state.paused ? 'Automatic checks paused.' :
          !state.automatic ? 'Manual sync only.' :
          state.attention === 'account' ? 'Tap Sync now to reconnect Google. Automatic checks will resume afterward.' :
          state.attention === 'review' ? 'Tap Sync now to review deletions or conflicting changes.' :
          state.attention === 'retry' ? 'Saved here. Mnemo will retry when it can reach Drive.' :
          'Auto-sync is on. Android schedules background checks. Deletions and conflicts need review.'}</Detail>
        <Button variant="tonal" disabled={busy || state.locked} onPress={() => run(() => setAutomatic(!state.automatic))}>
          {state.automatic ? 'Turn off auto-sync' : 'Turn on auto-sync'}
        </Button>
        {state.historyPercent >= 75 && <Detail>{state.pending ? 'Many changes are waiting on this phone. Sync now to make room for more.' : 'Your synced notes use ' + state.historyPercent + '% of what sync can hold. Shorten or remove very long notes to make room.'}</Detail>}
        {usage && <Detail>Last sync attempt · {usage.requests} Drive requests · {usage.uploads} upload attempts</Detail>}
        {!state.paused && !state.locked && <>
          {link ? <Surface tone="lowest" className="rounded-md p-4 gap-3">
            <Text className="font-sans-semi text-fg">Does your Mnemo tab show this number?</Text>
            <Text accessibilityLiveRegion="polite" className="font-sans-semi text-fg" style={{ fontSize: 30, lineHeight: 38, letterSpacing: 4 }}>{link.number}</Text>
            <Detail>Approve only if it matches on your own computer. That browser can then read and edit your synced notes.</Detail>
            <Button disabled={blocked} onPress={() => run(() => pairingStep(async () => {
              await link.approve();
              setLink(undefined);
              setLinkNote('Approved. Your notes open in the Mnemo tab in a few seconds.');
            }))}>Approve</Button>
            <Button variant="quiet" disabled={busy} onPress={() => setLink(undefined)}>Cancel</Button>
            {busy && <ActivityIndicator color={colors.accent} />}
          </Surface> : <Button variant="tonal" disabled={blocked} onPress={() => run(linkBrowser)}>Pair browser</Button>}
          {!!linkNote && <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-fg">{linkNote}</Text>}
        </>}
        {!state.paused && <Button disabled={blocked || state.locked} onPress={() => run(transfer)}>Sync now</Button>}
        {!state.locked && !!state.last && !state.pending && !state.dirty && !state.review &&
          <Button variant="quiet" disabled={blocked} onPress={() => run(async () => {
            const result = await checkHistory();
            const size = (n: number, bytes: number) =>
              n + (n === 1 ? ' batch' : ' batches') + ' · ' + Math.ceil(bytes / 1024) + ' KB';
            Alert.alert('Sync history verified',
              'Reopened ' + result.records + (result.records === 1 ? ' record' : ' records') +
              ' from a temporary encrypted copy on this phone.\n\n' +
              'Current history · ' + size(result.batches, result.bytes) + '\n' +
              'Compact copy · ' + size(result.nextBatches, result.nextBytes) + '\n\n' +
              'This offline check kept all history and made no changes to your devices or Drive.');
          })}>Check sync history</Button>}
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
        {revealed && focused && !hide ? <>
          <PrivateCode code={revealed} />
          <Detail>Keep it private and outside Drive. This code hides after 30 seconds.</Detail>
          <Button disabled={busy} variant="quiet" onPress={() => setRevealed('')}>Hide code</Button>
        </> : <Button disabled={busy} variant="tonal" onPress={reveal}>View recovery code</Button>}
        {!state.locked && <Button variant="quiet" disabled={busy} onPress={() => setDevices(!devices)}>
          {devices ? 'Hide device activity' : 'Device activity and new vault'}
        </Button>}
        {devices && <>
          <Detail>Last edits by writer. Read-only devices and Google permissions aren’t listed.</Detail>
          {state.writers?.map(({ suffix, current, time }, i) => <Detail key={i}>
            {current ? 'This phone' : 'Writer · ' + suffix} · {new Date(time).toLocaleString()}
          </Detail>)}
          <Detail>To exclude old devices from future changes, remove their Google access first. Sync all trusted devices, save your old code, then pause this phone. A new vault copies current notes with a fresh key. Old copies and late edits stay separate.</Detail>
          {state.dirty && state.historyPercent >= 75 && <Detail>Unsynced changes on this phone will go into the new vault only. Review this notebook before continuing.</Detail>}
          <Button variant="tonal" disabled={blocked || !state.paused || !state.last || state.locked || (state.dirty && state.historyPercent < 75) || !!state.pending || !!state.review}
            onPress={() => Alert.alert('Move to a new vault?', 'Your old vault stays in Drive. Pair trusted browsers in fresh profiles. Keep both recovery codes.', [
              { text: 'Cancel', style: 'cancel' }, { text: 'Continue', onPress: () => run(async () => {
                setInput('');
                setRotation(await prepareRotation(await connect()));
              }) },
            ])}>Create new key and compact history</Button>
        </>}
        <Button disabled={busy} variant="quiet" onPress={disconnect}>Disconnect</Button>
      </View>}
      {busy && !link && <ActivityIndicator color={colors.accent} />}
      {!!message && <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-fg">{message}</Text>}
    </Surface>
  );
}
