// Run only in the synthetic production profile CI job. No OAuth control
// plane, sign-in, real signing key or registered extension is needed.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

const env = process.env;
assert.equal(env.MNEMO_SYNC_PROJECT_NUMBER, '123456789123');
assert.equal(env.MNEMO_PRODUCTION_SYNC, '1');
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' });
const chromeId = createHash('sha256').update(key).digest('hex').slice(0, 32)
  .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
const gecko = 'capture@sample.invalid';
const firefoxHost = createHash('sha1').update(gecko).digest('hex');
const chromium = 'https://' + chromeId + '.chromiumapp.org/';
const firefox = 'https://' + firefoxHost + '.extensions.allizom.org/';
execFileSync(process.execPath, ['scripts/build-capture.mjs'], {
  stdio: 'inherit', env: { ...env, MNEMO_CHROMIUM_PUBLIC_KEY: key.toString('base64'),
    MNEMO_WEB_REDIRECT_URI: chromium, MNEMO_FIREFOX_ADDON_ID: gecko, MNEMO_FIREFOX_REDIRECT_URI: firefox },
});
for (const [browser, redirect] of Object.entries({ chromium, firefox })) {
  const base = 'dist/capture-production/' + browser + '/';
  const manifest = JSON.parse(readFileSync(base + 'manifest.json', 'utf8'));
  const body = readFileSync(base + 'capture.js', 'utf8');
  assert.equal(manifest.name, 'Mnemo Capture');
  if (browser === 'chromium') assert.equal(manifest.key, key.toString('base64'));
  else assert.equal(manifest.browser_specific_settings.gecko.id, gecko);
  assert.deepEqual(manifest.host_permissions, ['https://www.googleapis.com/*']);
  assert.ok(body.includes(env.MNEMO_WEB_CLIENT_ID) && body.includes(redirect));
  assert.ok(!body.includes('899693387752') && !body.includes(env.MNEMO_ANDROID_CLIENT_ID));
}
