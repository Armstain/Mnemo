import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

const src = 'extensions/chrome';
const outDir = 'dist/sync-probe';
const id = process.env.MNEMO_CHROME_CLIENT_ID?.trim();
const brave = process.env.MNEMO_BRAVE_CLIENT_ID?.trim() || '';
if (id && brave) throw new Error('Choose one client per build. Use separate Chrome and Brave builds.');
const client = id || brave;
if (client && !/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/.test(client)) {
  throw new Error('Expected a public OAuth client ID.');
}

const manifest = {
  manifest_version: 3,
  name: brave ? 'Mnemo Sync Lab for Brave' : 'Mnemo Sync Lab',
  description: 'Exchange disposable, encrypted test samples with the Mnemo Android lab.',
  version: '0.2.1',
  minimum_chrome_version: '120',
  key: (await readFile(src + '/public-key.txt', 'utf8')).trim(),
  action: { default_title: 'Open Mnemo Sync Lab' },
  background: { service_worker: 'worker.js', type: 'module' },
  ...((id || brave) && {
    permissions: ['identity', 'storage'],
    host_permissions: ['https://www.googleapis.com/*'],
  }),
  ...(id && {
    oauth2: { client_id: id, scopes: ['https://www.googleapis.com/auth/drive.appdata'] },
  }),
};
await build({
  configFile: false, publicDir: false,
  define: { __MNEMO_BRAVE_CLIENT_ID__: JSON.stringify(brave) },
  build: {
    outDir, emptyOutDir: true, target: 'chrome120', minify: false,
    lib: {
      entry: { worker: src + '/worker.ts', lab: src + '/lab.js' },
      formats: ['es'], fileName: (_, name) => name + '.js',
    },
  },
});
for (const name of ['lab.html', 'lab.css']) await copyFile(src + '/' + name, outDir + '/' + name);
for (const lib of ["hashes", "ciphers"]) {
  await copyFile("node_modules/@noble/" + lib + "/LICENSE", outDir + "/LICENSE-" + lib + ".txt");
}
await writeFile(outDir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(brave ? 'Brave sign-in and manual modes enabled.' : id ? 'Drive and manual modes enabled.' : 'Manual mode only. No Google permissions requested.');
