import { AppState } from 'react-native';
import * as Background from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as Network from 'expo-network';
import { requireNativeModule } from 'expo';
import { DriveSession } from '@/packages/sync-core/drive-provider';
import { structuring } from '@/lib/structuring';
import { automaticEnabled, automaticSync } from './pilot';

const name = 'mnemo-drive-v1';

export async function runAutomatic(safe: () => boolean = () => true) {
  const network = await Network.getNetworkStateAsync();
  if (network.isConnected === false || network.isInternetReachable === false) return 'retry';
  return automaticSync(async email => {
    const google = requireNativeModule<{ authorizeQuietly(email: string): Promise<string | null> }>('MnemoProbe');
    const token = await google.authorizeQuietly(email);
    return token ? new DriveSession(token) : null;
    // A note being read right now writes its thread when it finishes. Import after that.
  }, () => !structuring.size && safe());
}

export async function scheduleAndroid(enabled: boolean) {
  const registered = await TaskManager.isTaskRegisteredAsync(name);
  if (registered && !enabled) await Background.unregisterTaskAsync(name);
  if (!registered && enabled) await Background.registerTaskAsync(name, { minimumInterval: 30 });
}

TaskManager.defineTask(name, async () => {
  try {
    if (AppState.currentState !== 'active' && await automaticEnabled()) {
      await runAutomatic(() => AppState.currentState !== 'active');
    }
    // Leave retry timing to the next system wake or foreground trigger.
    return Background.BackgroundTaskResult.Success;
  } catch {
    return Background.BackgroundTaskResult.Failed;
  }
});
