"""Everything saved in a browser before pairing goes to the phone in one press,
once, without touching what the phone notebook has done with it since."""
import json
import os
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

payload = json.load(sys.stdin)
folder = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'disposable browser passphrase'
many = 40


def save(page, title, note):
    if not page.locator('#title').is_visible():
        page.click('#write')
    page.fill('#title', title)
    page.fill('#note', note)
    page.click('#save')
    expect(page.locator('#note')).to_have_value('')


def send(page):
    with page.expect_download() as response:
        page.click('#send')
    return response.value.path().read_text()


def tab(ctx, hash=''):
    page = ctx.new_page()
    page.set_default_timeout(12000)
    page.goto(origin + hash)
    return page


def paired(ctx):
    page = tab(ctx, '#sync')
    page.fill('#password', password)
    page.click('#enter')
    expect(page.locator('#desk')).to_be_visible()
    return page


with sync_playwright() as p, tempfile.TemporaryDirectory() as profile:
    options = {'executable_path': os.environ['BRAVE']} if os.getenv('BRAVE') else {'channel': 'chromium'}
    ctx = p.chromium.launch_persistent_context(profile, headless=True, **options,
        args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
    own = tab(ctx)
    own.click('#local')
    expect(own.locator('#note')).to_be_visible()
    for i in range(many):
        save(own, 'Browser thread %d' % i, 'বই পড়ি %d' % i)

    page = tab(ctx, '#sync')
    if not page.locator('#byFile').evaluate('el => el.open'):
        page.click('#byFile summary')
    page.set_input_files('#pairFile', {'name': 'mnemo-phone.json', 'mimeType': 'application/json',
                                       'buffer': payload['phone'].encode()})
    page.fill('#code', payload['code'])
    page.fill('#password', password)
    page.fill('#repeat', password)
    page.click('#enter')
    # The offer comes by itself, right after pairing.
    expect(page.locator('#noticeText')).to_have_text('%d threads are only in this browser.' % many)
    if payload.get('shots'):
        page.set_viewport_size({'width': 1100, 'height': 800})
        page.screenshot(path=payload['shots'] + '/offer.png')
        page.click('#more')
        page.click('#bring summary')
        expect(page.locator('#copyAll')).to_be_visible()
        page.screenshot(path=payload['shots'] + '/menu.png')
        page.click('#bring summary')
        page.click('#more')
    size = page.viewport_size
    for width in (320, 700):
        page.set_viewport_size({'width': width, 'height': 700})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        if payload.get('shots') and width == 320:
            page.screenshot(path=payload['shots'] + '/narrow.png')
    page.set_viewport_size(size)
    page.click('#noticeGo')
    expect(page.locator('#status')).to_contain_text('Copied %d threads' % many)
    expect(page.locator('#notice')).to_be_hidden()
    expect(page.locator('#threads .name')).to_have_count(many + 1)
    # A few sealed steps, not one for each note.
    expect(page.locator('#summary')).to_have_text('3 changes waiting')
    page.click('#more')
    first = send(page)
    assert 'Browser thread' not in first and 'বই' not in first
    page.close()

    # The originals stay. A new thread, and a new note in a copied one, are new.
    save(own, 'Later thread', 'Written after copying')
    own.close()
    own = tab(ctx, '#app')
    expect(own.locator('#threads .name')).to_have_count(many + 1)
    own.locator('#threads .name', has_text='Browser thread 7').click()
    own.click('#append')
    own.fill('#note', 'Added after copying')
    own.click('#save')
    expect(own.locator('#note')).to_have_value('')

    page = paired(ctx)
    expect(page.locator('#noticeText')).to_have_text('1 thread is only in this browser.')
    page.click('#noticeNot')
    expect(page.locator('#notice')).to_be_hidden()
    page.close()
    page = paired(ctx)
    page.wait_for_timeout(600)
    expect(page.locator('#notice')).to_be_hidden()
    page.click('#more')
    page.click('#bring summary')
    expect(page.locator('#copyAll')).to_have_text('Copy everything (1 thread)')
    page.click('#copyAll')
    expect(page.locator('#status')).to_contain_text('Copied 1 thread')
    expect(page.locator('#threads .name')).to_have_count(many + 2)
    page.click('#more')
    second = send(page)
    page.click('#bring summary')
    expect(page.locator('#target')).to_contain_text('has been copied already')
    expect(page.locator('#copyAll')).to_be_hidden()
    ctx.close()
print(json.dumps([first, second]))
