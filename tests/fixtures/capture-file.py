"""Offline exchange through the same controls as a person using the built extension."""
import json
import os
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

root = Path('dist/capture').resolve()
payload = json.load(sys.stdin)
password = 'disposable browser passphrase'
origin = 'http://localhost/index.html'
replies = {}


def full_tab(page, target):
    """The list stays on the left while a note is open on the right."""
    size = page.viewport_size
    page.set_viewport_size({'width': 1200, 'height': 800})
    row = page.locator('#threads .name')
    row.click()
    expect(page.locator('#readerTitle')).to_have_text('Private course')
    expect(row).to_be_visible()
    expect(row).to_have_attribute('aria-current', 'true')
    left, right = page.locator('#recent').bounding_box(), page.locator('#reader').bounding_box()
    assert left['x'] + left['width'] <= right['x'] and abs(left['y'] - right['y']) < 40, (left, right)
    # Whether notes are synced, and the way to sync them, never go away.
    for view in ('#reader', '#capture'):
        expect(page.locator(view)).to_be_visible()
        expect(page.locator('#summary')).to_be_visible()
        if target not in ('firefox', 'safari'):  # These builds sync by file.
            expect(page.locator('#transfer')).to_be_visible()
        if view == '#reader':
            page.click('#write')
    for width in (1200, 700, 320):
        page.set_viewport_size({'width': width, 'height': 700})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
    page.set_viewport_size(size)


def exercise(page, url, target):
    page.set_default_timeout(12000)
    phone = {'name': 'mnemo-phone.json', 'mimeType': 'application/json',
             'buffer': payload['phone'].encode()}
    page.goto(url + '#sync')
    expect(page.locator('#byFile')).to_be_visible()
    if not page.locator('#byFile').evaluate('el => el.open'):
        page.click('#byFile summary')
    expect(page.locator('#pairFile')).to_be_visible()
    page.set_input_files('#pairFile', phone)
    page.fill('#code', payload['code'])
    page.fill('#password', password)
    page.fill('#repeat', password)
    page.click('#enter')
    if payload.get('resolve'):
        page.once('dialog', lambda dialog: dialog.accept())
        page.locator('#choices div').filter(has_text=payload['resolve']).locator('xpath=following-sibling::button[1]').click()
        expect(page.locator('#reviews')).to_be_hidden()
        expect(page.locator('#threads .name')).to_have_text(payload['resolve'])
        expect(page.locator('#summary')).to_have_text('1 change waiting')
        with page.expect_download() as response:
            page.click('#more')
            page.click('#send')
        replies[target] = response.value.path().read_text()
        return
    expect(page.locator('#threads .name')).to_have_text('Private course')
    full_tab(page, target)
    page.goto(url + '?capture')
    page.fill('#password', password)
    page.click('#enter')
    page.select_option('#thread', 'thread')
    page.fill('#note', 'বই পড়ি · ' + target)
    page.click('#save')
    expect(page.locator('#status')).to_contain_text('Saved here')
    page.goto(url + '#sync')
    page.fill('#password', password)
    page.click('#enter')
    expect(page.locator('#summary')).to_have_text('1 change waiting')
    page.set_input_files('#receive', phone)
    expect(page.locator('#status')).to_contain_text('Phone file added')
    expect(page.locator('#summary')).to_have_text('1 change waiting')
    with page.expect_download() as response:
        page.click('#more')
        page.click('#send')
    result = response.value.path().read_text()
    assert 'বই পড়ি' not in result and password not in result and payload['code'] not in result
    replies[target] = result


with sync_playwright() as runner:
    for target in sys.argv[1:]:
        if target in ('brave', 'chromium'):
            folder = str(root / 'chromium')
            options = {'executable_path': os.environ['BRAVE']} if target == 'brave' else {'channel': 'chromium'}
            with tempfile.TemporaryDirectory() as profile:
                ctx = runner.chromium.launch_persistent_context(profile, headless=True, **options,
                    args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
                try:
                    exercise(ctx.new_page(), 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html', target)
                    assert all(w.url.endswith("/capture.js") for w in ctx.service_workers)
                finally:
                    ctx.close()
        else:
            engine = runner.webkit if target == 'safari' else runner.firefox
            browser = engine.launch(headless=True)
            try:
                page = browser.new_page(viewport={'width': 320, 'height': 580})
                unexpected = []

                def serve(route):
                    url = urlsplit(route.request.url)
                    if url.hostname == 'localhost' and url.path in ('/index.html', '/capture.css', '/capture.js', '/icon-48.png', '/logo-dark.png',
                                                                       '/literata.woff2', '/literata-italic.woff2', '/instrument.woff2', '/instrument-bold.woff2'):
                        route.fulfill(path=root / target / url.path[1:])
                    elif url.path == '/favicon.ico':
                        route.fulfill(status=204)
                    else:
                        unexpected.append(url.hostname)
                        route.abort()

                page.route('**/*', serve)
                exercise(page, origin, target)
                assert not unexpected
            finally:
                browser.close()
print(json.dumps(replies))
