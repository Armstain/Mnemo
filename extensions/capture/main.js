import { PilotError } from '../../packages/sync-core/drive-provider';
import { reviews } from '../../packages/sync-core/review';
import { transferLimit } from '../../packages/sync-core/transfer';
import { backupLimit, previewBackup, pairFile, cleanLink, configured, createLocal, pairing, unlock } from './notebook';
import { canRead, connect, driveReady, openSync, readPage } from './platform';

const el = id => document.getElementById(id);
const show = (id, visible) => { el(id).hidden = !visible; };
const text = (id, value) => { el(id).textContent = value; };
const restoring = location.hash === '#restore';
const tab = location.hash === '#sync' || restoring;
document.body.classList.toggle('tab', tab);
let mode = 'local';
let book, pair, timer, exists, recovery;
let busy = false;
let ended = false;

function message(value, error = false) {
  if (ended) return;
  text('status', value);
  el('status').classList.toggle('error', error);
  if (error) el('status').focus();
}

function clear() {
  ended = true;
  clearTimeout(timer);
  book?.close();
  book = pair = recovery = undefined;
  show('restore', false);
  text('counts', '');
  document.querySelectorAll('input,textarea').forEach(field => { field.value = ''; });
  for (const id of ['choices', 'reader', 'threads', 'thread', 'intro', 'summary', 'status']) text(id, '');
  show('desk', false);
  show('gate', false);
}
function lock() {
  clear();
  location.reload();
}
function activity() {
  clearTimeout(timer);
  if (book || pair || recovery || el('backupPass').value || el('password').value || el('repeat').value || el('code').value) timer = setTimeout(lock, 120000);
}

async function run(fn, progress = '') {
  if (ended || busy) return;
  busy = true;
  const controls = Array.from(document.querySelectorAll('button:not(#lock),input,select,textarea'));
  controls.forEach(field => { field.disabled = true; });
  message(progress);
  try { await fn(); }
  catch (error) {
    if (ended) return;
    if (book) render(el('thread').value);
    message(error instanceof PilotError ? error.message : 'Couldn’t finish. Check browser storage and reopen the notebook.', true);
  } finally {
    if (!ended) {
      busy = false;
      controls.forEach(field => { field.disabled = false; });
      if (restoring && recovery && !el('status').classList.contains('error')) el('applyBackup').focus();
      activity();
    }
  }
}

function reader(thread, records) {
  const area = el('reader');
  area.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = thread.title;
  area.append(title);
  if (thread.nextStep) {
    const step = document.createElement('p');
    step.textContent = 'Next step · ' + thread.nextStep;
    area.append(step);
  }
  const notes = records.filter(r => r.entity === 'entry' && r.data.threadId === thread.id)
    .sort((a,b) => b.data.createdAt - a.data.createdAt);
  for (const { data } of notes.slice(0, 5)) {
    for (const block of data.blocks.slice(0, 10)) {
      const p = document.createElement('p');
      if (block.kind === 'link') {
        const a = document.createElement('a');
        a.textContent = block.title || block.url;
        a.href = cleanLink(block.url);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        p.append(a);
      } else if (block.kind === 'text') p.textContent = block.markdown;
      else if (block.kind === 'checklist') p.textContent = block.items.slice(0, 25)
        .map(row => (row.checked ? '✓ ' : '○ ') + row.text).join('\n');
      else p.textContent = 'Open on your phone for this block.';
      area.append(p);
    }
  }
  if (notes.length > 5) area.append('Showing the latest five notes.');
  show('reader', true);
  area.focus();
}

function render(selected = '') {
  if (ended) return;
  const view = book.view();
  const { records, waiting } = view;
  const recent = new Map();
  for (const record of records) {
    const id = record.entity === 'entry' ? record.data.threadId : record.data.id;
    recent.set(id, Math.max(recent.get(id) || 0, record.data.updatedAt));
  }
  const threads = records.filter(r => r.entity === 'thread').map(r => r.data)
    .sort((a,b) => recent.get(b.id) - recent.get(a.id));
  const destination = el('thread');
  destination.replaceChildren(new Option('New thread', ''));
  for (const thread of threads) destination.add(new Option(thread.title, thread.id));
  destination.value = selected;
  show('titleRow', !destination.value);
  const items = reviews(view);
  const flags = items.length;
  show('send', book.pending > 0);
  show('return', book.pending > 0);
  show('reviews', tab && flags > 0);
  const panel = el('choices');
  panel.replaceChildren();
  if (tab) for (const item of items) {
    const card = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = item.title;
    const reason = document.createElement('p');
    reason.textContent = item.reason;
    card.append(title, reason);
    for (const choice of item.choices) {
      const detail = document.createElement('div');
      detail.textContent = choice.detail;
      detail.dir = 'auto';
      const button = document.createElement('button');
      button.textContent = choice.label;
      button.onclick = () => {
        if (busy || !window.confirm(choice.label + '? This will be shared on your next sync.')) return;
        void run(async () => {
          await book.review(choice.id);
          render();
          message('Choice saved. Sync to share it.');
        });
      };
      card.append(detail, button);
    }
    panel.append(card);
  }
  text('summary', (book.paired ? book.pending + (book.pending === 1 ? ' batch waiting · ' : ' batches waiting · ') : 'Local only · ') + threads.length +
    (threads.length === 1 ? ' thread' : ' threads') + (flags ? ' · ' + flags + ' changes need review' : '') +
    (waiting.length ? ' · Missing updates, sync again' : ''));
  el('threads').replaceChildren();
  show('reader', false);
  text('reader', '');
  show('recent', threads.length > 0);
  for (const thread of threads.slice(0, 5)) {
    const button = document.createElement('button');
    const name = document.createElement('span');
    name.textContent = thread.title;
    button.append(name);
    button.dir = 'auto';
    button.onclick = () => {
      if (busy) return;
      destination.value = thread.id;
      show('titleRow', false);
      reader(thread, records);
    };
    el('threads').append(button);
  }
}

function opened(next) {
  if (ended) { next.close(); return; }
  book = next;
  pair = undefined;
  el('access').reset();
  show('gate', false);
  show('modes', false);
  show('restoreTab', false);
  show('restore', false);
  show('backup', !book.paired);
  show('desk', true);
  text('deskTitle', restoring ? 'Local notebook' : tab ? 'Phone sync' : 'Capture');
  if (!tab && book.paired) el('shortcut').append(el('transfer'));
  show('tools', book.paired && tab);
  el('recent').before(el('status'));
  show('transfer', book.paired && (!tab || driveReady));
  show('files', book.paired && tab);
  show('capture', !tab);
  show('grab', canRead && !tab);
  show('lock', true);
  text('transfer', tab ? 'Sync now' : 'Open sync tab');
  render();
  message(book.paired && tab && driveReady ? 'Sync now exchanges waiting changes with your private Drive folder.' : '');
}

async function gate(target) {
  mode = target;
  pair = undefined;
  el('access').reset();
  exists = await configured(mode);
  if (ended) return;
  const paired = target === 'paired';
  const needConnection = !exists && paired;
  for (const id of ['local', 'drive']) el(id).setAttribute('aria-pressed', String((id === 'drive') === paired));
  show('gate', true);
  show('access', !needConnection);
  show('modes', !tab);
  show('restoreTab', !tab && !exists && !paired);
  show('connect', needConnection && (!tab || driveReady));
  text('connect', tab ? 'Choose Google account' : 'Open pairing tab');
  show('byFile', needConnection && tab);
  show('codeRow', false);
  show('repeatRow', !exists);
  text('heading', exists ? (paired ? 'Unlock phone sync' : 'Unlock your notebook') : paired ? 'Pair your phone' : 'Start a local notebook');
  text('intro', exists ? 'Use your browser passphrase. You can save offline.' :
    paired ? 'Set up Sync Lab on Android first. Your local notebook stays separate.' :
    'Use 12 or more characters. Keep your passphrase safe. Clearing browser data deletes local notes.');
  text('enter', exists ? 'Unlock' : 'Create notebook');
  message('');
}

function beginPairing(label) {
  text('intro', label + ' · Enter your Android recovery code and set a browser passphrase of at least 12 characters.');
  show('byFile', false);
  show('changeFile', !!pair.file);
  show('connect', false);
  show('codeRow', true);
  show('access', true);
  text('enter', 'Pair this browser');
  show('lock', true);
  message('');
}
el('changeFile').onclick = () => run(async () => {
  show('changeFile', false);
  show('lock', false);
  await gate('paired');
});
el('connect').onclick = () => run(async () => {
  if (!tab) { await openSync(); return; }
  pair = await pairing(await connect());
  beginPairing(pair.label);
}, 'Checking Drive…');

for (const id of ['pairFile', 'receive']) el(id).onchange = () => {
  const file = el(id).files[0];
  el(id).value = '';
  if (!file) return;
  void run(async () => {
    if (!file.size || file.size > transferLimit) throw new PilotError('Choose a small Mnemo phone file.');
    const raw = await file.text();
    if (ended) return;
    if (id === 'pairFile') {
      pair = { file: true, finish: (code, pass) => pairFile(raw, code, pass) };
      beginPairing('Phone file selected');
    } else {
      await book.importPhone(raw);
      render();
      message('Phone file verified. Only confirmed changes have left the queue.');
    }
  });
};
el('send').onclick = () => run(async () => {
  const raw = await book.browserFile();
  if (ended) return;
  download(raw, 'mnemo-browser.json', 'application/json');
  message('Import the encrypted file on your phone to continue.');
});
function download(raw, name, type) {
  const url = URL.createObjectURL(new Blob([raw], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
el('exportBackup').onclick = () => run(async () => {
  const file = await book.backup();
  if (ended) return;
  download(file, 'mnemo-capture.mnemo-local', 'application/octet-stream');
  message('Backup prepared. Check your downloads and keep the browser passphrase separate.');
});
el('restoreTab').onclick = () => run(() => openSync('restore'));
el('restoreForm').onsubmit = event => {
  event.preventDefault();
  const file = el('backupFile').files[0];
  const password = el('backupPass').value;
  el('backupPass').value = '';
  void run(async () => {
    if (!file || !file.size || file.size > backupLimit) throw new PilotError('Choose a small Capture backup.');
    const preview = await previewBackup(new Uint8Array(await file.arrayBuffer()), password);
    if (ended) return;
    recovery = preview;
    const threads = preview.threads + (preview.threads === 1 ? ' thread' : ' threads');
    const notes = preview.notes + (preview.notes === 1 ? ' note' : ' notes');
    text('counts', threads + ' · ' + notes + '. Restore with the same browser passphrase?');
    show('restoreForm', false);
    show('restorePreview', true);
  }, 'Checking backup…');
};
el('cancelBackup').onclick = lock;
el('applyBackup').onclick = () => run(async () => {
  const restored = await recovery.restore();
  recovery = undefined;
  el('restoreForm').reset();
  opened(restored);
  message('Restored in this browser. Open the toolbar popup to capture more.');
});

el('access').onsubmit = event => {
  event.preventDefault();
  const password = el('password').value;
  const code = el('code').value;
  const repeat = el('repeat').value;
  el('access').reset();
  void run(async () => {
    if (!exists && password !== repeat) throw new PilotError('Passphrases don’t match. Try again.');
    if (exists) opened(await unlock(mode, password));
    else if (pair) opened(await pair.finish(code, password));
    else if (mode === 'local') opened(await createLocal(password));
  }, 'Opening…');
};
el('thread').onchange = () => show('titleRow', !el('thread').value);
el('transfer').onclick = () => run(async () => {
  if (!tab) { await openSync(); return; }
  const session = await connect();
  await book.sync(session);
  render();
  message('Drive exchange verified. ' + session.usage.requests + ' Drive requests · ' +
    session.usage.uploads + ' upload attempts. Tap Sync now on Android to receive your captures.');
}, 'Checking Drive…');
el('local').onclick = () => run(() => gate('local'));
el('drive').onclick = () => run(() => gate('paired'));
el('lock').onclick = lock;
for (const id of ['quote', 'link']) el(id).onclick = () => run(async () => {
  const page = await readPage(id === 'quote');
  const note = el('note');
  const value = [note.value, page.note].filter(Boolean).join('\n\n');
  if (value.length > 8192) throw new PilotError('Shorten your note or selection.');
  note.value = value;
  if (!el('title').value) el('title').value = page.title;
  el('url').value = page.url;
  message('Review the link before saving. Query and fragment removed.');
});
el('capture').onsubmit = event => {
  event.preventDefault();
  const input = { parent: el('thread').value, title: el('title').value, note: el('note').value, url: el('url').value };
  void run(async () => {
    const selected = await book.save(input);
    if (ended) return;
    el('capture').reset();
    render(selected);
    message(book.paired ? 'Saved here. Open sync to send it.' : 'Saved in this browser.');
  }, 'Saving…');
};
for (const name of ['keydown', 'pointerdown', 'input']) document.addEventListener(name, activity, { passive: true });
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void run(async () => {
  if (!restoring) return gate(tab || await configured('paired') ? 'paired' : 'local');
  if (await configured('local')) throw new PilotError('A local notebook already exists. Use a fresh browser profile.');
  show('restore', true);
  show('lock', true);
});
