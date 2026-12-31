// Public deployment identifiers only. Never read a service account, OAuth secret,
// signing key or token here. Android authorizes by installed package + certificate.
const labProject = '899693387752';
const labSigner = 'fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c';

function productionSync(env) {
  const flag = env.MNEMO_PRODUCTION_SYNC;
  if (!flag || flag === '0') return null;
  if (flag !== '1') throw Error('MNEMO_PRODUCTION_SYNC must be 0 or 1');
  if (['MNEMO_DRIVE_PILOT', 'MNEMO_LOCAL_LAB', 'MNEMO_SYNC_PROBE'].some(k => env[k] === '1') ||
      env.GITHUB_WORKFLOW === 'Build APK') {
    throw Error('Production sync cannot use a Lab or debug APK build');
  }
  const project = env.MNEMO_SYNC_PROJECT_NUMBER?.trim();
  if (!project || !/^[1-9][0-9]{5,19}$/.test(project) || project === labProject) {
    throw Error('Set MNEMO_SYNC_PROJECT_NUMBER to the production Google Cloud project number');
  }
  function client(name) {
    const id = env[name]?.trim();
    if (!id || !/^[0-9]+-[0-9a-z_-]+\.apps\.googleusercontent\.com$/.test(id) || !id.startsWith(project + '-')) {
      throw Error('Expected a public ' + name + ' from the production project');
    }
    return id;
  }
  const android = client('MNEMO_ANDROID_CLIENT_ID');
  const web = client('MNEMO_WEB_CLIENT_ID');
  if (android === web) throw Error('Android and Web need separate OAuth registrations');
  const signer = env.MNEMO_SYNC_SIGNER_SHA256?.trim().replaceAll(':', '').toLowerCase();
  if (!signer || !/^[0-9a-f]{64}$/.test(signer) || signer === labSigner) {
    throw Error('Set MNEMO_SYNC_SIGNER_SHA256 to the production app signing certificate fingerprint');
  }
  return { project, android, web, signer };
}
module.exports = { productionSync };

// Only a public SubjectPublicKeyInfo is accepted. Check the callback against
// the actual Chromium item ID before packaging anything for distribution.
function chromiumKey(env, labKey) {
  const { createPublicKey, createHash } = require('node:crypto');
  const value = env.MNEMO_CHROMIUM_PUBLIC_KEY?.trim() || '';
  const { Buffer } = require('node:buffer');
  const der = Buffer.from(value, 'base64');
  if (!value || value === labKey || der.toString('base64') !== value) {
    throw Error('Expected a separate production Chromium public key');
  }
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'rsa' || !key.export({ format: 'der', type: 'spki' }).equals(der)) {
    throw Error('Expected a Chromium RSA public key');
  }
  const id = createHash('sha256').update(der).digest('hex').slice(0, 32)
    .replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
  const redirect = 'https://' + id + '.chromiumapp.org/';
  if (env.MNEMO_WEB_REDIRECT_URI !== redirect) throw Error('Expected MNEMO_WEB_REDIRECT_URI of ' + redirect);
  return value;
}
module.exports.chromiumKey = chromiumKey;
