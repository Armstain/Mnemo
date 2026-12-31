"""Restore an installed Capture Lab backup into an empty, offline browser profile."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

extension = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
secret = 'Disposable test password 123'
note = 'Private bilingual thought · বই পড়ি'
title = 'Disposable article'
source = 'https://example.org/research'


def start(engine, user_dir):
    options = {'executable_path': os.environ['BRAVE']} if engine == 'brave' else {'channel': 'chromium'}
    return runner.chromium.launch_persistent_context(
        user_dir, offline=True, headless=True, **options,
        args=['--disable-extensions-except=' + extension, '--load-extension=' + extension])


def preview(page, raw, password=secret):
    page.set_input_files('#backupFile', {'name': 'test.mnemo-local', 'mimeType': 'application/octet-stream',
                                         'buffer': raw})
    page.fill('#backupPass', password)
    page.press('#backupPass', 'Enter')


def export(page):
    page.goto(origin)
    expect(page.locator('#restoreTab')).to_be_visible()
    page.click('#withPass')
    page.fill('#password', secret)
    page.fill('#repeat', secret)
    page.press('#repeat', 'Enter')
    page.fill('#title', title)
    page.fill('#note', note)
    page.click('#addLink')
    page.fill('#url', source)
    page.click('#save')
    expect(page.locator('#status')).to_contain_text('Saved in this browser')
    page.click('#more')
    page.click('#backup summary')
    with page.expect_download() as download:
        page.click('#exportBackup')
    raw = download.value.path().read_bytes()
    assert all(text.encode() not in raw for text in (secret, title, note, source))
    return raw


def recover(ctx, raw):
    page = ctx.new_page()
    page.goto(origin)
    with ctx.expect_page() as tab:
        page.click('#restoreTab')
    restore = tab.value
    restore.set_default_timeout(15000)
    expect(restore.locator('#restoreForm')).to_be_visible()
    for bad, password in [(raw, 'wrong password'), (raw[:-1], secret), (raw[:10], secret),
                          (raw[:-1] + bytes([raw[-1] ^ 1]), secret)]:
        preview(restore, bad, password)
        expect(restore.locator('#status')).to_contain_text('Nothing was restored')
        expect(restore.locator('#applyBackup')).to_be_hidden()
    preview(restore, raw)
    expect(restore.locator('#counts')).to_contain_text('1 thread · 1 note')
    restore.click('#cancelBackup')
    expect(restore.locator('#restoreForm')).to_be_visible()
    preview(restore, raw)
    expect(restore.locator('#applyBackup')).to_be_visible()
    competing = ctx.new_page()
    competing.goto(origin + '#restore')
    preview(competing, raw)
    expect(competing.locator('#applyBackup')).to_be_visible()
    restore.click('#applyBackup')
    expect(restore.locator('#threads .name')).to_have_text(title)
    competing.click('#applyBackup')
    expect(competing.locator('#status')).to_contain_text('Nothing was replaced')
    restore.click('#lock')
    expect(restore.locator('#status')).to_contain_text('already exists')
    page.reload()
    expect(page.locator('#restoreTab')).to_be_hidden()
    expect(page.locator('#enter')).to_have_text('Unlock')
    page.fill('#password', secret)
    page.press('#password', 'Enter')
    page.click('#threads .name')
    expect(page.locator('#reader')).to_contain_text(note)
    expect(page.locator('#reader a')).to_have_attribute('href', source)
    page.click('#append')
    page.fill('#note', 'After restore')
    page.click('#save')
    expect(page.locator('#status')).to_contain_text('Saved in this browser')
    page.reload()
    page.fill('#password', secret)
    page.press('#password', 'Enter')
    page.click('#threads .name')
    expect(page.locator('#reader')).to_contain_text('After restore')
    expect(page.locator('#reader')).to_contain_text(note)


with sync_playwright() as runner:
    targets = ('chromium', 'brave') if os.getenv('BRAVE') else ('chromium',)
    for engine in targets:
        traffic = []
        for mode in ('create', 'restore'):
            with TemporaryDirectory() as folder:
                context = start(engine, folder)
                context.on('request', lambda r: traffic.append(r.url) if r.url.startswith('http') else None)
                try:
                    if mode == 'create':
                        backup = export(context.new_page())
                    else:
                        recover(context, backup)
                    assert all(w.url.endswith("/capture.js") for w in context.service_workers)
                finally:
                    context.close()
        assert not traffic
        print('PASS', engine, 'offline backup, wrong passphrase, tamper, cancel, restore race, append and reopen')
