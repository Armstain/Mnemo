import { copyFile, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { build } from 'vite';
import { generateImageAsync } from '@expo/image-utils';

import profile from './sync-profile.js';

const production = profile.productionSync(process.env);
const labKey = (await readFile('extensions/chrome/public-key.txt', 'utf8')).trim();
const chromiumKey = production ? profile.chromiumKey(process.env, labKey) : labKey;
const src = 'extensions/capture';
// Public Web OAuth client registered for the pinned Chromium lab callback.
// No secret, authorization grant, recovery code or notebook ships in a build.
const chromium = process.env.MNEMO_BRAVE_CLIENT_ID?.trim() ||
  '899693387752-8lv785u1j9q3n7kq4m03bd7qu62bkqoc.apps.googleusercontent.com';
const firefox = process.env.MNEMO_FIREFOX_CLIENT_ID?.trim() || '';
const registration = production && profile.firefoxRegistration(process.env, production);
const clients = production ? { chromium: production.web } : { chromium, firefox };
if (registration) clients.firefox = registration.client;
if (!production && process.env.MNEMO_INCLUDE_SAFARI === '1') clients.safari = '';
const icons = {};
// Use Mnemo's transparent marks for both the toolbar and the appearance-aware header.
async function mark(theme, size) {
  const { source } = await generateImageAsync({ projectRoot: process.cwd(), cacheType: 'mnemo-capture' },
    { src: 'assets/Mnemo_logo_' + theme + '.png', width: size, height: size, resizeMode: 'contain' });
  // A fixed PNG filter compresses the flat brand marks more efficiently.
  // This is build-time only and preserves the exact RGBA pixels.
  const pixels = PNG.sync.read(source);
  const packed = PNG.sync.write(pixels, { filterType: 0, deflateStrategy: 0, deflateLevel: 9 });
  if (!PNG.sync.read(packed).data.equals(pixels.data)) throw Error('Logo changed during compression');
  return packed;
}
const darkMark = await mark('dark', 48);
for (const size of [16, 32, 48, 128]) {
  icons[size] = await mark('light', size);
}
const iconPaths = Object.fromEntries(Object.keys(icons).map(size => [size, 'icon-' + size + '.png']));
for (const [browser, client] of Object.entries(clients)) {
  const outDir = (production ? 'dist/capture-production/' : 'dist/capture/') + browser;
  if (client && !/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/.test(client)) throw Error('Expected a public client ID');
  const manifest = {
    icons: iconPaths,
    manifest_version: 3, name: production ? 'Mnemo Capture' : 'Mnemo Capture Lab', version: '0.8.3',
    description: 'Save text and links in a locked notebook. For disposable test notes only.',
    action: { default_icon: iconPaths, default_title: 'Save to Mnemo', default_popup: 'index.html' },
    commands: { _execute_action: { suggested_key: { default: 'Alt+Shift+M' } },
      'save-page': { suggested_key: { default: 'Alt+Shift+S' }, description: 'Save this page' } },
    permissions: ['activeTab', 'scripting', 'contextMenus', 'storage', ...(client ? ['identity', 'alarms'] : [])],
    background: browser === 'chromium' ? { service_worker: 'capture.js' } : { scripts: ['capture.js'], persistent: false },
    ...(client ? { host_permissions: ['https://www.googleapis.com/*'] } : {}),
    ...(browser === 'chromium' ? {
      key: chromiumKey, minimum_chrome_version: '120',
    } : {}),
    ...(browser === 'firefox' ? { browser_specific_settings: { gecko: {
      id: registration?.id ?? 'capture-lab@mnemo.invalid', strict_min_version: '128.0',
    } } } : {}),
  };
  await mkdir(outDir, { recursive: true });
  await build({ configFile: false, publicDir: false, resolve: { alias: { '@': process.cwd() } }, define: {
    __CAPTURE_REDIRECT__: JSON.stringify(production
      ? browser === 'firefox' ? registration.redirect : process.env.MNEMO_WEB_REDIRECT_URI
      : ''),
    __CAPTURE_CLIENT__: JSON.stringify(client), __CAPTURE_BROWSER__: JSON.stringify(browser),
  }, build: {
    outDir, emptyOutDir: true, minify: true, target: ['chrome120', 'firefox128', 'safari17'],
    lib: { entry: src + '/entry.js', formats: ['iife'], name: 'MnemoCapture', fileName: () => 'capture.js' },
  } });
  if (client) {
    await build({ configFile: false, publicDir: false, build: {
      outDir, emptyOutDir: false, minify: true,
      lib: { entry: src + '/qr.js', formats: ['iife'], name: 'MnemoQR', fileName: () => 'qr.js' },
    } });
    await copyFile('node_modules/toqr/LICENSE.md', outDir + '/LICENSE-toqr.txt');
    if ((await stat(outDir + '/qr.js')).size > 12000) throw Error('QR module exceeded its budget');
  }
  await writeFile(outDir + '/logo-dark.png', darkMark);
  for (const [size, png] of Object.entries(icons)) await writeFile(outDir + '/icon-' + size + '.png', png);
  for (const name of ['index.html', 'capture.css']) await copyFile(src + '/' + name, outDir + '/' + name);
  // Latin subsets of the app's own typefaces. scripts/subset-capture-fonts.sh
  // makes them. Other scripts use the reader's own fonts.
  for (const name of ['literata', 'literata-italic', 'instrument', 'instrument-bold']) {
    await copyFile(src + '/fonts/' + name + '.woff2', outDir + '/' + name + '.woff2');
  }
  for (const name of ['literata', 'instrument-sans']) {
    await copyFile('node_modules/@expo-google-fonts/' + name + '/LICENSE_FONT', outDir + '/LICENSE-' + name + '.txt');
  }
  for (const lib of ['@noble/hashes', '@noble/ciphers', 'zod']) {
    await copyFile('node_modules/' + lib + '/LICENSE', outDir + '/LICENSE-' + lib.split('/').pop() + '.txt');
  }
  await writeFile(outDir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  const size = (await stat(outDir + '/capture.js')).size;
  console.log(browser, size, 'bytes of JS, Drive', !!client);
  if (size > 210000) throw Error('Capture script exceeded the pilot budget');
}
