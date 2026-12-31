import { requireOptionalNativeModule } from 'expo';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

const extra = Constants.expoConfig?.extra;
const client = extra?.mnemoProductionSync;
const bridge = Platform.OS === 'android' && (extra?.mnemoDrivePilot === true || !!client)
  ? requireOptionalNativeModule<{ isProbe: boolean; productionClient?: string }>('MnemoProbe')
  : null;

// A JS update alone cannot enable Drive on an ordinary or differently signed APK.
export const syncAvailable = !!bridge && (
  (extra?.mnemoDrivePilot === true && bridge.isProbe) ||
  (typeof client === 'string' && client.length > 0 && client === bridge.productionClient)
);
