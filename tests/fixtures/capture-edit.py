"""The notebook on its own: checklists, smart names, editing, deleting and the
full page, in real browsers with no phone and no network."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

folder = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'temporary lab password'


def unlock(page, fresh=False):
    page.fill('#password', password)
    if fresh:
        page.fill('#repeat', password)
    page.click('#enter')
    expect(page.locator('#desk')).to_be_visible()


def save(page, note):
    page.fill('#note', note)
    page.click('#save')
    expect(page.locator('#note')).to_have_value('')


def row(page, title):
    return page.locator('#threads .name', has_text=title)


def names(page):
    """A note is named, filed and listed as on the phone, before and after saving."""
    page.fill('#note', 'I need to send the client the new version. They asked for fewer choices.')
    expect(page.locator('#title')).to_have_attribute('placeholder', 'Send the client the new version')
    page.click('#save')
    first = page.locator('#threads .item').first
    expect(first.locator('.name')).to_have_text('Send the client the new version')
    expect(first.locator('.detail')).to_have_text('They asked for fewer choices.')
    expect(first.locator('.meta')).to_contain_text('Work')
    save(page, 'Groceries for Friday\n- milk\n- [x] eggs\n- rice')
    expect(page.locator('#threads .detail').first).to_have_text('1 of 3 done')
    save(page, 'https://example.org/pricing')
    expect(page.locator('#threads .detail').first).to_be_empty()


def locked(page):
    # What was typed may not survive the lock in any part of the page.
    page.fill('#note', 'I need to hide this secret plan')
    expect(page.locator('#title')).to_have_attribute('placeholder', 'Hide this secret plan')
    page.click('#lock')
    expect(page.locator('#enter')).to_have_text('Unlock')
    assert 'secret plan' not in page.content()
    unlock(page)
    expect(page.locator('#note')).to_have_value('I need to hide this secret plan')
    page.fill('#note', '')


def checklist(page):
    page.click('#browse')
    row(page, 'Groceries').click()
    boxes = page.locator('#readerBody input')
    expect(boxes).to_have_count(3)
    page.get_by_label('milk').check()
    expect(page.locator('#status')).to_have_text('Done.')
    expect(page.get_by_label('milk')).to_be_checked()
    expect(page.get_by_label('milk')).to_be_focused()
    page.get_by_label('eggs').uncheck()
    expect(page.locator('#status')).to_have_text('Not done yet.')
    page.click('#back')
    expect(page.locator('#threads .item', has_text='Groceries').locator('.detail')).to_have_text('1 of 3 done')


def links(page):
    page.click('#onlyLinks')
    expect(page.locator('#threads .name')).to_have_text(['example.org'])
    page.click('#allNotes')
    expect(page.locator('#threads .name')).to_have_count(3)


def thread(page):
    row(page, 'Send the client').click()
    page.click('#edit')
    # A cancelled change changes nothing.
    page.fill('#threadTitle', 'Something else')
    page.click('#cancelThread')
    expect(page.locator('#readerTitle')).to_have_text('Send the client the new version')
    page.click('#edit')
    page.fill('#threadTitle', 'Pricing page')
    page.fill('#threadStep', 'Book a call')
    page.press('#threadStep', 'Enter')
    expect(page.locator('#status')).to_have_text('Changes saved.')
    expect(page.locator('#readerTitle')).to_have_text('Pricing page')
    expect(page.locator('.step')).to_contain_text('Book a call')
    page.click('#back')
    hero = page.locator('#threads .hero')
    expect(hero).to_contain_text('Pick up where you left off')
    expect(hero).to_contain_text('Book a call')


def note(page, ctx):
    row(page, 'Pricing page').click()
    page.click('.entry button')
    field = page.locator('.entry textarea')
    expect(field).to_be_focused()
    expect(page.locator('#append')).to_be_hidden()
    field.fill('Half an edit · বই')
    # An edit is a draft too. It comes back to the same note, still encrypted.
    assert 'Half an edit' not in page.evaluate('JSON.stringify(localStorage)')
    page.close()
    page = ctx.new_page()
    page.goto(origin)
    unlock(page)
    expect(page.locator('.entry textarea')).to_have_value('Half an edit · বই')
    expect(page.locator('#status')).to_have_text('Your unsaved edit is back.')
    page.click('.entry form >> text=Cancel')
    expect(page.locator('.said')).to_contain_text('They asked for fewer choices')
    page.click('.entry button')
    page.fill('.entry textarea', 'New words')
    page.press('.entry textarea', 'Control+Enter')
    expect(page.locator('#status')).to_have_text('Changes saved.')
    expect(page.locator('.said')).to_have_text('New words')
    page.reload()
    unlock(page)
    page.click('#browse')
    # Search finds the new words and not the old ones.
    page.fill('#search', 'fewer choices')
    expect(page.locator('#empty')).to_be_visible()
    page.fill('#search', 'new words')
    expect(row(page, 'Pricing page')).to_be_visible()
    page.fill('#search', '')
    return page


def delete(page):
    row(page, 'Pricing page').click()
    page.click('#append')
    save(page, 'A second note')
    row(page, 'Pricing page').click()
    expect(page.locator('.entry')).to_have_count(2)
    page.locator('.entry button').first.click()
    remove = page.locator('.entry .danger')
    # One press only asks. Moving away takes the question back.
    remove.click()
    expect(remove).to_have_text('Delete this note for good?')
    page.locator('.entry textarea').focus()
    expect(remove).to_have_text('Delete note')
    expect(page.locator('.entry')).to_have_count(2)
    remove.click()
    remove.click()
    expect(page.locator('#status')).to_have_text('Note deleted.')
    expect(page.locator('.entry')).to_have_count(1)
    page.click('#edit')
    page.click('#deleteThread')
    expect(page.locator('#deleteThread')).to_have_text('Delete it and 1 note for good?')
    page.click('#deleteThread')
    expect(page.locator('#status')).to_have_text('Thread deleted.')
    expect(page.locator('#reader')).to_be_hidden()
    expect(page.locator('#threads .name')).to_have_count(2)
    page.reload()
    unlock(page)
    expect(page.locator('#threads .name')).to_have_count(2)


def full_page(page, ctx):
    page.click('#more')
    with ctx.expect_page() as opening:
        page.click('#full')
    tab = opening.value
    unlock(tab)
    assert tab.url.endswith('#app')
    tab.set_viewport_size({'width': 1200, 'height': 800})
    # The list and the note are side by side, and writing is always one click.
    expect(tab.locator('#capture')).to_be_visible()
    expect(tab.locator('#search')).to_be_visible()
    row(tab, 'Groceries').click()
    expect(tab.locator('#reader')).to_be_visible()
    expect(row(tab, 'example.org')).to_be_visible()
    tab.click('#write')
    save(tab, 'Written on the full page')
    expect(tab.locator('#threads .name')).to_have_count(3)
    for width in (1200, 700, 320):
        tab.set_viewport_size({'width': width, 'height': 700})
        assert tab.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
    return tab


def capacity(tab):
    """Far more changes than one history holds must not fill the notebook."""
    row(tab, 'Groceries').click()
    before = tab.locator('#reader').inner_text()
    done = tab.evaluate("""async () => {
      const status = document.querySelector('#status');
      let n = 0;
      for (; n < 600; n++) {
        const box = document.querySelector('#readerBody input');
        const want = box.checked ? 'Not done yet.' : 'Done.';
        box.click();
        const end = performance.now() + 5000;
        while (status.textContent !== want || document.querySelector('#readerBody input').disabled) {
          if (status.classList.contains('error') || performance.now() > end) return [n, status.textContent];
          await new Promise(next => { const c = new MessageChannel(); c.port1.onmessage = next; c.port2.postMessage(0); });
        }
      }
      return [n, ''];
    }""")
    assert done == [600, ''], done
    stored = tab.evaluate("""() => new Promise((resolve, reject) => {
      const open = indexedDB.open('mnemo-sync-pilot');
      open.onsuccess = () => {
        const count = open.result.transaction('journals').objectStore('journals').count();
        count.onsuccess = () => { open.result.close(); resolve(count.result); };
        count.onerror = reject;
      };
    })""")
    assert stored < 460, stored
    tab.reload()
    unlock(tab)
    expect(tab.locator('#threads .name')).to_have_count(3)
    row(tab, 'Groceries').click()
    assert tab.locator('#reader').inner_text() == before


with sync_playwright() as runner:
    for engine in ('chromium', 'brave') if os.getenv('BRAVE') else ('chromium',):
        options = {'executable_path': os.environ['BRAVE']} if engine == 'brave' else {'channel': 'chromium'}
        with TemporaryDirectory() as profile:
            ctx = runner.chromium.launch_persistent_context(profile, headless=True, offline=True, **options,
                args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
            traffic = []
            ctx.on('request', lambda r: traffic.append(r.url) if r.url.startswith('http') else None)
            try:
                expect.set_options(timeout=15000)
                page = ctx.new_page()
                page.goto(origin)
                page.click('#withPass')
                unlock(page, True)
                names(page)
                locked(page)
                checklist(page)
                links(page)
                thread(page)
                page = note(page, ctx)
                delete(page)
                tab = full_page(page, ctx)
                capacity(tab)
                assert not traffic, traffic
                print('PASS', engine, 'smart names, checklists, editing, deleting, full page and 600 changes')
            finally:
                ctx.close()
