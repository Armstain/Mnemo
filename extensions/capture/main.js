import { PilotError } from '../../packages/sync-core/drive-provider';
import { cleanLink, configured, createLocal, pairing, unlock } from './notebook';
import { canRead, connect, driveReady, openSync, readPage } from './platform';

const el = id => document.getElementById(id);
const show = (id, visible) => { el(id).hidden = !visible; };
const text = (id, value) => { el(id).textContent = value; };
const tab = location.hash === '#sync';
document.body.classList.toggle('tab', tab);
let mode = 'local';
let book, pair, timer, exists;
let busy = false;
let ended = false;

function message(value, error = false) {
  text('status', value);
  el('status').classList.toggle('error', error);
}

function clear() {
  ended = true;
  clearTimeout(timer);
  book?.close();
  book = pair = undefined;
  document.querySelectorAll('input,textarea').forEach(field => { field.value = ''; });
  for (const id of ['reader', 'threads', 'thread', 'intro', 'summary', 'status']) text(id, '');
  show('desk', false);
  show('gate', false);
}
function lock() {
  clear();
  location.reload();
}
function activity() {
  clearTimeout(timer);
  if (book || pair || el('password').value || el('repeat').value || el('code').value) timer = setTimeout(lock, 120000);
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
    if (book) render();
    message(error instanceof PilotError ? error.message : 'Couldn’t finish. Check browser storage and reopen the notebook.', true);
  } finally {
    if (!ended) {
      busy = false;
      controls.forEach(field => { field.disabled = false; });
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
  const { records, conflicts, recovered, waiting, reviewClosed } = book.view();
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
  const flags = conflicts.length + recovered.length + reviewClosed.length;
  text('summary', (book.paired ? book.pending + (book.pending === 1 ? ' batch waiting · ' : ' batches waiting · ') : 'Local only · ') + threads.length +
    (threads.length === 1 ? ' thread' : ' threads') + (flags ? ' · ' + flags + ' changes need review' : '') +
    (waiting.length ? ' · Missing updates, sync again' : ''));
  el('threads').replaceChildren();
  show('reader', false);
  text('reader', '');
  show('recent', threads.length > 0);
  for (const thread of threads.slice(0, 5)) {
    const button = document.createElement('button');
    button.textContent = thread.title;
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
  show('desk', true);
  show('tools', book.paired && driveReady);
  show('capture', !tab);
  show('grab', canRead && !tab);
  show('lock', true);
  text('deskTitle', tab ? 'Phone sync' : 'Capture');
  text('transfer', tab ? 'Sync now' : 'Open sync tab');
  render();
  message(tab ? 'Sync checks your phone vault and sends waiting changes. Open Sync Lab on Android to receive them.' : '');
}

async function gate(target) {
  mode = target;
  pair = undefined;
  el('access').reset();
  exists = await configured(mode);
  if (ended) return;
  const paired = target === 'paired';
  const needConnection = !exists && paired;
  show('modes', driveReady && !tab);
  for (const id of ['local', 'drive']) el(id).setAttribute('aria-pressed', String((id === 'drive') === paired));
  show('gate', true);
  show('access', !needConnection);
  show('connect', needConnection && driveReady);
  show('codeRow', false);
  show('repeatRow', !exists);
  text('heading', exists ? 'Unlock your notebook' : paired ? 'Pair your phone' : 'Start a local notebook');
  text('intro', exists ? 'Use your browser passphrase. You can save offline.' :
    paired ? 'Enable sync on Android first. Pairing keeps local-only notes separate. Only hidden Drive data is requested.' :
    'Choose at least 12 characters. Only this browser can open these notes. Clearing its data or losing the passphrase loses them.');
  text('enter', exists ? 'Unlock' : 'Create notebook');
  message('');
}

el('connect').onclick = () => run(async () => {
  if (!tab) { await openSync(); return; }
  pair = await pairing(await connect());
  text('intro', pair.label + ' · Check the account. Enter the Android code and choose a separate browser passphrase of at least 12 characters.');
  show('connect', false);
  show('codeRow', true);
  show('access', true);
  text('enter', 'Pair this browser');
  show('lock', true);
  message('');
}, 'Checking Drive…');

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
  await book.sync(await connect());
  render();
  message('Drive exchange verified. Tap Sync now on Android to receive your captures.');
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
void run(async () => gate(driveReady && (tab || await configured('paired')) ? 'paired' : 'local'));
