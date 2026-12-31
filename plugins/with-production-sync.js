const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = function withProductionSync(config, { android, signer }) {
  return withAndroidManifest(config, cfg => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, 'com.mnemo.sync.SIGNER', 'sha256/' + signer);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, 'com.mnemo.sync.CLIENT', android);
    return cfg;
  });
};
