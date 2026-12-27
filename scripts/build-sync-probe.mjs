import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

const src = 'extensions/chrome';
const outDir = 'dist/sync-probe';
const id = process.env.MNEMO_CHROME_CLIENT_ID?.trim();
if (id && !/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id)) {
  throw new Error('Expected a public Chrome extension OAuth client ID.');
}

const manifest = {
  manifest_version: 3,
  name: 'Mnemo Sync Lab',
  description: 'Exchange disposable, encrypted test samples with the Mnemo Android lab.',
  version: '0.1.0',
  minimum_chrome_version: '120',
  key: (await readFile(src + '/public-key.txt', 'utf8')).trim(),
  action: { default_title: 'Open Mnemo Sync Lab' },
  background: { service_worker: 'worker.js', type: 'module' },
  ...(id && {
    permissions: ['identity', 'storage'],
    host_permissions: ['https://www.googleapis.com/*'],
    oauth2: { client_id: id, scopes: ['https://www.googleapis.com/auth/drive.appdata'] },
  }),
};
await build({
  configFile: false, publicDir: false,
  build: {
    outDir, emptyOutDir: true, target: 'chrome120', minify: false,
    lib: { entry: src + '/worker.ts', formats: ['es'], fileName: () => 'worker.js' },
  },
});
for (const name of ['lab.html', 'lab.css', 'lab.js']) await copyFile(src + '/' + name, outDir + '/' + name);
for (const lib of ["hashes", "ciphers"]) {
  await copyFile("node_modules/@noble/" + lib + "/LICENSE", outDir + "/LICENSE-" + lib + ".txt");
}
await writeFile(outDir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(id ? 'Drive and manual modes enabled.' : 'Manual mode only. No Google permissions requested.');
