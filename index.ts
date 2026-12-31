// Registered here, not in a screen: Android runs the widget handler and the place-reminder task with the app closed.
import { syncAvailable } from '@/lib/sync/enabled';
import { requireOptionalNativeModule, registerRootComponent } from 'expo';
import { Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';

const probe = !syncAvailable && Platform.OS === 'android' && requireOptionalNativeModule<{ isProbe: boolean }>('MnemoProbe')?.isProbe;
if (probe) {
  registerRootComponent(require('./phase0/ProbeScreen').default);
} else {
  if (syncAvailable) require('./lib/sync/worker');
  require('expo-router/entry');
}

const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

if (!probe && Platform.OS === 'android' && !inExpoGo) {
  const { registerWidgetTaskHandler } = require('react-native-android-widget');
  const { widgetTaskHandler } = require('./widgets/task-handler');
  registerWidgetTaskHandler(widgetTaskHandler);
}

// Expo Go can't run background location.
if (!probe && (Platform.OS === 'android' || Platform.OS === 'ios') && !inExpoGo) {
  require('./lib/geofence-task');
}
