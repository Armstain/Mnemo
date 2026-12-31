"""From nothing to a saved page with as few steps as possible, then a
passphrase added later, in real browsers with no network."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

folder = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'temporary start password'
video = 'https://www.youtube.com/watch?v=abc123&utm_source=mail&si=xyz&t=42'


def popup(ctx, hash='', address=video, title='A talk worth keeping'):
    page = ctx.new_page()
    page.add_init_script('if (chrome.tabs) chrome.tabs.query = async () => [%s]' %
                         ('{id: 2, title: "%s", url: "%s"}' % (title, address)))
    page.goto(origin + hash)
    return page


def selected(page, name):
    for _ in range(150):
        if page.evaluate('document.activeElement.id') == name:
            return
        page.wait_for_timeout(100)
    raise AssertionError('Focus is not on ' + name)


def start(ctx):
    """Two windows start together. Both must end in the same notebook."""
    page, other = popup(ctx), popup(ctx)
    for view in (page, other):
        # Only one of two windows can be active. Each still has its own focus.
        selected(view, 'local')
        expect(view.locator('#password')).to_be_hidden()
    for view in (page, other):
        view.evaluate("document.querySelector('#local').click()")
    for view in (page, other):
        selected(view, 'note')
        expect(view.locator('#note')).to_be_visible()
    other.close()
    page.close()


def one_key(ctx):
    """Opening Mnemo on a page and pressing Enter is enough."""
    page = popup(ctx)
    note = page.locator('#note')
    expect(note).to_be_focused()
    expect(page.locator('#url')).to_have_value('https://www.youtube.com/watch?v=abc123&t=42')
    expect(note).to_have_attribute('placeholder', 'Add a thought, or press Enter')
    page.keyboard.press('Enter')
    expect(page.locator('#status')).to_have_text('Saved in this browser.')
    expect(page.locator('#threads .name')).to_have_text('A talk worth keeping')
    # Without a page, Enter is a new line and never an empty note.
    page.keyboard.press('Enter')
    page.keyboard.type('Second line')
    expect(note).to_have_value('\nSecond line')
    page.keyboard.press('Control+Enter')
    expect(page.locator('#threads .name')).to_have_count(2)
    # Nothing asks for a passphrase, and nothing offers to forget the only key.
    page.click('#more')
    for hidden in ('#lock', '#remembered', '#trustPanel'):
        expect(page.locator(hidden)).to_be_hidden()
    expect(page.locator('#protect')).to_be_visible()
    page.close()


def backup(ctx):
    page = popup(ctx)
    page.click('#more')
    page.click('#backup summary')
    page.fill('#filePass', 'short')
    page.click('#exportBackup')
    expect(page.locator('#status')).to_contain_text('at least 12')
    page.fill('#filePass', password + ' file')
    with page.expect_download() as download:
        page.click('#exportBackup')
    raw = download.value.path().read_bytes()
    assert b'talk worth' not in raw and password.encode() not in raw
    expect(page.locator('#filePass')).to_have_value('')
    page.close()
    return raw


def protect(ctx):
    page, other = popup(ctx), popup(ctx)
    expect(other.locator('#desk')).to_be_visible()
    page.click('#more')
    page.click('#protect summary')
    page.fill('#newPass', password)
    page.fill('#newRepeat', password + '!')
    page.click('#protectForm button')
    expect(page.locator('#status')).to_contain_text('don’t match')
    page.fill('#newRepeat', password)
    page.click('#protectForm button')
    # Every window locks, and a new one asks.
    for view in (page, other):
        expect(view.locator('#heading')).to_have_text('Unlock your notebook')
        expect(view.locator('#threads .name')).to_have_count(0)
    other.close()
    page.fill('#password', 'not the right one')
    page.click('#enter')
    expect(page.locator('#fieldError')).to_be_visible()
    page.fill('#password', password)
    page.click('#enter')
    expect(page.locator('#threads .name')).to_have_count(2)
    page.reload()
    # One tick while unlocking, and it stops asking again.
    page.fill('#password', password)
    page.check('#remember')
    page.click('#enter')
    expect(page.locator('#threads .name')).to_have_count(2)
    page.close()
    page = popup(ctx)
    expect(page.locator('#threads .name')).to_have_count(2)
    page.click('#more')
    expect(page.locator('#remembered')).to_be_visible()
    expect(page.locator('#protect')).to_be_hidden()
    page.close()


def restore(ctx, raw):
    page = popup(ctx, '#restore')
    page.set_input_files('#backupFile', {'name': 'local.mnemo-local', 'mimeType': 'application/octet-stream', 'buffer': raw})
    page.fill('#backupPass', password + ' file')
    page.press('#backupPass', 'Enter')
    expect(page.locator('#counts')).to_contain_text('2 threads · 2 notes')
    page.click('#applyBackup')
    expect(page.locator('#threads .name')).to_have_count(2)


with sync_playwright() as runner:
    for engine in ('chromium', 'brave') if os.getenv('BRAVE') else ('chromium',):
        options = {'executable_path': os.environ['BRAVE']} if engine == 'brave' else {'channel': 'chromium'}

        def launch(profile):
            return runner.chromium.launch_persistent_context(profile, headless=True, offline=True, **options,
                args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
        expect.set_options(timeout=15000)
        with TemporaryDirectory() as profile, TemporaryDirectory() as fresh:
            ctx = launch(profile)
            try:
                start(ctx)
                ctx.close()
                # The key survives a browser restart.
                ctx = launch(profile)
                one_key(ctx)
                raw = backup(ctx)
                protect(ctx)
            finally:
                ctx.close()
            ctx = launch(fresh)
            try:
                restore(ctx, raw)
            finally:
                ctx.close()
        print('PASS', engine, 'one-press start, Enter to save, later passphrase, backup and restore')
