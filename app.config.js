// The manual APK workflow on this lab branch produces a side-by-side test app.
// Local builds opt in explicitly. Keep the normal app and its storage untouched.
module.exports = ({ config }) => {
  const production = require('./scripts/sync-profile').productionSync(process.env);
  if (production) {
    if (config.android?.package !== 'com.mnemo.app') throw Error('Unexpected production package');
    const { android, signer } = production;
    return {
      ...config,
      android: { ...config.android, allowBackup: false },
      extra: { ...config.extra, mnemoProductionSync: android },
      plugins: [...config.plugins, ['./plugins/with-production-sync', { android, signer }]],
    };
  }
  const pilot = process.env.MNEMO_DRIVE_PILOT === '1' ||
    (['refs/heads/codex/mnemo-sync-phase3', 'refs/heads/codex/mnemo-sync-phase4-5', 'refs/heads/codex/mnemo-sync-phase5', 'refs/heads/codex/mnemo-sync-phase6', 'refs/heads/codex/mnemo-sync-phase6b', 'refs/heads/adnan/compassionate-gates-1spnb8'].includes(process.env.GITHUB_REF) && process.env.GITHUB_WORKFLOW === 'Build APK');
  if (pilot) {
    return {
      ...config,
      name: 'Mnemo Sync Lab',
      scheme: 'mnemo-sync-lab',
      extra: { ...config.extra, mnemoDrivePilot: true },
      android: { ...config.android, package: 'com.mnemo.app.syncprobe', allowBackup: false },
      plugins: config.plugins.map(plugin => {
        if (!Array.isArray(plugin) || plugin[0] !== 'react-native-android-widget') return plugin;
        const options = plugin[1];
        return [plugin[0], { ...options, widgets: options.widgets.map(widget => ({ ...widget, label: 'Mnemo Sync Lab' })) }];
      }),
    };
  }
  const localLab = process.env.MNEMO_LOCAL_LAB === '1' ||
    (process.env.GITHUB_REF === 'refs/heads/codex/mnemo-sync-phase1' && process.env.GITHUB_WORKFLOW === 'Build APK');
  if (localLab) {
    return {
      ...config,
      name: 'Mnemo Local Lab',
      scheme: 'mnemo-local-lab',
      android: { ...config.android, package: 'com.mnemo.app.locallab', allowBackup: false },
      plugins: config.plugins.map(plugin => {
        if (!Array.isArray(plugin) || plugin[0] !== 'react-native-android-widget') return plugin;
        const options = plugin[1];
        return [plugin[0], { ...options, widgets: options.widgets.map(widget => ({ ...widget, label: 'Mnemo Local Lab' })) }];
      }),
    };
  }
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
