"""Installed Chromium. Exercise idle lock, a full journal and portable recovery entirely offline."""
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'disposable offline history'
current = Path('dist/capture/chromium').resolve()
previous = Path(os.environ['CAPTURE_PREVIOUS']).resolve()
external = []


def install(path, folder):
    ctx = runner.chromium.launch_persistent_context(
        folder, channel='chromium', headless=True, offline=True,
        args=['--disable-extensions-except=' + str(path), '--load-extension=' + str(path)])
    ctx.on('request', lambda r: external.append(r.url) if r.url.startswith('http') else None)
    return ctx


def unlock(page):
    page.fill('#password', password)
    page.press('#password', 'Enter')
    expect(page.locator('#capture')).to_be_visible()


with sync_playwright() as runner, TemporaryDirectory() as profile, TemporaryDirectory() as recovery:
    expect.set_options(timeout=20000)
    ctx = install(current, profile)
    try:
        page = ctx.new_page()
        page.clock.install()
        page.goto(origin)
        page.click('#withPass')
        page.fill('#repeat', password)
        unlock(page)
        page.fill('#title', 'Private reading')
        page.fill('#note', 'Offline note')
        page.click('#save')
        expect(page.locator('#status')).to_have_text('Saved in this browser.')
        page.click('#threads .name')
        expect(page.locator('#reader')).to_contain_text('Offline note')
        page.clock.fast_forward(121000)
        expect(page.locator('#enter')).to_have_text('Unlock')
        expect(page.locator('body')).not_to_contain_text('Offline note')
        # Continue with a real clock after testing the idle deadline.
        page.close()
        page = ctx.new_page()
        page.goto(origin)
        unlock(page)
        page.click('#threads .name')
        expect(page.locator('#reader')).to_contain_text('Offline note')
        expect(page.locator('#thread')).to_have_value('')
        page.click('#append')
        for number in range(100):
            if number == 15:
                with page.expect_download() as download:
                    page.click('#more')
                    page.click('#backup summary')
                    page.click('#exportBackup')
                small = download.value.path().read_bytes()
                page.click('#backup summary')
                page.click('#more')
            marker = 'Saved passage ' + str(number) + ' · '
            note = marker + 'ব' * 8100
            page.fill('#note', note)
            page.press('#note', 'Control+Enter')
            expect(page.locator('#status')).to_have_text(
                re.compile('Saved in this browser|This notebook is full'))
            if 'full' in page.locator('#status').inner_text():
                assert page.input_value('#note') == note
                break
            page.locator('#threads .add').first.click()
        else:
            raise AssertionError('Expected the encrypted history limit to stop the write')
        assert number > 60
        with page.expect_download() as download:
            page.click('#more')
            page.click('#backup summary')
            page.click('#exportBackup')
        backup = download.value.path().read_bytes()
        assert password.encode() not in backup and marker.encode() not in backup
        assert all(w.url.endswith("/capture.js") for w in ctx.service_workers)
    finally:
        ctx.close()

    # Old readers can still reopen small exports. Large portable backups
    # must also work in a fresh profile with no access to the original DB.
    assert len(backup) > 1500000
    for build, file, saved in [(previous, small, 15), (current, backup, number)]:
        ctx = install(build, str(Path(recovery) / str(saved)))
        try:
            page = ctx.new_page()
            page.goto(origin + '#restore')
            page.set_input_files('#backupFile', {'name': 'test.mnemo-local', 'mimeType': 'application/octet-stream',
                                                 'buffer': file})
            page.fill('#backupPass', password)
            page.press('#backupPass', 'Enter')
            expect(page.locator('#counts')).to_contain_text(str(saved + 1) + ' notes')
            page.click('#applyBackup')
            page.click('#threads button')
            expect(page.locator('#reader')).to_contain_text('Saved passage ' + str(saved - 1) + ' ·')
            expect(page.locator('#reader')).not_to_contain_text(marker)
            assert not external and all(w.url.endswith("/capture.js") for w in ctx.service_workers)
        finally:
            ctx.close()
print('PASS idle lock, draft retention, backward-compatible backup and recovery of', number + 1, 'notes')
