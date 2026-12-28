// One import per weight: the package roots pull in every weight they have.
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_500Medium } from '@expo-google-fonts/instrument-sans/500Medium';
import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';
import { Literata_400Regular } from '@expo-google-fonts/literata/400Regular';
import { Literata_400Regular_Italic } from '@expo-google-fonts/literata/400Regular_Italic';
import { Literata_500Medium } from '@expo-google-fonts/literata/500Medium';
// Bangla: the phone's own Bangla font is small beside these (see components/ui/Text).
import { NotoSansBengali_400Regular } from '@expo-google-fonts/noto-sans-bengali/400Regular';
import { NotoSansBengali_500Medium } from '@expo-google-fonts/noto-sans-bengali/500Medium';
import { NotoSansBengali_600SemiBold } from '@expo-google-fonts/noto-sans-bengali/600SemiBold';
import { NotoSerifBengali_400Regular } from '@expo-google-fonts/noto-serif-bengali/400Regular';
import { NotoSerifBengali_500Medium } from '@expo-google-fonts/noto-serif-bengali/500Medium';
import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router/react-navigation';
import { useFonts } from 'expo-font';
import { router, Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { LogBox, Platform } from 'react-native';
import 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Notifications, notificationsAvailable } from '@/lib/notifications';
import "../global.css";

import { isOnboarded } from '@/lib/onboarding';
import { NudgeScheduler } from '@/components/NudgeScheduler';
import { PlaceReminderSync } from '@/components/PlaceReminderSync';
import ExpoConfig from 'expo-constants';
import { AutoBackup } from '@/components/AutoBackup';
import { ReminderActions } from '@/components/ReminderActions';
import { installGlobalErrorLog } from '@/lib/errors';
import { ShareIntake } from '@/components/ShareIntake';
import { DebugOverlay } from '@/components/DebugOverlay';
import { WidgetSync } from '@/components/WidgetSync';
import { PendingProcessor } from '@/components/PendingProcessor';
import { FilingNotifier } from '@/components/FilingNotifier';
import { UndoToastHost } from '@/components/ui/UndoToastHost';
import { CelebrationHost } from '@/components/CelebrationHost';
import { CardFlightHost } from '@/components/CardFlightHost';
import { SplashIntro } from '@/components/SplashIntro';
import { MnemoStoreProvider } from '@/hooks/use-mnemo-store';
import { UndoToastProvider } from '@/hooks/use-undo-toast';
import { applyStoredThemePreference, useThemeName } from '@/hooks/use-theme';
import { PALETTE } from '@/utils/palette';
import { appReady } from '@/lib/ai-mode';

// moti still bundles an unused MotiSafeAreaView built on RN's deprecated
// SafeAreaView; importing anything from moti's barrel pulls that
// submodule in and fires this warning at startup. We never use
// MotiSafeAreaView — nothing to fix on our side, and no newer moti
// release drops it yet.
LogBox.ignoreLogs(['SafeAreaView has been deprecated']);

// Reads the saved key and preferences (AI or offline) as early as possible.
void appReady;

// Reminders (lib/reminders.ts) are scheduled local notifications — this
// controls how one is presented if it fires while the app is already
// open in the foreground (otherwise, on some platforms, it would be
// silently swallowed instead of shown).
if (notificationsAvailable) {
  Notifications.setNotificationHandler({
    // "Reminder set" (lib/saved-notice.ts) is already said by a toast while the app is open: it
    // waits quietly in the tray for when the phone goes back in a pocket.
    handleNotification: async (n) => {
      const quiet = n.request.content.data?.kind === 'saved';
      return { shouldShowBanner: !quiet, shouldShowList: true, shouldPlaySound: !quiet, shouldSetBadge: false };
    },
  });
}

export { CrashScreen as ErrorBoundary } from '@/components/CrashScreen';
installGlobalErrorLog();

export const unstable_settings = {
  // Ensure that reloading on `/modal` keeps a back button present.
  initialRouteName: '(tabs)',
};

SplashScreen.preventAutoHideAsync();

applyStoredThemePreference();

export const NavThemes = {
  dark: {
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      primary: PALETTE.dark.accent,
      background: PALETTE.dark.bg,
      card: PALETTE.dark.bg,
      text: PALETTE.dark.fg,
      border: PALETTE.dark.border,
      notification: PALETTE.dark.accentWarm,
    },
  },
  light: {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      primary: PALETTE.light.accent,
      background: PALETTE.light.bg,
      card: PALETTE.light.bg,
      text: PALETTE.light.fg,
      border: PALETTE.light.border,
      notification: PALETTE.light.accentWarm,
    },
  },
};

const AutoSync = Platform.OS === 'android' && ExpoConfig.expoConfig?.extra?.mnemoDrivePilot === true
  ? require('@/components/AutomaticSync').AutomaticSync : null;

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Literata_400Regular,
    Literata_400Regular_Italic,
    Literata_500Medium,
    InstrumentSans_400Regular,
    InstrumentSans_500Medium,
    InstrumentSans_600SemiBold,
    NotoSansBengali_400Regular,
    NotoSansBengali_500Medium,
    NotoSansBengali_600SemiBold,
    NotoSerifBengali_400Regular,
    NotoSerifBengali_500Medium,
  });

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return <RootLayoutNav />;
}

function RootLayoutNav() {
  const theme = useThemeName();

  useEffect(() => {
    isOnboarded()
      .then((done) => {
        if (!done) router.replace('/onboarding');
      })
      .catch(() => {
        // Fail open: show the main app if storage is unavailable.
      });
  }, []);

  return (
    <SafeAreaProvider>
      <MnemoStoreProvider>
        {AutoSync && <AutoSync />}
        <UndoToastProvider>
        <ThemeProvider value={NavThemes[theme]}>
          <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: PALETTE[theme].bg },
              animation: Platform.OS === 'android' ? 'fade_from_bottom' : 'default',
              fullScreenGestureEnabled: true,
              gestureEnabled: true,
            }}
          >
            <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
            <Stack.Screen name="onboarding" />
            <Stack.Screen
              name="capture"
              options={{
                presentation: 'modal',
                animation: 'slide_from_bottom',
              }}
            />
            <Stack.Screen name="review" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="welcome" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="place" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="wrapup" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="reminders-check" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen
              name="share"
              options={{
                presentation: 'modal',
                animation: 'slide_from_bottom',
              }}
            />
            <Stack.Screen
              name="dump"
              options={{
                presentation: 'modal',
                animation: 'slide_from_bottom',
              }}
            />
            <Stack.Screen name="privacy" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="help" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="debug" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen
              name="modal"
              options={{
                presentation: 'modal',
                animation: 'slide_from_bottom',
              }}
            />
          </Stack>
          <PendingProcessor />
          <FilingNotifier />
          <ReminderActions />
          <ShareIntake />
          <WidgetSync />
          <NudgeScheduler />
          <PlaceReminderSync />
          <AutoBackup />
          <UndoToastHost />
          <CardFlightHost />
          {/* Last, so it draws above everything, the toast included. */}
          <CelebrationHost />
          {/* Live debug's overlay (hidden setting): what Mnemo is doing, over every screen. */}
          <DebugOverlay />
          <SplashIntro />
        </ThemeProvider>
        </UndoToastProvider>
      </MnemoStoreProvider>
    </SafeAreaProvider>
  );
}
