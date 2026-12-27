// The manual APK workflow on this lab branch produces a side-by-side test app.
// Local builds opt in explicitly. Keep the normal app and its storage untouched.
module.exports = ({ config }) => {
  const probe = process.env.MNEMO_SYNC_PROBE === '1' ||
    (process.env.GITHUB_REF === 'refs/heads/codex/mnemo-sync-phase0' && process.env.GITHUB_WORKFLOW === 'Build APK');
  if (!probe) return config;
  return {
    ...config,
    name: 'Mnemo Sync Lab',
    scheme: 'mnemo-sync-lab',
    android: {
      package: 'com.mnemo.app.syncprobe',
      versionCode: 1,
      allowBackup: false,
      blockedPermissions: [
        'android.permission.RECORD_AUDIO', 'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_BACKGROUND_LOCATION',
        'android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR', 'android.permission.CAMERA',
      ],
    },
    plugins: config.plugins.filter((plugin) => ![
      'react-native-android-widget', 'expo-share-intent', 'expo-location',
      'expo-calendar', 'expo-speech-recognition', 'expo-image-picker', 'expo-audio',
    ].includes(Array.isArray(plugin) ? plugin[0] : plugin)),
  };
};
