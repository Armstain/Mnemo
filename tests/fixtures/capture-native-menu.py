"""Exercise the browser's native menu against a disposable, offline page."""
import io
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from PIL import ImageGrab
from playwright.sync_api import expect, sync_playwright

root = Path('dist/capture/chromium').resolve()
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'


def click_save_page():
    for _ in range(4):
        time.sleep(.6)
        image = ImageGrab.grab(xdisplay=os.environ['DISPLAY'])
        data = io.BytesIO()
        image.resize((image.width * 2, image.height * 2)).save(data, format='PNG')
        rows = subprocess.check_output(['tesseract', 'stdin', 'stdout', '--psm', '11', 'tsv'],
                                       input=data.getvalue(), timeout=15).decode().splitlines()
        words = [row.split('\t') for row in rows[1:] if len(row.split('\t')) == 12 and row.split('\t')[-1].strip()]
        for i, word in enumerate(words):
            if word[-1].lower() != 'mnemo':
                continue
            if 'page' not in [w[-1].lower() for w in words[max(0, i-4):i]]:
                continue
            x, y = int(word[6]) // 2 + 7, int(word[7]) // 2 + 5
            subprocess.run(['xdotool', 'mousemove', str(x), str(y), 'click', '1'], check=True)
            return
    raise AssertionError('Missing native Save page to Mnemo command: ' + ' '.join(w[-1] for w in words)[:500])


with TemporaryDirectory() as folder, sync_playwright() as runner:
    ctx = runner.chromium.launch_persistent_context(folder, executable_path=os.environ['BRAVE'], headless=False,
        args=['--disable-extensions-except=' + str(root), '--load-extension=' + str(root),
              '--window-size=1120,850', '--window-position=0,0'])
    try:
        if not ctx.service_workers:
            ctx.wait_for_event('serviceworker')
        page = ctx.new_page()
        page.route('https://example.test/**', lambda route: route.fulfill(
            content_type='text/html', body='<title>Notes test</title><p>Disposable reading page</p>'))
        page.goto('https://example.test/article?private=yes#fragment')
        page.bring_to_front()
        page.wait_for_timeout(1200)
        with ctx.expect_page(timeout=40000) as opened:
            page.mouse.click(170, 120, button='right')
            click_save_page()
        view = opened.value
        expect(view.locator('#status')).to_contain_text('review')
        assert view.url == origin
        view.fill('#password', 'temporary test words')
        view.fill('#repeat', 'temporary test words')
        view.click('#enter')
        expect(view.locator('#url')).to_have_value('https://example.test/article')
        expect(view.locator('#title')).to_have_value('Notes test')
        view.click('#save')
        expect(view.locator('#status')).to_have_text('Saved in this browser.')
        print('PASS real Brave context menu, private preview and save')
    finally:
        ctx.close()
