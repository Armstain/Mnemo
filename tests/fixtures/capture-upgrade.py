"""Exercise the previous and current unpacked Chromium builds in the same disposable profile."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

payload = json.load(sys.stdin)
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'temporary upgrade test passphrase'
local_note = 'Local-only draft · বই'
paired_note = 'Offline during upgrade · পড়ি'
options = {'executable_path': os.environ['BRAVE']} if os.environ.get('BRAVE') else {'channel': 'chromium'}


def create(page, sync):
    page.goto(origin + ('?pair#sync' if sync else ''))
    if not sync and page.locator('#welcome').count():
        page.click('#local')
    if sync:
        page.set_input_files('#pairFile', {'name': 'phone.json', 'mimeType': 'application/json',
                                            'buffer': payload['phone'].encode()})
        page.fill('#code', payload['code'])
    page.fill('#password', password)
    page.fill('#repeat', password)
    page.press('#repeat', 'Enter')
    if sync:
        expect(page.locator('#threads button')).to_have_text('Private course')
        page.goto(origin)
        page.fill('#password', password)
        page.press('#password', 'Enter')
        page.select_option('#thread', 'thread')
    page.fill('#note', paired_note if sync else local_note)
    page.click('#save')
    expect(page.locator('#status')).to_contain_text('Saved here' if sync else 'Saved in this browser')


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as runner:
    folder = Path(tmp) / 'unpacked'
    traffic = []
    for old in [True, False]:
        source = Path(os.environ['CAPTURE_PREVIOUS']) if old else Path('dist/capture/chromium')
        if folder.exists():
            shutil.rmtree(folder)
        shutil.copytree(source, folder)
        manifest = json.loads((folder / 'manifest.json').read_text())
        assert manifest['version'] in (('0.4.5', '0.5.0', '0.5.4', '0.6.1', '0.6.2', '0.7.0', '0.8.0', '0.8.1', '0.8.2') if old else ('0.8.3',))
        ctx = runner.chromium.launch_persistent_context(str(Path(tmp) / 'profile'), offline=True,
            headless=True, **options, args=['--disable-extensions-except=' + str(folder),
                                           '--load-extension=' + str(folder)])
        ctx.on('request', lambda r: traffic.append(r.url) if r.url.startswith('http') else None)
        try:
            page = ctx.new_page()
            page.set_default_timeout(15000)
            if old:
                create(page, False)
                create(page, True)
                expect(page.locator('#summary')).to_contain_text('1 batch waiting')
                continue
            page.goto(origin)
            expect(page.locator('#heading')).to_have_text('Unlock phone sync')
            page.click('#local')
            page.fill('#password', password)
            page.press('#password', 'Enter')
            page.click('#more')
            expect(page.locator('#backup')).to_be_visible()
            page.click('#threads .name')
            expect(page.locator('#reader')).to_contain_text(local_note)
            # Abort after the first body has been added but before committing
            # the index. IndexedDB must roll back the entire v1 migration.
            page.evaluate('''() => {
              const put = IDBObjectStore.prototype.put;
              IDBObjectStore.prototype.put = function(value, key) {
                if (value.layout === 'indexed') {
                  IDBObjectStore.prototype.put = put;
                  this.transaction.abort();
                  return;
                }
                return put.call(this, value, key);
              };
            }''')
            expect(page.locator('#thread')).to_have_value('')
            page.click('#append')
            page.fill('#note', 'Retry after interrupted migration')
            page.click('#save')
            expect(page.locator('#status')).to_contain_text('Couldn’t commit')
            expect(page.locator('#note')).to_have_value('Retry after interrupted migration')
            page.reload()
            page.click('#local')
            page.fill('#password', password)
            page.press('#password', 'Enter')
            page.click('#threads .name')
            expect(page.locator('#reader')).to_contain_text(local_note)
            expect(page.locator('#reader')).not_to_contain_text('Retry after interrupted migration')
            # The failed save is still a draft, addressed to the same thread.
            expect(page.locator('#note')).to_have_value('Retry after interrupted migration')
            expect(page.locator('#thread')).not_to_have_value('')
            page.click('#append')
            page.fill('#note', 'Retry after interrupted migration')
            page.click('#save')
            expect(page.locator('#status')).to_contain_text('Saved in this browser')
            page.reload()
            page.click('#local')
            page.fill('#password', password)
            page.press('#password', 'Enter')
            page.click('#threads .name')
            expect(page.locator('#reader')).to_contain_text(local_note)
            expect(page.locator('#reader')).to_contain_text('Retry after interrupted migration')
            page.goto(origin + '?paired')
            page.fill('#password', password)
            page.press('#password', 'Enter')
            page.select_option('#thread', 'thread')
            page.fill('#note', 'Second paired capture')
            page.click('#save')
            expect(page.locator('#summary')).to_have_text('2 changes waiting')
            page.goto(origin + '?view#sync')
            page.fill('#password', password)
            page.press('#password', 'Enter')
            expect(page.locator('#summary')).to_have_text('2 changes waiting')
            page.click('#more')
            expect(page.locator('#backup')).to_be_hidden()
            page.click('#threads .name')
            expect(page.locator('#reader')).to_contain_text(paired_note)
            expect(page.locator('body')).not_to_contain_text(local_note)
            page.click('#back')
            with page.expect_download() as download:
                page.click('#more')
                page.click('#send')
            reply = download.value.path().read_text()
            assert all(w.url.endswith("/capture.js") for w in ctx.service_workers) and not traffic
        finally:
            ctx.close()
print(reply)
