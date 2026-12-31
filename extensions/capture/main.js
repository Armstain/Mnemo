import { CATEGORIES } from '../../types/mnemo';
import { DriveUnreachable, PilotError } from '../../packages/sync-core/drive-provider';
import { reviews } from '../../packages/sync-core/review';
import { transferLimit } from '../../packages/sync-core/transfer';
import { backupLimit, previewBackup, pairFile, cleanLink, configured, needsNothing, needsPhone, createLocal, pairing, unlock } from './notebook';
import { draftStore } from './draft';
import { api, available, cacheGrant, changes, dropOwn, ownKey, ownReady, remembered, trust, wake } from './trust';
import { verifiedGrant, canRead, connect, driveReady, openSync, readPage } from './platform';
import { blocks } from './rich';
import { smartTitle } from './smart';
import { ago, date, icon, make, moment, plain, ring } from './look';
import { hostQuick, joinQuick, supported } from './quick';

export function start() {
  const el = id => document.getElementById(id);
  const show = (id, visible) => { el(id).hidden = !visible; };
  const text = (id, value) => { el(id).textContent = value; };
  const restoring = location.hash === '#restore';
  const tab = location.hash === '#sync' || restoring;
  // A full page keeps the list beside the open note. The sync tab is one too.
  const wide = tab || location.hash === '#app';
  document.body.classList.toggle('tab', wide);
  let mode = 'local';
  let library = wide;
  const storage = { local: 'Only in this browser', waiting: 'Waiting to sync', drive: 'Synced', partial: 'Photos stay on your phone', check: 'Check sync' };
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
  let page, opener, onlyHere, syncState, editing, linking, onlyLinks, naming;
  let starting = false;
  let expires = 0;
  let touched = 0;

  const clipId = location.hash.startsWith('#clip-') && location.hash.slice(6);
  let clip, access, refreshing, stale;
  const autoDrive = () => !!(access && book?.paired && driveReady);
  const states = ['synced', 'waiting', 'reconnect', 'local', 'clip-error'];
  const syncing = 'Saved here. Syncing…';
  const many = (n, one, more = one + 's') => n + ' ' + (n === 1 ? one : more);

  function accessUI(state) {
    const paired = book.paired;
    const automatic = paired && driveReady;
    show('trustPanel', available && !access && !stopQuick);
    show('quickPanel', paired && tab && supported && !access);
    text('trustLabel', automatic ? 'Sync automatically' : 'Remember this browser');
    text('trustInfo', 'Anyone using this profile can open this notebook, even after a restart. Right-click saves go straight to ' +
      (paired ? 'your synced notebook.' : 'this browser’s notebook.') + (automatic ? ' Mnemo syncs after saves and every 30 minutes.' : '') +
      ' You can forget this browser at any time.');
    text('enableTrust', automatic ? 'Remember browser & sync' : 'Remember this browser');
    show('lock', !access);
    show('remembered', !!access && !access.own);
    show('protect', !!access?.own);
    show('filePassRow', !!access?.own);
    text('backupText', 'Keep a copy of this notebook. To restore it in another browser, you’ll need ' +
      (access?.own ? 'the passphrase you choose here.' : 'this browser passphrase.'));
    if (!access) return;
    if (states.includes(state)) syncState = state;
    text('footer', 'Test notes only');
    statusUI();
  }
  // One short answer to "is it safe?". The popup adds what to do about it.
  function statusUI() {
    const view = book.view();
    const flags = reviews(view).length;
    const n = book.pending;
    let label = 'Synced', tone = 'synced', notice = '', go = 'Open sync';
    if (!book.paired) { label = 'Only in this browser'; tone = 'local'; }
    else if (flags) { label = many(flags, 'change') + ' to review'; tone = 'check'; notice = 'Some changes need your choice.'; go = 'Review'; }
    else if (view.waiting.length) { label = 'Updates missing'; tone = 'check'; notice = 'Some updates have not arrived yet.'; }
    else if (access && syncState === 'reconnect') { label = 'Sign in again'; tone = 'check'; notice = 'Google needs you to sign in again.'; go = 'Reconnect'; }
    else if (n) { label = many(n, 'change') + ' waiting'; tone = 'waiting'; if (!autoDrive()) notice = many(n, 'change') + ' waiting to sync.'; }
    if (syncState === 'clip-error') { notice = 'Couldn’t save that selection or link. Try a shorter selection or a public page.'; go = ''; }
    text('summary', label);
    el('summary').className = tone;
    show('summary', book.paired && (tab || !notice));
    // After pairing, the notes that were here before are in the other notebook.
    if (tab && onlyHere) { notice = onlyHere + (onlyHere.startsWith('1 ') ? ' is' : ' are') + ' only in this browser.'; go = 'Copy to my phone'; }
    show('notice', !!notice && (!tab || !!onlyHere));
    show('noticeNot', tab && !!onlyHere);
    text('noticeText', notice);
    text('noticeGo', go);
    show('noticeGo', !!go);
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
    message(autoDrive() ? 'Syncing automatically. You can close this tab.' : 'This browser will remember your notebook.');
    void wake('enabled');
  }
  function refresh() {
    if (ended || busy || editing || !access || !book || refreshing || !stale) return;
    stale = false;
    refreshing = true;
    const old = book;
    const target = access;
    void unlock(target.mode, target.key).then(next => {
      if (busy || editing || ended || access !== target || book !== old || old.revision >= next.revision) {
        if (busy || editing) stale = true;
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
    if (el('status').textContent === syncing && event.data !== 'edited') {
      message(event.data === 'synced' ? 'Saved and synced.' : event.data === 'waiting' ? syncing : '');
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
      message(syncing);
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
    clearTimeout(naming);
    el('title').placeholder = 'Title';
    for (const id of ['choices', 'readerTitle', 'readerHead', 'readerBody', 'threads', 'thumb', 'thread', 'intro', 'summary', 'status', 'again', 'forgetText']) text(id, '');
    for (const id of ['filterCategory', 'filterPlace', 'noticeText', 'listTitle']) text(id, '');
    el('search').oninput = el('filterPlace').onchange = el('filterCategory').onchange = null;
    editing = el('append').onclick = el('edit').onclick = el('threadForm').onsubmit = null;
    show('menu', false);
    show('desk', false);
    show('gate', false);
  }
  function lock() {
    clear();
    location.reload();
  }

  // Forgetting can mean scanning with the phone again, so always ask first.
  async function askForget(next = '') {
    leaving = next;
    const phone = book.paired && await needsPhone().catch(() => false);
    if (ended) return;
    text('forgetText', 'Forget this browser? You’ll need your ' + (phone ? 'phone or recovery code' : 'browser passphrase') +
      ' to open this notebook again. Your notes stay here, encrypted.');
    menu(true);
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
    const draft = hasDraft() || editing ? { parent: el('thread').value, category: el('category').value,
      title: el('title').value, note: el('note').value, url: el('url').value, edit: editing ?? undefined } : undefined;
    if (guest) guest.draft(draft);
    else drafts?.keep(draft);
  }
  function resume(draft) {
    if (!draft || hasDraft()) return;
    for (const key of ['category', 'title', 'note', 'url']) el(key).value = draft[key];
    const found = choose(draft.parent);
    const { edit } = draft;
    if (edit) {
      opener = edit.thread;
      render(el('thread').value);
      const note = [...el('readerBody').children].find(n => n.dataset.id === edit.entry);
      if (opener && note) { note.edit(edit.texts); message('Your unsaved edit is back.'); return; }
    }
    if (hasDraft()) message(found ? 'Your unsaved note is back.' :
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
      if (book && !editing && el('threadForm').hidden) render(el('thread').value);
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

  function anchor(address, label) {
    const a = make('a', label);
    a.href = cleanLink(address);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  // Only these elements, only text inside them. Links pass the same check as
  // the ones people save.
  function rich(markdown) {
    return blocks(markdown).map(({ kind, spans, mark, depth }) => {
      const node = make({ heading: 'h3', quote: 'blockquote', code: 'pre', rule: 'hr' }[kind] ?? 'p', '', kind === 'item' ? 'item' : '');
      node.dir = 'auto';
      if (mark) {
        node.append(make('span', mark + ' '));
        node.style.marginInlineStart = depth * 16 + 'px';
      }
      for (const span of spans) {
        let part = document.createTextNode(span.text);
        for (const [key, tag] of [['code', 'code'], ['bold', 'strong'], ['italic', 'em'], ['strike', 's']]) {
          if (span[key]) { const wrap = make(tag); wrap.append(part); part = wrap; }
        }
        if (span.href) try {
          const a = anchor(span.href, '');
          a.append(part);
          part = a;
        } catch { /* Shown as written. */ }
        node.append(part);
      }
      return node;
    });
  }
  const host = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
  function linkCard(url, title) {
    const a = anchor(url, '');
    a.className = 'card link';
    const words = make('span');
    const name = make('b', title || host(url));
    name.dir = 'auto';
    words.append(name, make('span', title ? host(url) : url.replace(/^https?:\/\//, '')));
    a.append(make('span', (title || host(url)).trim()[0]?.toUpperCase(), 'thumb'), words);
    a.firstChild.ariaHidden = 'true';
    return a;
  }
  // The first press asks, the second deletes. Moving away takes it back.
  function twice(button, question, action) {
    const label = button.textContent;
    let sure = false;
    button.onclick = () => {
      if (sure) return action();
      sure = true;
      button.textContent = question;
    };
    button.onblur = () => { sure = false; button.textContent = label; };
  }
  function change(make, done, then) {
    return run(async () => {
      const changed = await book.change(make);
      if (ended) return;
      editing = undefined;
      show('threadForm', false);
      keepDraft();
      render(el('thread').value);
      then?.();
      if (!changed) return;
      message(done);
      queued();
      if (stopQuick && grant) await exchange(grant);
    });
  }
  const everywhere = () => book.paired ? ' Your other devices follow on the next sync.' : '';
  function noteView(data, thread) {
    const note = make('div', '', 'entry');
    note.dataset.id = data.id;
    const source = data.source === 'voice' ? 'Voice' : data.source === 'share' ? 'Saved' : 'Typed';
    const head = make('div', '', 'row');
    const button = make('button', 'Edit', 'text');
    button.setAttribute('aria-label', 'Edit note, ' + moment(data.createdAt));
    const time = make('time', source + ' · ' + moment(data.createdAt));
    head.append(icon(data.source, 15), time, button);
    note.append(head);
    const body = make('div', '', data.source === 'voice' ? 'said voice' : 'said');
    for (const block of data.blocks) {
      if (block.kind === 'link') body.append(linkCard(block.url, block.title));
      else if (block.kind === 'text') {
        // The heading of a list is often the thread's own title, right above.
        if (block.markdown !== thread.title || data.blocks.length === 1) body.append(...rich(block.markdown));
      }
      else if (block.kind === 'checklist') body.append(...block.items.map(item => {
        const row = make('label', '', 'check');
        const box = make('input');
        box.type = 'checkbox';
        box.checked = item.checked;
        box.onchange = () => {
          const checked = box.checked;
          void change((edits, view, now) => edits.tick(view, data.id, block.id, item.id, checked, now),
            checked ? 'Done.' : 'Not done yet.', () => {
              // The list was drawn again. Keep the keyboard on the same item.
              [...el('readerBody').querySelectorAll('input')].find(b => b.dataset.id === item.id)?.focus();
            }).then(() => { if (box.isConnected) box.checked = item.checked; });
        };
        box.dataset.id = item.id;
        const words = make('span', item.text);
        words.dir = 'auto';
        row.append(box, words);
        return row;
      }));
      else body.append(make('p', block.kind === 'local' ? (block.reason === 'photo' ? 'Photo' : 'Private link') + ' on the original device'
        : 'Open on your phone to see this part.', 'away'));
    }
    note.append(body);
    note.edit = texts => {
      if (editing) return;
      editing = { thread: thread.id, entry: data.id, texts: texts ??
        Object.fromEntries(data.blocks.filter(b => b.kind === 'text').map(b => [b.id, { from: b.markdown, to: b.markdown }])) };
      const form = make('form', '', 'card');
      const fields = Object.values(editing.texts).map(value => {
        const field = make('textarea');
        field.value = value.to;
        field.dir = 'auto';
        field.maxLength = Math.max(8192, value.from.length);
        field.rows = Math.min(12, Math.max(4, value.from.split('\n').length + 1));
        field.setAttribute('aria-label', 'Note');
        field.oninput = () => { value.to = field.value; keepDraft(); };
        field.onkeydown = event => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
            event.preventDefault();
            form.requestSubmit();
          }
        };
        return field;
      });
      if (!fields.length) form.append(make('p', 'This note has no text to change.'));
      const row = make('div', '', 'row');
      const save = make('button', 'Save changes', 'primary');
      const cancel = make('button', 'Cancel');
      const remove = make('button', 'Delete note', 'text danger');
      cancel.type = remove.type = 'button';
      cancel.onclick = stopEditing;
      if (fields.length) row.append(save);
      row.append(cancel);
      form.append(...fields, row, remove);
      form.onsubmit = event => {
        event.preventDefault();
        const { texts } = editing;
        void change((edits, view, now) => edits.editEntry(view, data.id, texts, now), 'Changes saved.', refocus);
      };
      const refocus = () => el('readerTitle').focus();
      twice(remove, 'Delete this note for good?', () =>
        void change((edits, view) => edits.removeEntry(view, data.id), 'Note deleted.' + everywhere(), refocus));
      body.hidden = button.hidden = true;
      note.append(form);
      (fields[0] ?? cancel).focus();
      keepDraft();
    };
    button.onclick = () => { if (!busy) note.edit(); };
    return note;
  }
  function stopEditing() {
    if (!editing) return;
    const id = editing.entry;
    editing = undefined;
    keepDraft();
    render(el('thread').value);
    [...el('readerBody').children].find(n => n.dataset.id === id)?.querySelector('button')?.focus();
    refresh();
  }
  function reader(thread, records) {
    const area = el('readerBody');
    area.replaceChildren();
    text('readerTitle', thread.title);
    const notes = records.filter(r => r.entity === 'entry' && r.data.threadId === thread.id)
      .sort((a,b) => b.data.createdAt - a.data.createdAt);
    const facts = make('div');
    const status = { paused: 'Paused', completed: 'Done', archived: 'Archived' }[thread.status];
    facts.append(make('b', capital(thread.category) + (status ? ' · ' + status : '')),
      make('span', many(notes.length, 'note') + ' · since ' + date(thread.createdAt)));
    el('readerHead').replaceChildren(ring(thread.category, touchedAt.get(thread.id), 46), facts);
    if (thread.nextStep && thread.nextStep !== thread.title) {
      const step = make('div', '', 'step');
      const words = make('p', thread.nextStep);
      words.dir = 'auto';
      words.prepend(make('b', 'Next step', 'eyebrow'));
      const arrow = make('span');
      arrow.append(icon('next'));
      step.append(arrow, words);
      area.append(step);
    }
    if (thread.whereLeftOff && thread.whereLeftOff !== thread.title) {
      const words = make('p', thread.whereLeftOff, 'left');
      words.dir = 'auto';
      words.prepend(make('b', 'Where you left off', 'eyebrow'));
      area.append(words);
    }
    for (const { data } of notes) area.append(noteView(data, thread));
    if (!notes.length) area.append(make('p', 'No notes in this thread yet.', 'away'));
    show('reader', true);
  }

  const touchedAt = new Map();
  function destinations(records) {
    const recent = touchedAt;
    recent.clear();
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
    options(threads, selected);
    const items = reviews(view);
    const flags = items.length;
    statusUI();
    show('send', book.pending > 0);
    if (!driveReady || (book.pending && !grant && !access)) el('files').open = true;
    show('return', book.pending > 0);
    show('reviews', tab && flags > 0);
    const panel = el('choices');
    panel.replaceChildren();
    if (tab) for (const item of items) {
      const card = document.createElement('article');
      card.className = 'card';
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
          if (busy || !window.confirm(choice.label + '? Your other devices get this on the next sync.')) return;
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
    count(CATEGORIES.map(key => [key, capital(key)]), 'Category', 'filterCategory');
    count(Object.entries(storage), 'Sync', 'filterPlace');
    // Nothing to choose between while every thread is in the same state.
    const mixed = el('filterPlace').options.length > 2;
    if (!mixed) el('filterPlace').value = '';
    show('filterPlace', mixed);
    text('switch', book.paired ? 'Lock & open browser-only notes' : access?.own ? 'Sync with my phone' : 'Lock & open phone sync');
    const content = new Map();
    const latest = new Map();
    const links = new Set();
    for (const { entity, data } of records) {
      if (entity === 'entry') {
        if (!(latest.get(data.threadId)?.createdAt >= data.createdAt)) latest.set(data.threadId, data);
        if (data.blocks.some(b => b.kind === 'link')) links.add(data.threadId);
      }
      if (!library) continue;
      const id = entity === 'entry' ? data.threadId : data.id;
      const body = entity === 'entry' ? data.blocks.map(b => [b.markdown, b.title, b.url, b.items?.map(i => i.text).join(' ')].filter(Boolean).join(' ')).join(' ')
        : [data.title, data.category, ...data.tags, data.nextStep, data.whereLeftOff].join(' ');
      content.set(id, (content.get(id) || '') + ' ' + body.toLowerCase());
    }
    // One line about a thread. Never its title again.
    function detail(thread) {
      if (!onlyLinks && thread.nextStep && thread.nextStep !== thread.title) return thread.nextStep;
      const parts = latest.get(thread.id)?.blocks ?? [];
      const link = parts.find(b => b.kind === 'link');
      if (onlyLinks && link) return host(link.url);
      const words = plain(parts.find(b => b.kind === 'text')?.markdown ?? '');
      const named = thread.title.replace(/…$/, '');
      const at = words.toLowerCase().indexOf(named.toLowerCase());
      const rest = at >= 0 && at < 40 ? words.slice(at + named.length).replace(/^[\s.,:;!?।…]+/, '') : words;
      if (rest) return rest;
      const list = parts.find(b => b.kind === 'checklist');
      return list ? list.items.filter(i => i.checked).length + ' of ' + list.items.length + ' done' :
        link && host(link.url) !== thread.title ? host(link.url) : '';
    }
    function list() {
      if (ended) return;
      const category = el('filterCategory').value;
      const source = el('filterPlace').value;
      const query = el('search').value.trim().toLowerCase();
      const all = library && !category && !source && !query && !onlyLinks;
      const matches = library ? threads.filter(t => (!category || category === t.category) &&
        (!onlyLinks || links.has(t.id)) && (!source || place(t.id) === source) && content.get(t.id).includes(query)) : threads.slice(0, 3);
      const resume = all && matches.find(t => t.status === 'active' && t.nextStep && t.nextStep !== t.title);
      if (resume) matches.unshift(...matches.splice(matches.indexOf(resume), 1));
      text('listTitle', library ? many(matches.length, 'thread') : 'Recent');
      show('empty', !matches.length);
      text('empty', !threads.length ? 'Your first note or link will appear here.' :
        onlyLinks && !links.size ? 'No links yet. Open a page and save it from the toolbar.' : 'No matches. Try other words or another category.');
      el('allNotes').setAttribute('aria-pressed', String(!onlyLinks));
      el('onlyLinks').setAttribute('aria-pressed', String(!!onlyLinks));
      el('threads').replaceChildren(...matches.map((thread, n) => {
        const row = make('div', '', thread === resume ? 'item hero' : 'item');
        const button = make('button', thread.title, 'name');
        button.dir = 'auto';
        button.dataset.id = thread.id;
        button.ariaCurrent = thread.id === opener ? 'true' : null;
        const words = make('div');
        const line = make('span', detail(thread), 'detail');
        line.dir = 'auto';
        line.id = 'detail-' + n;
        if (thread === resume) {
          words.append(make('span', 'Pick up where you left off', 'eyebrow'));
          line.prepend(icon('next', 16));
        }
        words.append(button, line);
        const meta = make('div', '', 'meta');
        meta.id = 'meta-' + n;
        meta.append(make('span', capital(thread.category), 'sr'), make('span', ago(touchedAt.get(thread.id))));
        // Say it only when something is different from what people expect.
        const state = place(thread.id);
        const odd = state !== 'drive' && state !== 'local';
        if (odd) {
          const note = make('span', storage[state], 'state ' + state);
          note.id = 'state-' + n;
          words.append(note);
        }
        button.setAttribute('aria-describedby', line.id + ' ' + meta.id + (odd ? ' state-' + n : ''));
        button.onclick = () => {
          if (busy || editing) return;
          message('');
          read(thread);
          if (!wide) scrollTo(0, 0);
          el('readerTitle').focus();
        };
        row.append(ring(thread.category, touchedAt.get(thread.id), 42), words, meta);
        if (!library) {
          const add = make('button', '', 'round add');
          add.setAttribute('aria-label', 'Save to ' + thread.title);
          add.title = 'Save to this thread';
          add.append(make('span', '+'));
          add.onclick = () => { choose(thread.id); keepDraft(); el('note').focus(); };
          row.append(add);
        }
        return row;
      }));
    }
    function read(thread) {
      opener = thread.id;
      document.body.classList.add('reading');
      for (const row of el('threads').querySelectorAll('.name')) row.ariaCurrent = row.dataset.id === opener ? 'true' : null;
      if (wide) show('capture', false);
      reader(thread, records);
      show('threadForm', false);
      show('edit', true);
      el('edit').onclick = () => {
        if (busy || editing) return;
        el('threadTitle').value = thread.title;
        el('threadStep').value = thread.nextStep ?? '';
        el('move').value = thread.category;
        show('threadForm', true);
        show('edit', false);
        el('threadTitle').focus();
      };
      el('threadForm').onsubmit = event => {
        event.preventDefault();
        const was = { title: thread.title, category: thread.category, nextStep: thread.nextStep ?? '' };
        const next = { title: el('threadTitle').value, category: el('move').value, nextStep: el('threadStep').value };
        void change((edits, view, now) => edits.editThread(view, thread.id, was, next, now), 'Changes saved.',
          () => el('readerTitle').focus());
      };
      const own = records.filter(r => r.entity === 'entry' && r.data.threadId === thread.id).length;
      text('deleteThread', 'Delete thread');
      twice(el('deleteThread'), 'Delete it and ' + many(own, 'note') + ' for good?', () =>
        void change((edits, view) => edits.removeThread(view, thread.id), 'Thread deleted.' + everywhere(),
          () => el(library ? 'search' : 'note').focus()));
      el('append').onclick = () => {
        // This note is about the thread, not whichever page is open.
        if (page && !hasDraft()) dropPage();
        closeReader();
        choose(thread.id);
        if (!wide) workspace(false);
        keepDraft();
        el('note').focus();
      };
    }
    el('allNotes').onclick = () => { onlyLinks = false; list(); };
    el('onlyLinks').onclick = () => { onlyLinks = true; list(); };
    el('search').oninput = el('filterPlace').onchange = el('filterCategory').onchange = list;
    list();
    const current = opener && threads.find(t => t.id === opener);
    // Something is being written there. It is drawn again when that ends.
    if (editing || !el('threadForm').hidden) return;
    if (current) read(current);
    else closeReader();
  }
  function closeReader() {
    editing = undefined;
    opener = undefined;
    document.body.classList.remove('reading');
    show('threadForm', false);
    show('reader', false);
    show('capture', !!book && (wide || !library));
    for (const row of el('threads').querySelectorAll('[aria-current]')) row.ariaCurrent = null;
  }
  function closeThreadForm() {
    show('threadForm', false);
    render(el('thread').value);
    el('edit').focus();
    refresh();
  }
  el('cancelThread').onclick = closeThreadForm;
  function back() {
    if (editing) return stopEditing();
    if (!el('threadForm').hidden) return closeThreadForm();
    const id = opener;
    closeReader();
    message('');
    [...el('threads').querySelectorAll('.name')].find(row => row.dataset.id === id)?.focus();
  }
  el('back').onclick = back;
  function menu(open) {
    show('menu', open);
    el('more').setAttribute('aria-expanded', String(open));
  }
  el('more').onclick = () => menu(el('menu').hidden);
  // On click, not on press: closing it moves the page under the pointer.
  document.addEventListener('click', event => {
    if (!el('menu').hidden && !busy && !event.target.closest('#menu,#more')) menu(false);
  });
  // Escape closes a toolbar popup unless the page handles it first.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.target.matches('select')) return;
    if (!el('menu').hidden) { menu(false); el('more').focus(); }
    else if (opener) back();
    else return;
    event.preventDefault();
  });

  function workspace(browse) {
    library = browse || wide;
    closeReader();
    menu(false);
    show('again', false);
    show('filters', library);
    show('browse', !library);
    show('write', library);
    show('switch', !tab);
    document.body.classList.toggle('lib', library && !wide);
    render(el('thread').value);
  }
  el('browse').onclick = () => { message(''); workspace(true); el('search').focus(); };
  el('write').onclick = () => { message(''); workspace(false); el('note').focus(); };
  el('full').onclick = () => run(() => openSync('app'));
  el('switch').onclick = () => {
    const target = book.paired ? '#device' : '#phone';
    if (clipped && hasDraft() && !window.confirm('Discard this unsaved note and lock?')) return;
    if (access && !access.own) return askForget(target);
    location.hash = target;
    lock();
  };
  // The page is filled in for people. On its own it is not something they wrote.
  function hasDraft() {
    return ['title', 'note', 'url'].some(id => {
      const value = el(id).value.trim();
      return value && value !== page?.[id];
    });
  }
  const pageChoice = 'mnemo-add-page';
  const keepHere = 'mnemo-keep-here';
  let pageReady = false;
  // Show the name a note will get while it is written. Typing one wins.
  function nameUI() {
    clearTimeout(naming);
    naming = setTimeout(() => {
      if (ended) return;
      el('title').placeholder = (!el('url').value.trim() && smartTitle(el('note').value)) || 'Title';
    }, 200);
  }
  function pageUI() {
    nameUI();
    const url = el('url').value.trim();
    const linked = !!url || !!linking;
    show('linkCard', linked);
    show('addLink', !linked);
    show('link', pageReady && !url);
    // A page's title belongs to its card. A plain note's title is on the note.
    const home = el(url ? 'linkText' : 'sheet');
    if (el('titleRow').parentElement !== home) home.prepend(el('titleRow'));
    show('titleRow', !!url || !el('thread').value);
    el('note').placeholder = url ? 'Add a thought, or press Enter' : 'What do you want to remember?';
    text('thumb', (el('title').value.trim() || host(url) || '+')[0].toUpperCase());
  }
  function attach(found) {
    page = { title: found.title.trim(), url: found.url };
    if (!el('title').value) el('title').value = found.title;
    el('url').value = found.url;
    pageUI();
  }
  async function offerPage() {
    pageUI();
    if (!canRead || wide || clipId) return;
    try {
      const found = await readPage(false);
      if (ended) return;
      pageReady = true;
      show('quote', true);
      pageUI();
      if (!hasDraft() && localStorage.getItem(pageChoice) !== 'off') attach(found);
    } catch { /* Browser pages cannot be captured. Leave an empty note. */ }
  }
  function dropPage() {
    if (page && el('title').value.trim() === page.title) el('title').value = '';
    el('url').value = '';
    page = linking = undefined;
    resetCopy();
    pageUI();
  }
  el('addLink').onclick = () => { linking = true; pageUI(); el('url').focus(); };
  el('dropPage').onclick = () => {
    if (page && el('url').value === page.url) {
      try { localStorage.setItem(pageChoice, 'off'); } catch { /* Only a preference. */ }
    }
    dropPage();
    keepDraft();
    el('note').focus();
  };
  async function opened(next) {
    if (ended) { next.close(); return; }
    book = next;
    pair = undefined;
    drafts = draftStore(next.unlockKey, (next.paired ? 'paired' : 'local') + (wide ? '/tab' : ''));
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
    document.body.classList.add('open');
    el('menu').append(el('footer'));
    show('more', true);
    show('full', !wide && !book.paired);
    void Promise.resolve(api?.commands?.getAll()).then(all => {
      const keys = (all ?? []).filter(c => c.shortcut).map(c => c.shortcut + (c.name === 'save-page' ? ' saves the page you’re on' : ' opens Mnemo'));
      if (ended || !keys.length) return;
      text('keys', keys.join(' · '));
      show('keys', true);
    }).catch(() => {});
    if (!tab) { el('transfer').classList.add('line'); el('menu').prepend(el('transfer')); }
    show('tools', book.paired && tab);
    if (book.paired && tab) void configured('local').then(async ok => {
      const open = ok && available && await needsNothing();
      if (ended) return;
      show('bring', ok);
      show('localPassRow', !open);
      el('localPass').required = !open;
      if (!open || localStorage.getItem(keepHere)) return;
      const records = await browserOnly();
      if (ended || !book) return;
      onlyHere = amount(book.missing(records));
      statusUI();
    }).catch(() => {});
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
    show('transfer', book.paired && (!tab || driveReady));
    show('files', book.paired && tab);
    show('lock', !access);
    text('transfer', tab ? 'Sync now' : 'Open full page and sync');
    workspace(wide);
    message('');
    if (clip) {
      for (const key of ['note', 'title', 'url']) el(key).value = clip[key];
      clip = undefined;
      message('Choose where to save this. Tracking was removed from the link.');
      pageUI();
    } else if (!clipped) {
      const draft = await drafts.load();
      if (ended) return;
      resume(draft);
      await offerPage();
    }
    if (!editing && !el('capture').hidden) land = 'note';
  }

  function quickHelp() {
    el('quickToggle').setAttribute('aria-pressed', String(!!stopQuick));
    text('quickToggle', stopQuick ? 'Turn off Quick capture' : 'Turn on Quick capture');
    text('quickHelp', 'Temporary access while this tab stays open. Anyone using this profile can see titles and save. ' +
      (driveReady ? grant ? 'Saves sync at once. ' : 'Sync once to send saves automatically. ' : 'Use a file to update your phone. ') +
      'Locks after 2 minutes idle.');
  }

  async function exchange(session) {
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
      message('Synced just now.');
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
      message(grant ? 'Ready. Toolbar saves sync at once.' :
        driveReady ? 'Ready for toolbar saves. Choose Sync now to also sync each one.' : 'Ready for toolbar saves.');
    }
    quickHelp();
    accessUI();
  });

  function quickForm({ threads, automatic, draft }) {
    options(threads);
    show('desk', true);
    show('capture', true);
    show('lock', true);
    document.body.classList.add('open');
    show('lead', true);
    pageUI();
    text('deskTitle', 'Quick capture');
    show('showLibrary', true);
    el('showLibrary').onclick = () => guest.browse();
    text('summary', automatic ? 'Syncs each save' : 'Sync from the open tab');
    show('summary', true);
    text('save', 'Save');
    text('footer', 'Close the sync tab or lock to end Quick capture.');
    resume(draft);
    land = 'note';
  }

  // One press from nothing to a notebook. It opens by itself from then on.
  async function openOwn() {
    const own = await ownKey();
    let next;
    try { if (!await configured('local')) next = await createLocal(own.key); }
    catch (error) { if (!await configured('local')) throw error; }
    try { next ??= await unlock('local', own.key); }
    catch { throw new PilotError('This notebook cannot be opened here. Its key is missing from this browser.'); }
    await ownReady(own);
    access = own;
    mode = 'local';
    await opened(next);
  }

  async function gate(target, choosing = false) {
    mode = target;
    pair = undefined;
    el('access').reset();
    clearFieldError();
    exists = await configured(mode);
    if (ended) return;
    const paired = target === 'paired';
    if (!paired && exists && available && await needsNothing()) return openOwn();
    phoneOnly = paired && exists && await needsPhone();
    const invite = !wide && !paired && driveReady && !clipId && !await configured('paired');
    const welcome = !choosing && !paired && !wide && available && !exists;
    show('welcome', welcome);
    show('withPass', welcome);
    starting = welcome;
    text('local', welcome ? 'Start a notebook' : 'This browser');
    text('drive', welcome ? 'Sync with my phone' : invite ? 'Pair my phone' : 'Phone sync');
    el('drive').classList.toggle('invite', invite);
    const needConnection = (!exists || phoneOnly) && paired;
    const open = !needConnection && available;
    el('remember').checked = false;
    text('rememberText', open ? 'Remember this browser' : 'Remember this browser & auto-sync');
    el(open ? 'enter' : 'connect').before(el('rememberRow'));
    show('rememberRow', open || tab && needConnection && driveReady && available);
    show('passRow', !phoneOnly);
    el('password').required = !phoneOnly;
    for (const id of ['local', 'drive']) el(id).setAttribute('aria-pressed', String((id === 'drive') === paired));
    if (welcome) for (const id of ['local', 'drive']) el(id).removeAttribute('aria-pressed');
    show('gate', !welcome);
    show('access', !needConnection);
    show('modes', !wide);
    show('startQuick', !tab && !clipId && paired && exists && !phoneOnly && supported);
    show('restoreTab', !tab && !exists && !paired);
    show('connect', needConnection && (!tab || driveReady));
    text('connect', tab ? 'Choose Google account' : 'Open pairing tab');
    show('byFile', needConnection && tab && !phoneOnly);
    el('byFile').open = !driveReady;
    show('codeRow', false);
    show('repeatRow', !exists);
    text('heading', exists ? (paired ? 'Unlock phone sync' : 'Unlock your notebook') : paired ? 'Pair your phone' : 'Create your notebook');
    text('intro', exists ? 'Use your browser passphrase. You can save offline.' :
      paired ? 'Turn on sync in Mnemo on Android first. Notes in this browser stay separate.' :
      'Choose a passphrase of 12 or more characters. It protects your notes, and nobody can reset it for you.');
    if (needConnection && driveReady) {
      text('heading', phoneOnly ? 'Unlock with your phone' : 'Pair your phone');
      text('intro', tab ? 'Choose the Google account you use for Mnemo on Android. Then scan the QR with your phone.' :
        'Open a tab to scan a QR with Mnemo on Android.');
    }
    text('enter', exists ? 'Unlock' : 'Create notebook');
    reveal(false);
    if (!welcome && !needConnection) land = 'password';
    if (welcome) land = 'local';
    text('footer', welcome ? 'Test notes only' : 'Test notes only · Locks on close or after 2 minutes idle');
    message(clip ? welcome ? 'Start a notebook to keep this page.' : 'Unlock to review your right-click capture.' : clipId ? 'That preview expired. Right-click again.' : '');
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
      message('Phone connected. This tab locks after two minutes idle. Scan again to reopen.');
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
          if (request !== link) return;
          // One lost connection must not undo what the phone may have approved.
          if (error instanceof DriveUnreachable) pollTimer = setTimeout(poll, 4000);
          else retry(error instanceof PilotError ? error.message : 'Could not check approval. Try again.');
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
        message('Phone file added. Your notes are up to date with it.');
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
  el('protectForm').onsubmit = event => {
    event.preventDefault();
    const [password, repeat] = ['newPass', 'newRepeat'].map(id => el(id).value);
    void run(async () => {
      if (password !== repeat) throw new PilotError('Passphrases don’t match. Try again.');
      if (hasDraft() || editing) throw new PilotError('Save or clear your note first.');
      await book.protect(password);
      await dropOwn();
      changes.postMessage('locked');
      lock();
    }, 'Adding your passphrase…');
  };
  el('backupForm').onsubmit = event => { event.preventDefault(); void run(async () => {
    const file = await book.backup(el('filePass').value);
    if (ended) return;
    el('filePass').value = '';
    download(file, 'mnemo-capture.mnemo-local', 'application/octet-stream');
    message('Backup prepared. Check your downloads and keep the passphrase separate.');
  }); };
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
    message('Your notes are restored in this browser.');
  });

  el('access').onsubmit = event => {
    event.preventDefault();
    const password = el('password').value;
    const code = el('code').value;
    const repeat = el('repeat').value;
    const keep = !pair && !el('rememberRow').hidden && el('remember').checked;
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
      if (keep && book) await enableTrust();
    }, 'Opening…');
  };
  async function browserOnly(pass) {
    const local = await unlock('local', pass ?? (await ownKey()).key);
    try { return local.view().records; } finally { local.close(); }
  }
  function amount(records) {
    const threads = records.filter(r => r.entity === 'thread').length;
    return threads ? many(threads, 'thread') : records.length ? many(records.length, 'note') : '';
  }
  async function copyHere(records, all) {
    const count = amount(book.missing(records));
    try { await book.copy(records); }
    catch (error) { workspace(true); throw error; }
    if (ended) return;
    if (all) onlyHere = '';
    hidePreview();
    el('bring').open = false;
    for (const key of ['filterCategory', 'filterPlace', 'search']) el(key).value = '';
    workspace(true);
    message(all ? 'Copied ' + count + '. Waiting for sync.' : 'Copied here. Waiting for sync.');
    queued();
    if (stopQuick && grant) await exchange(grant);
  }
  function hidePreview() {
    el('localPass').value = '';
    text('source', '');
    text('target', '');
    el('copy').onclick = el('copyAll').onclick = null;
    show('previewCopy', false);
    show('fromDevice', true);
  }
  el('bring').ontoggle = () => {
    if (!el('bring').open) hidePreview();
    // Nothing to type, so nothing to press either.
    else if (el('localPassRow').hidden && el('previewCopy').hidden) el('fromDevice').requestSubmit();
  };
  el('fromDevice').onsubmit = event => {
    event.preventDefault();
    const pass = el('localPass').value;
    hidePreview();
    void run(async () => {
      const records = await browserOnly(el('localPassRow').hidden ? undefined : pass);
      if (ended || !el('bring').open) return;
      const threads = destinations(records);
      if (!threads.length) throw new PilotError('Your browser-only notebook is empty.');
      for (const t of threads) {
        const count = records.filter(r => r.entity === 'entry' && r.data.threadId === t.id).length;
        el('source').add(new Option(t.title + ' · ' + capital(t.category) + ' · ' + many(count, 'note'), t.id));
      }
      const left = amount(book.missing(records));
      text('target', left ? 'Copies go to your phone on the next sync, through the account ending in ' + book.destination + '. Later edits stay separate.' :
        'Everything here has been copied already.');
      text('copyAll', 'Copy everything (' + left + ')');
      show('copyAll', !!left);
      el('copyAll').onclick = () => run(() => copyHere(records, true));
      show('fromDevice', false);
      show('previewCopy', true);
      el('copy').onclick = () => run(() => {
        const id = el('source').value;
        return copyHere(records.filter(r => (r.entity === 'thread' ? r.data.id : r.data.threadId) === id));
      });
    });
  };
  el('startQuick').onclick = () => run(() => openSync());
  el('thread').onchange = () => {
    const fresh = !el('thread').value;
    show('categoryRow', fresh);
    pageUI();
  };
  el('note').onkeydown = event => {
    // A page with nothing to add is ready. Enter has no other use there.
    const ready = !event.shiftKey && !el('note').value.trim() && !el('linkCard').hidden && el('url').value.trim();
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || ready) && !event.isComposing) {
      event.preventDefault();
      el('capture').requestSubmit();
    }
  };
  el('noticeGo').onclick = () => run(async () => {
    if (tab && onlyHere) await copyHere(await browserOnly(), true);
    else await openSync();
  });
  el('noticeNot').onclick = () => {
    try { localStorage.setItem(keepHere, '1'); } catch { /* Asked again next time. */ }
    onlyHere = '';
    statusUI();
    message('Copy them later from the menu.');
  };
  el('transfer').onclick = () => run(async () => {
    if (!tab) { await openSync(); return; }
    const session = grant ?? pairingGrant ?? await connect();
    pairingGrant = undefined;
    if (ended) session.close();
    else await exchange(session);
  }, 'Checking Drive…');
  el('local').onclick = () => run(() => starting ? openOwn() : gate('local'));
  el('withPass').onclick = () => run(() => gate('local', true));
  el('drive').onclick = () => run(() => el('drive').classList.contains('invite') ? openSync() : gate('paired'));
  el('lock').onclick = () => {
    if (guest) return guest.lock();
    lock();
  };
  for (const id of ['quote', 'link']) el(id).onclick = () => run(async () => {
    const found = await readPage(id === 'quote');
    const note = el('note');
    const value = [note.value, found.note].filter(Boolean).join('\n\n');
    if (value.length > 8192) throw new PilotError('Shorten your note or selection.');
    resetCopy();
    note.value = value;
    attach(found);
    if (id === 'link') try { localStorage.removeItem(pageChoice); } catch { /* Only a preference. */ }
    keepDraft();
    land = 'note';
    message('');
  });
  let copyOf;
  function resetCopy() {
    copyOf = undefined;
    show('saveCopy', false);
  }
  el('capture').addEventListener('input', () => {
    resetCopy();
    keepDraft();
    pageUI();
    // Old news once people move on to the next note.
    if (!el('status').classList.contains('error')) message('');
  });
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
      page = linking = undefined;
      pageUI();
      if (guest) {
        quickForm(result);
        offerMore(result.selected);
        keepDraft();
        message(result.automatic ? syncing : 'Saved here. Open sync to send it.');
        return;
      }
      render();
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
      const saved = await remembered().catch(() => null);
      if (saved && (!tab || saved.mode === 'paired') &&
          !(['#device', '#app'].includes(location.hash) && saved.mode !== 'local') &&
          !(location.hash === '#phone' && saved.mode !== 'paired')) {
        try {
          const next = await unlock(saved.mode, saved.key);
          if ((await remembered())?.id !== saved.id) { next.close(); return lock(); }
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
    if (location.hash === '#device' || location.hash === '#app') return gate('local');
    if (location.hash === '#phone') return gate('paired');
    if (!tab && await configured('paired')) {
      if (!clipId) guest = await joinQuick(lock);
      if (ended) { guest?.close(); return; }
      if (guest) { quickForm(guest.initial); return offerPage(); }
      return gate('paired');
    }
    if (!restoring) return gate(tab ? 'paired' : 'local');
    if (await configured('local')) throw new PilotError('A local notebook already exists. Use a fresh browser profile.');
    show('restore', true);
    show('lock', true);
  });
}
