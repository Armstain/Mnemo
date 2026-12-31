import { CATEGORIES } from '../../types/mnemo';
import { PilotError } from '../../packages/sync-core/drive-provider';
import { reviews } from '../../packages/sync-core/review';
import { transferLimit } from '../../packages/sync-core/transfer';
import { backupLimit, previewBackup, pairFile, cleanLink, configured, needsPhone, createLocal, pairing, unlock } from './notebook';
import { draftStore } from './draft';
import { api, available, cacheGrant, changes, trust, wake } from './trust';
import { verifiedGrant, canRead, connect, driveReady, openSync, readPage } from './platform';
import { hostQuick, joinQuick, supported } from './quick';

export function start() {
  const el = id => document.getElementById(id);
  const show = (id, visible) => { el(id).hidden = !visible; };
  const text = (id, value) => { el(id).textContent = value; };
  const restoring = location.hash === '#restore';
  const tab = location.hash === '#sync' || restoring;
  document.body.classList.toggle('tab', tab);
  let mode = 'local';
  let library = tab;
  const storage = { local: 'Device only', waiting: 'Waiting for Drive', drive: 'Device + Drive', partial: 'Drive · files excluded', check: 'Check sync' };
  const capital = s => s[0].toUpperCase() + s.slice(1);
  for (const id of ['category', 'move']) {
    for (const value of CATEGORIES) el(id).add(new Option(capital(value), value));
  }
  let book, pair, timer, exists, recovery;
  let phoneOnly, request, pollTimer, clock, remember;
  let busy = false;
  let ended = false;
  let stopQuick, guest, grant, pairingGrant;
  let drafts, clipped, land, leaving;
  let expires = 0;
  let touched = 0;

  const clipId = location.hash.startsWith('#clip-') && location.hash.slice(6);
  let clip, access, refreshing, stale;
  const autoDrive = () => !!(access && book?.paired && driveReady);
  const messages = {
    synced: 'Auto-sync on · Drive checked',
    waiting: 'Saved here · Waiting for Drive',
    reconnect: 'Reconnect Google in the sync tab',
    local: 'Saved on this device',
    'clip-error': 'Couldn’t save that selection or link. Try a shorter selection or a public page.',
  };

  function accessUI(state) {
    const paired = book.paired;
    const automatic = paired && driveReady;
    show('trustPanel', available && !access && !restoring && !stopQuick);
    show('quickPanel', paired && tab && supported && !access);
    show('autoState', !!access);
    text('trustLabel', automatic ? 'Auto-sync without an open tab' : 'Remember this notebook');
    text('trustInfo', 'Anyone using this profile can open this notebook, even after a restart. Right-click saves go straight to ' +
      (paired ? 'Phone sync.' : 'Device only.') + (automatic ? ' Mnemo checks Drive after saves and every 30 minutes.' : '') +
      ' You can forget this browser at any time.');
    text('enableTrust', automatic ? 'Trust browser & sync' : 'Trust this browser');
    show('lock', !access);
    show('remembered', !!access);
    if (!access) return;
    text('autoState', messages[state] || (automatic ? 'Auto-sync on' : 'Trusted browser · Right-click to save'));
    text('footer', 'This browser is remembered · Notes open without unlocking');
    if (automatic) {
      text('save', 'Save and sync');
      text('transfer', tab ? 'Sync now' : state === 'reconnect' ? 'Reconnect' : 'Sync settings');
    }
  }
  async function forget() {
    if (!access) return;
    await trust(null);
    access = undefined;
    changes.postMessage('locked');
    await wake('forget');
  }
  el('enableTrust').onclick = () => run(enableTrust);
  async function enableTrust() {
    const target = { mode: book.paired ? 'paired' : 'local', key: book.unlockKey, id: crypto.randomUUID() };
    el('lock').disabled = true;
    try {
      await trust(target);
      access = target;
    } finally { el('lock').disabled = false; }
    changes.postMessage('locked');
    el('trustPanel').open = false;
    accessUI();
    // Pairing has already verified the account and vault. Reuse its grant
    // for this session if the user opts in before the first manual exchange.
    await cacheGrant(target.id, verifiedGrant(grant ?? pairingGrant)).catch(() => {});
    message(autoDrive() ? 'Auto-sync is on. You can close this tab.' : 'This browser will remember your notebook.');
    void wake('enabled');
  }
  function refresh() {
    if (ended || busy || !access || !book || refreshing || !stale) return;
    stale = false;
    refreshing = true;
    const old = book;
    const target = access;
    void unlock(target.mode, target.key).then(next => {
      if (busy || ended || access !== target || book !== old || old.revision >= next.revision) {
        if (busy) stale = true;
        next.close();
        return;
      }
      const id = el('thread').value;
      book = next;
      old.close();
      render(id);
      if (id && !el('thread').value && hasDraft()) message('This thread changed. Check where your draft will be saved.', true);
    }).catch(() => message('Reopen Mnemo to refresh your library.', true)).finally(() => {
      refreshing = false;
      refresh();
    });
  }
  if (changes) changes.onmessage = event => {
    if (ended) return;
    if (event.data === 'locked') { if (access || book || guest) lock(); return; }
    if (!access || !book) return;
    accessUI(event.data);
    if (el('status').textContent === 'Saved here. Syncing in the background.' && messages[event.data]) {
      message(event.data === 'synced' ? 'Saved here and on Drive.' : '');
    }
    if (['synced', 'local', 'waiting', 'edited'].includes(event.data)) {
      stale = true;
      refresh();
    }
  };
  function queued() {
    if (!access) return;
    changes.postMessage('edited');
    if (autoDrive()) {
      accessUI('waiting');
      message('Saved here. Syncing in the background.');
      void wake('save');
    }
  }

  function message(value, error = false) {
    if (ended) return;
    text('status', value);
    el('status').classList.toggle('error', error);
    if (error) el('status').focus();
  }

  function clear() {
    ended = true;
    stopScan();
    clip = undefined;
    hidePreview();
    clearTimeout(timer);
    stopQuick?.();
    guest?.close();
    grant?.close();
    pairingGrant?.close();
    stopQuick = guest = grant = pairingGrant = undefined;
    book?.close();
    drafts?.close();
    book = pair = recovery = undefined;
    show('restore', false);
    text('counts', '');
    document.querySelectorAll('input,textarea').forEach(field => { field.value = ''; });
    for (const id of ['choices', 'reader', 'threads', 'thread', 'intro', 'summary', 'status', 'again', 'forgetText']) text(id, '');
    for (const id of ['filterCategory', 'filterPlace', 'scope', 'listTitle']) text(id, '');
    el('search').oninput = el('filterPlace').onchange = el('filterCategory').onchange = null;
    el('file').onclick = el('append').onclick = null;
    show('desk', false);
    show('gate', false);
  }
  function lock() {
    clear();
    // Let the last keystrokes reach their encrypted draft before the reload.
    void (drafts?.settled() ?? Promise.resolve()).finally(() => location.reload());
  }

  // Forgetting can mean scanning with the phone again, so always ask first.
  async function askForget(next = '') {
    leaving = next;
    const phone = book.paired && await needsPhone().catch(() => false);
    if (ended) return;
    text('forgetText', 'Forget this browser? You’ll need your ' + (phone ? 'phone or recovery code' : 'browser passphrase') +
      ' to open this notebook again. Your notes stay here, encrypted.');
    el('remembered').open = true;
    show('forget', false);
    show('forgetAsk', true);
    el('forgetNo').focus();
  }
  function keepRemembered() {
    show('forgetAsk', false);
    show('forget', true);
  }
  el('forget').onclick = () => askForget();
  el('forgetNo').onclick = () => { keepRemembered(); el('forget').focus(); };
  el('remembered').ontoggle = () => { if (!el('remembered').open) keepRemembered(); };
  el('forgetYes').onclick = async () => {
    try { await forget(); }
    catch { message('Could not forget this browser. Check storage and try again.', true); return; }
    if (leaving) location.hash = leaving;
    lock();
  };

  // Right-click previews open in their own tab. They must not replace what
  // was being written in the popup.
  function keepDraft() {
    if (ended || clipped) return;
    const draft = hasDraft() ? { parent: el('thread').value, category: el('category').value,
      title: el('title').value, note: el('note').value, url: el('url').value } : undefined;
    if (guest) guest.draft(draft);
    else drafts?.keep(draft);
  }
  function resume(draft) {
    if (!draft || hasDraft()) return;
    for (const key of ['category', 'title', 'note', 'url']) el(key).value = draft[key];
    const found = choose(draft.parent);
    if (!library) message(found ? 'Your unsaved note is back.' :
      'Your unsaved note is back. Its thread is gone, so choose where to save it.');
  }

  function clearFieldError() {
    show('fieldError', false);
    text('fieldError', '');
    for (const id of ['password', 'repeat']) el(id).removeAttribute('aria-invalid');
  }
  function fieldError(id, value) {
    text('fieldError', value);
    el(id).closest('label').after(el('fieldError'));
    show('fieldError', true);
    el(id).setAttribute('aria-invalid', 'true');
    land = id;
  }
  const secrets = ['code', 'password', 'repeat'];
  function reveal(visible) {
    for (const id of secrets) el(id).type = visible ? 'text' : 'password';
    const code = !el('codeRow').hidden;
    const pass = !el('passRow').hidden;
    text('reveal', (visible ? 'Hide ' : 'Show ') + [code && 'code', pass && 'passphrase'].filter(Boolean).join(' and '));
  }
  el('reveal').onclick = () => reveal(el('password').type === 'password');
  function activity() {
    if (ended) return;
    if ((guest || stopQuick) && expires && Date.now() >= expires) { lock(); return; }
    clearTimeout(timer);
    if (access && !el('localPass').value && el('previewCopy').hidden) return;
    if (request) return;
    if (clip || book || guest || pair || recovery || el('backupPass').value || el('password').value || el('repeat').value || el('code').value) {
      expires = Date.now() + 120000;
      timer = setTimeout(lock, 120000);
      if (guest && Date.now() - touched > 1000) {
        touched = Date.now();
        guest.touch();
      }
    }
  }

  async function run(fn, progress = '') {
    if (ended || busy) return;
    busy = true;
    const focused = document.activeElement;
    const controls = Array.from(document.querySelectorAll('button:not(#lock,.always),input,select,textarea'));
    controls.forEach(field => { field.disabled = true; });
    message(progress);
    try { await fn(); }
    catch (error) {
      if (ended) return;
      if (book) render(el('thread').value);
      if (error.field) { message(''); fieldError(error.field, error.message); return; }
      message(error instanceof PilotError ? error.message : 'Couldn’t finish. Check browser storage and reopen the notebook.', true);
    } finally {
      if (!ended) {
        busy = false;
        controls.forEach(field => { field.disabled = false; });
        // Disabling the controls dropped the keyboard focus. Put it where
        // the next step is, unless an error needs to be read first.
        if (!el('status').classList.contains('error')) {
          if (restoring && recovery) el('applyBackup').focus();
          else if (land) { el(land).focus(); if (secrets.includes(land)) el(land).select(); }
          else if (document.activeElement === document.body && focused?.checkVisibility()) focused.focus();
        }
        land = undefined;
        activity();
        refresh();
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
    for (const { data } of notes) {
      for (const block of data.blocks) {
        const p = document.createElement('p');
        if (block.kind === 'link') {
          const a = document.createElement('a');
          a.textContent = block.title || block.url;
          a.href = cleanLink(block.url);
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          p.append(a);
        } else if (block.kind === 'local') p.textContent = (block.reason === 'photo' ? 'Photo' : 'Private link') + ' on the original device';
        else if (block.kind === 'text') p.textContent = block.markdown;
        else if (block.kind === 'checklist') p.textContent = block.items
          .map(row => (row.checked ? '✓ ' : '○ ') + row.text).join('\n');
        else p.textContent = 'Open on your phone for this block.';
        area.append(p);
      }
    }
    if (!notes.length) area.append('No note text in this thread.');
    show('reader', true);
    area.focus();
  }

  function destinations(records) {
    const recent = new Map();
    for (const record of records) {
      const id = record.entity === 'entry' ? record.data.threadId : record.data.id;
      recent.set(id, Math.max(recent.get(id) || 0, record.data.updatedAt));
    }
    return records.filter(r => r.entity === 'thread').map(r => r.data)
      .sort((a,b) => recent.get(b.id) - recent.get(a.id));
  }
  function options(threads, selected) {
    const destination = el('thread');
    destination.replaceChildren(new Option('New thread', ''));
    for (const thread of threads) destination.add(new Option(thread.title, thread.id));
    choose(selected);
    return destination;
  }
  function choose(id = '') {
    const destination = el('thread');
    const found = [...destination.options].some(option => option.value === id);
    destination.value = found ? id : '';
    destination.onchange();
    return found;
  }
  // Start afresh after a save. Two unrelated notes must not share a thread
  // unless the person asks for that.
  function offerMore(id) {
    const option = [...el('thread').options].find(o => o.value === id);
    show('again', !!option);
    if (!option) return;
    text('again', 'Add another note to “' + option.text + '”');
    el('again').onclick = () => {
      choose(id);
      show('again', false);
      keepDraft();
      el('note').focus();
    };
  }
  function render(selected = '') {
    if (ended) return;
    const view = book.view();
    const { records, waiting } = view;
    const threads = destinations(records);
    const destination = options(threads, selected);
    const items = reviews(view);
    const flags = items.length;
    show('send', book.pending > 0);
    if (!driveReady || (book.pending && !grant && !access)) el('files').open = true;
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
            queued();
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
    show('recent', true);
    const places = book.locations(records);
    const place = id => waiting.length || flags ? 'check' : places.get(id);
    const count = (items, label, key) => {
      const select = el(key);
      const old = select.value;
      select.replaceChildren(new Option(label, ''));
      for (const [id, name] of items) {
        const n = threads.filter(t => (key === 'filterCategory' ? t.category : place(t.id)) === id).length;
        if (n || key === 'filterCategory') select.add(new Option(name + ' · ' + n, id));
      }
      if ([...select.options].some(o => o.value === old)) select.value = old;
    };
    count(CATEGORIES.map(key => [key, capital(key)]), 'All categories', 'filterCategory');
    count(Object.entries(storage), 'All storage', 'filterPlace');
    text('scope', book.paired ? 'Device + Drive means both have the latest synced text.' :
      'Device only · These notes stay in this browser.');
    text('switch', book.paired ? 'Lock & open device-only notes' : 'Lock & open phone sync');
    const content = new Map();
    if (library) for (const { entity, data } of records) {
      const id = entity === 'entry' ? data.threadId : data.id;
      const body = entity === 'entry' ? data.blocks.map(b => b.markdown || b.url || b.items?.map(i => i.text).join(' ') || '').join(' ')
        : [data.title, data.category, ...data.tags, data.nextStep, data.whereLeftOff].join(' ');
      content.set(id, (content.get(id) || '') + ' ' + body.toLowerCase());
    }
    function list() {
      if (ended) return;
      const category = el('filterCategory').value;
      const source = el('filterPlace').value;
      const query = el('search').value.trim().toLowerCase();
      const matches = library ? threads.filter(t => (!category || category === t.category) &&
        (!source || place(t.id) === source) && content.get(t.id).includes(query)) : threads.slice(0, 3);
      show('reader', false);
      show('filing', false);
      text('reader', '');
      text('listTitle', library ? matches.length + (matches.length === 1 ? ' thread' : ' threads') : 'Recent');
      show('empty', !matches.length);
      if (!threads.length) text('empty', 'Your first note or link will appear here.');
      else text('empty', 'No matches. Try another category or search.');
      el('threads').replaceChildren();
      for (const thread of matches) {
        const row = document.createElement('div');
        const button = document.createElement('button');
        const name = document.createElement('span');
        name.textContent = thread.title;
        name.dir = 'auto';
        button.append(name);
        const meta = document.createElement('div');
        meta.className = 'meta';
        const tag = document.createElement('span');
        tag.textContent = capital(thread.category);
        const badge = document.createElement('span');
        badge.className = place(thread.id);
        badge.textContent = storage[badge.className];
        meta.id = 'meta-' + el('threads').childElementCount;
        button.setAttribute('aria-describedby', meta.id);
        meta.append(tag, badge);
        row.append(button, meta);
        button.onclick = () => {
          if (busy) return;
          reader(thread, records);
          show('filing', true);
          el('move').value = thread.category;
          el('file').onclick = () => run(async () => {
            const value = el('move').value;
            await book.categorize(thread.id, value);
            el('filterCategory').value = '';
            el('filterPlace').value = '';
            render(destination.value);
            message('Filed in ' + capital(value) + '. ' + (book.paired ? 'Saved here.' : 'Device only.'));
            queued();
            if (stopQuick && grant) await exchange(grant);
          });
          el('append').onclick = () => {
            choose(thread.id);
            workspace(false);
            keepDraft();
            el('note').focus();
          };
        };
        el('threads').append(row);
      }
    }
    el('search').oninput = el('filterPlace').onchange = el('filterCategory').onchange = list;
    list();
  }

  function workspace(browse) {
    library = browse;
    show('again', false);
    show('views', !restoring);
    show('capture', !library && !restoring);
    show('filters', library);
    show('seeAll', !library);
    show('switch', library && !tab);
    el('browse').setAttribute('aria-pressed', String(library));
    el('write').setAttribute('aria-pressed', String(!library));
    if (!tab) text('deskTitle', library ? 'Library' : 'Capture');
    render(el('thread').value);
  }
  el('browse').onclick = el('seeAll').onclick = () => { workspace(true); el('search').focus(); };
  el('write').onclick = () => { workspace(false); el('note').focus(); };
  el('switch').onclick = () => {
    const target = book.paired ? '#device' : '#phone';
    if (clipped && hasDraft() && !window.confirm('Discard this unsaved note and lock?')) return;
    if (access) return askForget(target);
    location.hash = target;
    lock();
  };
  function hasDraft() {
    return ['title', 'note', 'url'].some(id => el(id).value.trim());
  }
  async function opened(next) {
    if (ended) { next.close(); return; }
    book = next;
    pair = undefined;
    drafts = draftStore(next.unlockKey, (next.paired ? 'paired' : 'local') + (tab ? '/tab' : ''));
    el('access').reset();
    clearFieldError();
    show('gate', false);
    show('modes', false);
    show('restoreTab', false);
    show('restore', false);
    show('backup', !book.paired);
    show('desk', true);
    text('lock', 'Lock');
    text('footer', 'Test notes only · Locks on close or after 2 minutes idle');
    text('deskTitle', restoring ? 'Local notebook' : tab ? 'Phone sync' : 'Capture');
    if (!tab && book.paired) el('shortcut').append(el('transfer'));
    show('tools', book.paired && tab);
    if (book.paired && tab) void configured('local').then(ok => { if (!ended) show('bring', ok); }).catch(() => {});
    accessUI();
    if (access) void api.storage.session.get(['state', 'repeatSave']).then(({ state, repeatSave }) => {
      if (ended || !book || !access) return;
      accessUI(state);
      if (repeatSave === access.id) {
        void api.storage.session.remove('repeatSave');
        message('Already saved recently. No second copy was added.');
      }
    });
    quickHelp();
    el('recent').before(el('status'), el('again'));
    show('transfer', book.paired && (!tab || driveReady));
    show('files', book.paired && tab);
    show('capture', !tab);
    show('grab', canRead && !tab && !clipId);
    show('lock', !access);
    text('transfer', tab ? 'Sync now' : 'Open sync tab');
    workspace(tab);
    message('');
    if (clip) {
      for (const key of ['note', 'title', 'url']) el(key).value = clip[key];
      clip = undefined;
      message('Check the destination before saving. Link parameters were removed.');
    } else if (!clipped) {
      const draft = await drafts.load();
      if (ended) return;
      resume(draft);
    }
    if (!library && !restoring) land = 'note';
  }

  function quickHelp() {
    el('quickToggle').setAttribute('aria-pressed', String(!!stopQuick));
    text('quickToggle', stopQuick ? 'Turn off Quick capture' : 'Turn on Quick capture');
    text('quickHelp', 'Temporary access while this tab stays open. Anyone using this profile can see titles and save. ' +
      (driveReady ? grant ? 'Drive connected. ' : 'Sync once for automatic sends. ' : 'Use encrypted files for phone updates. ') +
      'Locks after 2 minutes idle.');
  }

  async function exchange(session) {
    const before = session.usage;
    grant = session;
    try {
      await book.sync(session);
      if (access) {
        await cacheGrant(access.id, verifiedGrant(session));
        void wake('verified');
      }
      if (ended) return;
      render(el('thread').value);
      quickHelp();
      message('Drive exchange verified. ' + (session.usage.requests - before.requests) + ' Drive requests · ' +
        (session.usage.uploads - before.uploads) + ' upload attempts. Android will check automatically if auto-sync is on.');
    } catch (error) {
      grant = undefined;
      quickHelp();
      session.close();
      throw error;
    }
  }

  el('quickToggle').onclick = () => run(async () => {
    if (stopQuick) {
      stopQuick();
      grant?.close();
      stopQuick = grant = undefined;
    } else {
      const stop = await hostQuick({
        current() {
          if (ended) return false;
          if (Date.now() >= expires) { lock(); return false; }
          return !!stopQuick;
        },
        touch: activity, lock,
        async browse() {
          if (busy) return;
          workspace(true);
          const { tabs } = globalThis.browser ?? globalThis.chrome;
          const current = await tabs.getCurrent();
          if (current) await tabs.update(current.id, { active: true });
        },
        list: () => ({
          threads: destinations(book.view().records).map(({ id, title }) => ({ id, title })),
          automatic: !!grant,
        }),
        async save(input) {
          if (busy) throw new PilotError('Phone sync is busy. Keep this popup open and retry in a moment.');
          busy = true;
          let result;
          try { result = await book.save(input); }
          finally { busy = false; }
          if (!ended && !result.duplicate) {
            render(el('thread').value);
            if (grant) void run(() => exchange(grant), 'Saved here. Syncing…');
            else message('Saved here. Sync to send your changes.');
          }
          return result;
        },
      });
      if (ended) { stop(); return; }
      stopQuick = stop;
      message(grant ? 'Ready. Toolbar saves will sync to Drive.' :
        driveReady ? 'Ready for toolbar saves. Choose Sync now to also send each save to Drive.' : 'Ready for toolbar saves.');
    }
    quickHelp();
    accessUI();
  });

  function quickForm({ threads, automatic, draft }) {
    options(threads);
    show('desk', true);
    show('capture', true);
    show('grab', canRead);
    show('lock', true);
    text('deskTitle', 'Quick capture');
    show('showLibrary', true);
    el('showLibrary').onclick = () => guest.browse();
    text('summary', automatic ? 'Saves here first, then syncs to Drive.' : 'Saves here. Send changes in the Phone sync tab.');
    text('save', automatic ? 'Save and sync' : 'Save on this device');
    text('footer', 'Close the Phone sync tab or lock to end Quick capture.');
    resume(draft);
    land = 'note';
  }

  async function gate(target, first = false) {
    mode = target;
    pair = undefined;
    el('access').reset();
    clearFieldError();
    exists = await configured(mode);
    if (ended) return;
    const paired = target === 'paired';
    phoneOnly = paired && exists && await needsPhone();
    const invite = !tab && !paired && driveReady && !clipId && !await configured('paired');
    const welcome = first && invite && available && !exists;
    show('welcome', welcome);
    text('local', welcome ? 'Start a device-only notebook' : 'Device only');
    if (welcome) el('local').before(el('drive'));
    else el('drive').before(el('local'));
    text('drive', invite ? 'Pair my phone' : 'Phone sync');
    el('drive').classList.toggle('invite', invite);
    const needConnection = (!exists || phoneOnly) && paired;
    show('rememberRow', tab && needConnection && driveReady && available);
    show('passRow', !phoneOnly);
    el('password').required = !phoneOnly;
    for (const id of ['local', 'drive']) el(id).setAttribute('aria-pressed', String((id === 'drive') === paired));
    if (welcome) for (const id of ['local', 'drive']) el(id).removeAttribute('aria-pressed');
    show('gate', !welcome);
    show('access', !needConnection);
    show('modes', !tab);
    show('startQuick', !tab && !clipId && paired && exists && !phoneOnly && supported);
    show('restoreTab', !tab && !exists && !paired);
    show('connect', needConnection && (!tab || driveReady));
    text('connect', tab ? 'Choose Google account' : 'Open pairing tab');
    show('byFile', needConnection && tab && !phoneOnly);
    el('byFile').open = !driveReady;
    show('codeRow', false);
    show('repeatRow', !exists);
    text('heading', exists ? (paired ? 'Unlock phone sync' : 'Unlock your notebook') : paired ? 'Pair your phone' : 'Start a local notebook');
    text('intro', exists ? 'Use your browser passphrase. You can save offline.' :
      paired ? 'Set up Sync Lab on Android first. Your local notebook stays separate.' :
      'Use 12 or more characters. Keep your passphrase safe. Clearing browser data deletes local notes.');
    if (needConnection && driveReady) {
      text('heading', phoneOnly ? 'Unlock with your phone' : 'Pair your phone');
      text('intro', tab ? 'Choose the Google account you use for Mnemo on Android. Then scan the QR with your phone.' :
        'Open a tab to scan a QR with Mnemo on Android.');
    }
    text('enter', exists ? 'Unlock' : 'Create notebook');
    reveal(false);
    if (!welcome && !needConnection) land = 'password';
    message(clip ? 'Unlock to review your right-click capture.' : clipId ? 'That preview expired. Right-click again.' : '');
  }

  function stopScan() {
    clearTimeout(pollTimer);
    clearInterval(clock);
    request?.cancel();
    request = undefined;
    el('qr').width = 0;
    text('number', '');
    show('scan', false);
  }

  async function receive(next) {
    if (ended) { next.close(); return; }
    stopScan();
    await opened(next);
    if (remember) {
      await enableTrust();
    } else {
      const session = pairingGrant;
      pairingGrant = undefined;
      await exchange(session);
      message('Phone connected. This session locks after two minutes idle. Scan again to reopen.');
    }
  }

  async function startScan() {
    message('Creating your private QR…');
    show('rememberRow', false);
    show('connect', false);
    show('byFile', false);
    show('lock', true);
    show('scan', true);
    text('lock', 'Cancel');
    text('footer', 'Test notes only · Keep this QR private');
    show('refreshQR', false);
    show('qr', false);
    show('compare', false);
    text('remaining', '');
    text('heading', 'Scan with Mnemo');
    text('intro', 'On Android, open Settings → Sync & devices → Pair browser. Scan here and approve only if the numbers match.');
    try {
      if (!globalThis.MnemoQR) await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'qr.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
      const link = await pair.request();
      if (ended) return;
      globalThis.MnemoQR.draw(el('qr'), link.raw);
      request = link;
      show('qr', true);
      show('compare', true);
      text('number', link.number);
      message('');
      function retry(reason) {
        stopScan();
        show('scan', true);
        show('qr', false);
        show('compare', false);
        show('refreshQR', true);
        text('remaining', reason);
        activity();
      }
      function tick() {
        const left = Math.ceil((link.expires - Date.now()) / 1000);
        if (left <= 0) return retry('QR expired.');
        text('remaining', 'Waiting for approval · ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
      }
      async function poll() {
        if (request !== link || ended) return;
        try {
          const next = await link.poll();
          if (request !== link || ended) { next?.close(); return; }
          if (next) return void run(() => receive(next), 'Opening notebook…');
          pollTimer = setTimeout(poll, 4000);
        } catch (error) {
          if (request === link) retry(error instanceof PilotError ? error.message : 'Could not check approval. Try again.');
        }
      }
      tick();
      clock = setInterval(tick, 1000);
      pollTimer = setTimeout(poll, 4000);
    } catch {
      show('refreshQR', true);
      throw new PilotError('QR unavailable. Try again or use your recovery code.');
    }
  }
  el('refreshQR').onclick = () => run(startScan);
  el('useCode').onclick = () => run(async () => {
    stopScan();
    text('footer', 'Test notes only · Keep your recovery code private');
    text('heading', phoneOnly ? 'Unlock with recovery code' : 'Pair with recovery code');
    beginPairing(pair.label);
  });

  function beginPairing(label) {
    show('rememberRow', false);
    text('intro', label + ' · Enter your Android recovery code and set a browser passphrase of at least 12 characters.');
    if (phoneOnly) text('intro', label + ' · Enter your Android recovery code to unlock this notebook.');
    show('byFile', false);
    show('changeFile', !!pair.file);
    show('connect', false);
    show('codeRow', true);
    show('access', true);
    text('enter', 'Pair this browser');
    reveal(false);
    land = 'code';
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
    pairingGrant?.close();
    pairingGrant = await connect();
    if (ended) { pairingGrant.close(); return; }
    try { pair = await pairing(pairingGrant); }
    catch (error) {
      pairingGrant?.close();
      pairingGrant = undefined;
      throw error;
    }
    if (ended) return;
    remember = available && el('remember').checked;
    await startScan();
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
        queued();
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
    await opened(restored);
    message('Restored in this browser. Open the toolbar popup to capture more.');
  });

  el('access').onsubmit = event => {
    event.preventDefault();
    const password = el('password').value;
    const code = el('code').value;
    const repeat = el('repeat').value;
    // Keep what was typed, so one mistake does not mean starting over. An
    // unmasked field could be remembered by the browser's own form history.
    clearFieldError();
    reveal(false);
    const fail = (field, value) => { throw Object.assign(new PilotError(value), { field }); };
    void run(async () => {
      if (!exists && password.trim().length < 12) fail('password', 'Use a passphrase of at least 12 characters.');
      if (!exists && password !== repeat) fail('repeat', 'Passphrases don’t match. Try again.');
      if (phoneOnly) await receive(await pair.finish(code));
      else if (exists) await opened(await unlock(mode, password).catch(error => {
        if (/^Couldn’t unlock/.test(error.message)) error.field = 'password';
        throw error;
      }));
      else if (pair) {
        const next = await pair.finish(code, password);
        if (remember && !pair.file) await receive(next);
        else await opened(next);
      }
      else if (mode === 'local') await opened(await createLocal(password));
    }, 'Opening…');
  };
  function hidePreview() {
    el('localPass').value = '';
    text('source', '');
    text('target', '');
    el('copy').onclick = null;
    show('previewCopy', false);
    show('fromDevice', true);
  }
  el('bring').ontoggle = () => { if (!el('bring').open) hidePreview(); };
  el('fromDevice').onsubmit = event => {
    event.preventDefault();
    const pass = el('localPass').value;
    hidePreview();
    void run(async () => {
      const local = await unlock('local', pass);
      const { records } = local.view();
      local.close();
      if (ended || !el('bring').open) return;
      const threads = destinations(records);
      if (!threads.length) throw new PilotError('No device-only threads.');
      for (const t of threads) {
        const count = records.filter(r => r.entity === 'entry' && r.data.threadId === t.id).length;
        el('source').add(new Option(t.title + ' · ' + capital(t.category) + ' · ' + count + ' notes', t.id));
      }
      text('target', 'Account ending in ' + book.destination + '. This copy goes to Drive on the next sync. Later edits stay separate.');
      show('fromDevice', false);
      show('previewCopy', true);
      el('copy').onclick = () => run(async () => {
        const id = el('source').value;
        await book.copy(records.filter(r => (r.entity === 'thread' ? r.data.id : r.data.threadId) === id));
        if (ended) return;
        hidePreview();
        el('bring').open = false;
        for (const key of ['filterCategory', 'filterPlace', 'search']) el(key).value = '';
        workspace(true);
        message('Copied here. Waiting for sync.');
        queued();
        if (stopQuick && grant) await exchange(grant);
      });
    });
  };
  el('startQuick').onclick = () => run(() => openSync());
  el('thread').onchange = () => {
    const fresh = !el('thread').value;
    show('titleRow', fresh);
    show('categoryRow', fresh);
  };
  el('note').onkeydown = event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      el('capture').requestSubmit();
    }
  };
  el('transfer').onclick = () => run(async () => {
    if (!tab) { await openSync(); return; }
    const session = grant ?? pairingGrant ?? await connect();
    pairingGrant = undefined;
    if (ended) session.close();
    else await exchange(session);
  }, 'Checking Drive…');
  el('local').onclick = () => run(() => gate('local'));
  el('drive').onclick = () => run(() => el('drive').classList.contains('invite') ? openSync() : gate('paired'));
  el('lock').onclick = () => {
    if (guest) return guest.lock();
    lock();
  };
  for (const id of ['quote', 'link']) el(id).onclick = () => run(async () => {
    const page = await readPage(id === 'quote');
    const note = el('note');
    const value = [note.value, page.note].filter(Boolean).join('\n\n');
    if (value.length > 8192) throw new PilotError('Shorten your note or selection.');
    resetCopy();
    note.value = value;
    if (!el('title').value) el('title').value = page.title;
    el('url').value = page.url;
    keepDraft();
    message('Review the link before saving. Query and fragment removed.');
  });
  let copyOf;
  function resetCopy() {
    copyOf = undefined;
    show('saveCopy', false);
  }
  el('capture').addEventListener('input', () => { resetCopy(); keepDraft(); });
  el('capture').onsubmit = event => {
    event.preventDefault();
    const input = { category: el('category').value, parent: el('thread').value, title: el('title').value, note: el('note').value, url: el('url').value };
    void run(async () => {
      if (event.submitter === el('saveCopy')) input.copyOf = copyOf;
      resetCopy();
      show('again', false);
      const result = await (guest ?? book).save(input);
      if (ended) return;
      if (result.duplicate) {
        copyOf = result.duplicate;
        show('saveCopy', true);
        message('Already saved in the last 5 minutes. No second copy was added.');
        return;
      }
      el('capture').reset();
      if (guest) {
        quickForm(result);
        offerMore(result.selected);
        keepDraft();
        message(result.automatic ? 'Saved here. Check Phone sync for delivery.' : 'Saved here. Open sync to send it.');
        return;
      }
      render();
      offerMore(result.selected);
      land = 'note';
      message(book.paired ? 'Saved here. Open sync to send it.' : 'Saved in this browser.');
      keepDraft();
      queued();
      if (stopQuick && grant) await exchange(grant);
    }, 'Saving…');
  };
  for (const name of ['keydown', 'pointerdown', 'input']) document.addEventListener(name, activity, { passive: true });
  window.addEventListener('pagehide', clear);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  void run(async () => {
    if (available && !restoring) {
      if (clipId) {
        clip = await api.runtime.sendMessage({ type: 'clip', id: clipId });
        clipped = !!clip;
        history.replaceState(null, '', location.pathname);
      }
      const saved = await trust().catch(() => null);
      if (saved && (!tab || saved.mode === 'paired') &&
          !(location.hash === '#device' && saved.mode !== 'local') &&
          !(location.hash === '#phone' && saved.mode !== 'paired')) {
        try {
          const next = await unlock(saved.mode, saved.key);
          if ((await trust())?.id !== saved.id) { next.close(); return lock(); }
          access = saved;
          mode = saved.mode;
          await opened(next);
          void wake('seen');
          return;
        } catch {
          await gate(saved.mode);
          message(phoneOnly ? 'Approve with your phone to reopen.' : 'Could not open automatically. Unlock with your browser passphrase.', true);
          return;
        }
      }
    }
    if (location.hash === '#device') return gate('local');
    if (location.hash === '#phone') return gate('paired');
    if (!tab && await configured('paired')) {
      if (!clipId) guest = await joinQuick(lock);
      if (ended) { guest?.close(); return; }
      if (guest) return quickForm(guest.initial);
      return gate('paired');
    }
    if (!restoring) return gate(tab ? 'paired' : 'local', true);
    if (await configured('local')) throw new PilotError('A local notebook already exists. Use a fresh browser profile.');
    show('restore', true);
    show('lock', true);
  });
}
