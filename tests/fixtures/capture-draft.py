"""Drafts, separate threads, passphrase mistakes and the question before forgetting a browser."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

folder = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'temporary draft passphrase'
note = 'Unfinished thought · বই পড়ি'


def stored(page):
    """Everything saved for drafts, as text, to prove it is unreadable."""
    return page.evaluate("""() => new Promise((resolve, reject) => {
      const request = indexedDB.open('mnemo-drafts-v1');
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const all = request.result.transaction('drafts').objectStore('drafts').getAll();
        all.onsuccess = () => {
          resolve(all.result.map(row => Object.keys(row).sort() + ':' + new TextDecoder().decode(row.data)));
          request.result.close();
        };
      };
    })""")


def unlock(page):
    expect(page.locator('#password')).to_be_focused()
    page.keyboard.type(password)
    page.keyboard.press('Enter')
    expect(page.locator('#capture')).to_be_visible()


def mistakes(page):
    expect(page.locator('#password')).to_be_focused()
    # Choosing between notebooks: only the current one looks selected.
    fills = page.evaluate("['local','drive'].map(id => getComputedStyle(document.getElementById(id)).backgroundColor)")
    assert fills[0] != fills[1] and fills[1] == 'rgba(0, 0, 0, 0)', fills
    page.fill('#password', 'short')
    page.fill('#repeat', 'short')
    page.click('#enter')
    expect(page.locator('#fieldError')).to_contain_text('at least 12')
    expect(page.locator('#password')).to_be_focused()
    page.fill('#password', password)
    page.fill('#repeat', password + 'x')
    page.press('#repeat', 'Enter')
    expect(page.locator('#fieldError')).to_contain_text('match')
    expect(page.locator('#repeat')).to_be_focused()
    expect(page.locator('#repeat')).to_have_attribute('aria-invalid', 'true')
    expect(page.locator('#password')).to_have_value(password)
    expect(page.locator('#repeat')).to_have_value(password + 'x')
    page.click('#reveal')
    expect(page.locator('#repeat')).to_have_attribute('type', 'text')
    page.fill('#repeat', password)
    page.click('#enter')
    expect(page.locator('#capture')).to_be_visible()


def drafts(ctx, page):
    expect(page.locator('#note')).to_be_focused()
    page.select_option('#category', 'study')
    page.fill('#title', 'Half a title')
    page.keyboard.press('Tab')
    page.keyboard.type(note)
    # Close at once. Even the last keystroke must already be committed.
    page.close()
    page = ctx.new_page()
    page.goto(origin)
    expect(page.locator('#password')).to_be_focused()
    rows = stored(page)
    assert len(rows) == 1 and note not in rows[0] and 'Half' not in rows[0] and 'study' not in rows[0]
    expect(page.locator('body')).not_to_contain_text('Half a title')
    unlock(page)
    expect(page.locator('#note')).to_have_value(note)
    expect(page.locator('#title')).to_have_value('Half a title')
    expect(page.locator('#category')).to_have_value('study')
    expect(page.locator('#status')).to_contain_text('unsaved note is back')
    for number in range(8):
        latest = note + ' ' + str(number) * 12
        page.fill('#note', '')
        page.keyboard.type(latest)
        page.close()
        page = ctx.new_page()
        page.goto(origin)
        unlock(page)
        expect(page.locator('#note')).to_have_value(latest)
    page.fill('#note', note)
    # Locking keeps the draft too, including its last keystroke.
    page.locator('#note').press('End')
    page.keyboard.type('!')
    page.click('#lock')
    unlock(page)
    expect(page.locator('#note')).to_have_value(note + '!')
    page.click('#save')
    expect(page.locator('#status')).to_have_text('Saved in this browser.')
    expect(page.locator('#note')).to_be_focused()
    page.wait_for_timeout(200)
    assert stored(page) == []
    return page


def threads(page):
    expect(page.locator('#thread')).to_have_value('')
    expect(page.locator('#titleRow')).to_be_visible()
    page.keyboard.type('Nothing to do with the first note')
    page.click('#save')
    expect(page.locator('#threads button')).to_have_count(2)
    expect(page.locator('#again')).to_contain_text('Nothing to do with')
    page.click('#again')
    expect(page.locator('#note')).to_be_focused()
    page.keyboard.type('A real follow-up')
    page.click('#save')
    expect(page.locator('#status')).to_have_text('Saved in this browser.')
    expect(page.locator('#note')).to_have_value('')
    expect(page.locator('#threads button')).to_have_count(2)


def remembered(ctx, page):
    page.click('#trustLabel')
    page.click('#enableTrust')
    expect(page.locator('#lock')).to_be_hidden()
    page.fill('#note', note)
    page.close()
    page = ctx.new_page()
    page.goto(origin)
    expect(page.locator('#note')).to_have_value(note)
    expect(page.locator('#note')).to_be_focused()
    page.click('#remembered summary')
    page.click('#forget')
    expect(page.locator('#forgetText')).to_contain_text('browser passphrase')
    expect(page.locator('#forgetNo')).to_be_focused()
    page.click('#forgetNo')
    expect(page.locator('#forgetYes')).to_be_hidden()
    page.reload()
    expect(page.locator('#note')).to_have_value(note)
    # Switching notebooks forgets this browser as well, so it asks too.
    page.click('#browse')
    page.click('#switch')
    expect(page.locator('#forgetNo')).to_be_focused()
    page.click('#forgetYes')
    expect(page.locator('#heading')).to_have_text('Pair your phone')
    page.goto(origin + '?back')
    unlock(page)
    expect(page.locator('#note')).to_have_value(note)
    expect(page.locator('#lock')).to_be_visible()


with sync_playwright() as runner:
    for engine in ('chromium', 'brave') if os.getenv('BRAVE') else ('chromium',):
        options = {'executable_path': os.environ['BRAVE']} if engine == 'brave' else {'channel': 'chromium'}
        with TemporaryDirectory() as profile:
            ctx = runner.chromium.launch_persistent_context(profile, headless=True, offline=True, **options,
                args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
            try:
                expect.set_options(timeout=15000)
                page = ctx.new_page()
                page.goto(origin)
                page.click('#local')
                mistakes(page)
                page = drafts(ctx, page)
                threads(page)
                remembered(ctx, page)
                print('PASS', engine, 'encrypted drafts, separate threads, passphrase mistakes and forget question')
            finally:
                ctx.close()
