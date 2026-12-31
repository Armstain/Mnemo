import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { productionSync, chromiumKey, firefoxRegistration } = load('../scripts/sync-profile.js');
const configure = load('../app.config.js');
const config = load('../app.json').expo;
const env = {
  MNEMO_PRODUCTION_SYNC: '1',
  MNEMO_SYNC_PROJECT_NUMBER: '123456789123',
  MNEMO_ANDROID_CLIENT_ID: '123456789123-android.apps.googleusercontent.com',
  MNEMO_WEB_CLIENT_ID: '123456789123-web.apps.googleusercontent.com',
  MNEMO_SYNC_SIGNER_SHA256: 'AB:'.repeat(31) + 'AB',
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const name of ['expo', 'expo-constants', 'react-native']) vi.doUnmock(name);
  vi.resetModules();
});

describe('production sync build boundaries', () => {
  it('keeps regular Android builds local and the lab separate', () => {
    vi.stubEnv('GITHUB_WORKFLOW', '');
    vi.stubEnv('MNEMO_PRODUCTION_SYNC', '0');
    vi.stubEnv('MNEMO_DRIVE_PILOT', '0');
    expect(configure({ config })).toBe(config);
    vi.stubEnv('MNEMO_DRIVE_PILOT', '1');
    expect(configure({ config }).android.package).toBe('com.mnemo.app.syncprobe');
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(() => configure({ config })).toThrow(/Lab/);
    vi.stubEnv('MNEMO_DRIVE_PILOT', '0');
    const app = configure({ config });
    expect(app.android).toMatchObject({ package: 'com.mnemo.app', allowBackup: false });
    expect(app.extra.mnemoProductionSync).toBe(env.MNEMO_ANDROID_CLIENT_ID);
    expect(app.extra.mnemoDrivePilot).toBeUndefined();
    expect(app.plugins.at(-1)).toEqual(['./plugins/with-production-sync',
      { android: env.MNEMO_ANDROID_CLIENT_ID, signer: 'ab'.repeat(32) }]);
    expect(() => configure({ config: { ...config, android: { package: 'other' } } })).toThrow(/package/);
  });

  it('rejects ambiguous builds, lab identities, missing pins and mixed projects', () => {
    expect(productionSync({})).toBeNull();
    for (const overrides of [
      { MNEMO_PRODUCTION_SYNC: 'yes' }, { GITHUB_WORKFLOW: 'Build APK' },
      { MNEMO_SYNC_SIGNER_SHA256: '' },
      { MNEMO_SYNC_SIGNER_SHA256: 'fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c' },
      { MNEMO_SYNC_PROJECT_NUMBER: '899693387752' },
      { MNEMO_WEB_CLIENT_ID: env.MNEMO_ANDROID_CLIENT_ID },
      { MNEMO_WEB_CLIENT_ID: '888888888-other.apps.googleusercontent.com' },
      { MNEMO_ANDROID_CLIENT_ID: '' },
    ]) expect(() => productionSync({ ...env, ...overrides })).toThrow();
  });

  it('binds a separate Chromium item to its exact OAuth callback', () => {
    const lab = readFileSync('extensions/chrome/public-key.txt', 'utf8').trim();
    expect(() => chromiumKey({ MNEMO_CHROMIUM_PUBLIC_KEY: lab }, lab)).toThrow(/separate/);
    const der = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' });
    const id = [...createHash('sha256').update(der).digest().subarray(0, 16)]
      .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
    const params = { MNEMO_CHROMIUM_PUBLIC_KEY: der.toString('base64'),
      MNEMO_WEB_REDIRECT_URI: 'https://' + id + '.chromiumapp.org/' };
    expect(chromiumKey(params, lab)).toBe(params.MNEMO_CHROMIUM_PUBLIC_KEY);
    expect(() => chromiumKey({ ...params, MNEMO_WEB_REDIRECT_URI: params.MNEMO_WEB_REDIRECT_URI.slice(0,-1) }, lab))
      .toThrow(/REDIRECT/);
  });

  it.each([
    ['android', undefined, false], ['android', 'other', false],
    ['android', env.MNEMO_ANDROID_CLIENT_ID, true], ['ios', env.MNEMO_ANDROID_CLIENT_ID, false],
  ])('requires the matching native identity on %s with client %s', async (OS, productionClient, expected) => {
    vi.doMock('expo', () => ({ requireOptionalNativeModule: () => ({ isProbe: false, productionClient }) }));
    vi.doMock('expo-constants', () => ({ default: { expoConfig: { extra: { mnemoProductionSync: env.MNEMO_ANDROID_CLIENT_ID } } } }));
    vi.doMock('react-native', () => ({ Platform: { OS } }));
    expect((await import('../lib/sync/enabled')).syncAvailable).toBe(expected);
  });
});

it('pins the Firefox production ID and callback to an explicit Web registration', () => {
  const profile = productionSync(env);
  const id = 'capture@sample.invalid';
  const redirect = 'https://' + createHash('sha1').update(id).digest('hex') + '.extensions.allizom.org/';
  const registered = { ...env, MNEMO_FIREFOX_ADDON_ID: id, MNEMO_FIREFOX_REDIRECT_URI: redirect };
  expect(firefoxRegistration(env, profile)).toBeNull();
  expect(firefoxRegistration(registered, profile)).toEqual({ id, redirect, client: profile.web });
  expect(() => firefoxRegistration({ ...registered, MNEMO_FIREFOX_ADDON_ID: 'capture-lab@mnemo.invalid' }, profile)).toThrow();
  expect(() => firefoxRegistration({ ...registered, MNEMO_FIREFOX_REDIRECT_URI: redirect.slice(0, -1) }, profile)).toThrow();
  expect(() => firefoxRegistration({ ...registered, MNEMO_FIREFOX_CLIENT_ID: '899693387752-other.apps.googleusercontent.com' }, profile)).toThrow();
});
