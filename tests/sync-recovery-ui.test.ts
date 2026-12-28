import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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
