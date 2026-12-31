import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PilotError } from '@/packages/sync-core/drive-provider';

const code = 'a123'.repeat(8);
const shown = Array(8).fill('a123').join(' ');
const alert = vi.fn();
const protect = vi.fn(async (_active: boolean) => true);
const read = vi.fn(async () => code);
const disconnect = vi.fn();
const confirm = vi.fn();
const startFresh = vi.fn(() => ({
  code, separate: true, account: { label: 'Test' },
  prepare: async () => ({ threads: 1, entries: 1, outgoing: 2, bytes: 200, added: 0, changed: 0, removed: 0, reviews: 0, confirm }),
}));
const status = vi.fn();
const approve = vi.fn(async () => {});
const scan = vi.fn(async (): Promise<{ number: string; approve: typeof approve } | undefined> => ({ number: '042917', approve }));
const checkHistory = vi.fn(async () => ({ records: 2, batches: 13, bytes: 4600, nextBatches: 1, nextBytes: 900 }));
const events = new Map<string, (value?: string) => void>();

vi.mock('react-native', () => ({
  View: 'View', ActivityIndicator: 'Spinner', Alert: { alert },
  AppState: { addEventListener: (key: string, handler: () => void) => {
    events.set(key, handler);
    return { remove: () => events.delete(key) };
  } },
}));
vi.mock('expo', () => ({
  requireNativeModule: () => ({ protectRecoveryScreen: protect, authorize: async () => 'fixture' }),
}));
vi.mock('expo-file-system', () => ({}));
vi.mock('expo-document-picker', () => ({}));
vi.mock('expo-sharing', () => ({}));
vi.mock('expo-router', () => ({ useIsFocused: () => true, useFocusEffect: vi.fn() }));
vi.mock('@/hooks/use-mnemo-store', () => ({ useMnemoStore: () => ({ reloadAfterSync: vi.fn() }) }));
vi.mock('@/hooks/use-theme', () => ({ useThemeColors: () => ({}) }));
vi.mock('@/components/ui/Card', () => ({ Surface: 'View' }));
vi.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
vi.mock('@/components/ui/TextInput', () => ({ TextInput: 'Input' }));
vi.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
vi.mock('@/lib/sync/pilot', () => ({
  checkHistory, scanBrowser: scan,
  pilotStatus: status, viewRecoveryCode: read, disconnectPilot: disconnect,
  inspectDrive: async () => ({ account: { label: 'Test' }, startFresh }),
  syncNow: async () => ({}),
}));
const { DrivePilotCard } = await import('@/components/settings/DrivePilotCard');
let tree: ReactTestRenderer;
const content = () => JSON.stringify(tree.toJSON());

async function mount() {
  await act(async () => { tree = create(createElement(DrivePilotCard)); });
}
async function tap(label: string) {
  const button = tree.root.find(node => node.props.children === label && !!node.props.onPress);
  expect(button.props.disabled).toBeFalsy();
  await act(async () => { await button.props.onPress(); });
}
async function choose(label: string) {
  const actions: {text: string; onPress?: () => void}[] = alert.mock.lastCall![2];
  const action = actions.find(item => item.text === label)!;
  await act(async () => { await action.onPress?.(); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  status.mockResolvedValue({ account: '1234', pending: 1, review: 0 });
});
afterEach(async () => {
  await act(async () => tree.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('only offers the local history check after sync and reports counts without revealing a code', async () => {
  status.mockResolvedValueOnce({ account: '1234', pending: 0, review: 0, last: 140 });
  await mount();
  await tap('Check sync history');
  expect(alert.mock.lastCall![1]).toContain('13 batches · 5 KB');
  expect(alert.mock.lastCall![1]).toContain('1 batch · 1 KB');
  expect(checkHistory).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(content()).not.toContain('Check sync history');
});

it('hides the code on blur, background, manual dismissal and expiry', async () => {
  vi.useFakeTimers();
  await mount();
  expect(read).not.toHaveBeenCalled();
  for (const event of ['blur', 'change', 'manual', 'timeout']) {
    await tap('View recovery code');
    expect(protect).toHaveBeenLastCalledWith(true);
    expect(content()).toContain(shown);
    if (event === 'manual') await tap('Hide code');
    else if (event === 'timeout') await act(async () => { vi.advanceTimersByTime(30000); });
    else await act(async () => { events.get(event)!('background'); events.get('change')!('active'); });
    expect(content()).not.toContain(shown);
    expect(protect).toHaveBeenLastCalledWith(false);
  }
  expect(read).toHaveBeenCalledTimes(4);
});

it('keeps the recovery code hidden when Android cannot protect the window', async () => {
  protect.mockResolvedValueOnce(false);
  await mount();
  await tap('View recovery code');
  expect(content()).not.toContain(shown);
  expect(content()).toContain('Could not protect the screen');
});

it('keeps a cancelled reveal private and asks again before showing the code', async () => {
  read.mockRejectedValueOnce(new PilotError('Authentication did not finish. The code stays hidden.'));
  await mount();
  await tap('View recovery code');
  expect(content()).toContain('The code stays hidden');
  expect(content()).not.toContain(shown);
  expect(protect).not.toHaveBeenCalled();
  await tap('View recovery code');
  expect(read).toHaveBeenCalledTimes(2);
  expect(content()).toContain(shown);
  expect(content()).not.toContain('The code stays hidden');
});

it('never renders the code if the app leaves before window protection completes', async () => {
  let ready!: (ok: boolean) => void;
  protect.mockImplementationOnce(() => new Promise<boolean>(resolve => { ready = resolve; }));
  await mount();
  await tap('View recovery code');
  expect(protect).toHaveBeenCalledWith(true);
  expect(content()).not.toContain(shown);
  await act(async () => { events.get('change')!('background'); });
  expect(protect).toHaveBeenLastCalledWith(false);
  await act(async () => { ready(true); });
  await act(async () => { events.get('change')!('active'); });
  expect(content()).not.toContain(shown);
  expect(content()).toContain('View recovery code');
  expect(read).toHaveBeenCalledOnce();
});

it('warns of permanent loss, offers reveal and only disconnects on explicit confirmation', async () => {
  await mount();
  await tap('Disconnect');
  expect(alert.mock.lastCall![1]).toContain('permanently lose access');
  expect(alert.mock.lastCall![1]).toContain('Unsynced changes');
  await choose('Cancel');
  await tap('Disconnect');
  await choose('View code');
  expect(content()).toContain(shown);
  expect(disconnect).not.toHaveBeenCalled();
  await tap('Disconnect');
  expect(content()).not.toContain(shown);
  await choose('Disconnect anyway');
  expect(disconnect).toHaveBeenCalledOnce();
});

it('separates forgetting, generating, previewing and publishing a new vault', async () => {
  status.mockResolvedValue(null);
  await mount();
  await tap('Set up sync');
  await tap('Forgot recovery code?');
  expect(alert.mock.lastCall![1]).toContain('existing Drive vault stays encrypted');
  await choose('Cancel');
  expect(startFresh).not.toHaveBeenCalled();
  await tap('Forgot recovery code?');
  await choose('Get new code');
  expect(content()).toContain(shown);
  await act(async () => tree.root.findByProps({ accessibilityLabel: 'Last eight characters' }).props.onChangeText(code.slice(-8)));
  await tap('Preview sync');
  expect(content()).not.toContain(shown);
  expect(content()).toContain('existing Drive vault will stay unchanged');
  expect(confirm).not.toHaveBeenCalled();
  await tap('Create vault & sync');
  expect(confirm).toHaveBeenCalledOnce();
});

it('asks to approve a scanned browser on the screen itself, because an alert can be lost behind the scanner', async () => {
  await mount();
  // The scanner puts the app in the background and may return before it is active.
  scan.mockImplementationOnce(async () => { events.get('change')!('background'); return { number: '042917', approve }; });
  await tap('Pair browser');
  expect(alert).not.toHaveBeenCalled();
  expect(content()).toContain('042917');
  expect(approve).not.toHaveBeenCalled();
  await act(async () => { events.get('change')!('active'); });
  expect(content()).toContain('042917');
  await tap('Approve');
  expect(approve).toHaveBeenCalledOnce();
  expect(content()).toContain('Approved.');
  expect(content()).not.toContain('042917');
});

it('says next to the button why a scan or approval failed, and can scan again', async () => {
  await mount();
  scan.mockRejectedValueOnce(new PilotError('Choose the same Google account in the browser as on this phone.'));
  await tap('Pair browser');
  expect(content()).toContain('Choose the same Google account');
  expect(content().indexOf('Choose the same Google account')).toBeLessThan(content().indexOf('Sync now'));
  scan.mockResolvedValueOnce(undefined);
  await tap('Pair browser');
  expect(content()).not.toContain('Choose the same Google account');
  await tap('Pair browser');
  await tap('Cancel');
  expect(approve).not.toHaveBeenCalled();
  expect(content()).not.toContain('042917');
  approve.mockRejectedValueOnce(new PilotError('QR expired.'));
  await tap('Pair browser');
  await tap('Approve');
  expect(content()).toContain('QR expired.');
  expect(content()).not.toContain('042917');
  await tap('Pair browser');
  expect(content()).toContain('042917');
});
