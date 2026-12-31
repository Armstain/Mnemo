"""Read the QR pixels in an installed test extension and relay to the phone adapter."""
import io
import json
import os
import shutil
import tempfile
from pathlib import Path
from PIL import Image
from playwright.sync_api import expect, sync_playwright
import zxingcpp

url = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html#sync'
seed = json.loads(input())
options = {'executable_path': os.environ['BRAVE']} if os.getenv('BRAVE') else {'channel': 'chromium'}
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as runner:
    root = Path(tmp) / 'extension'
    shutil.copytree('dist/capture/chromium', root)
    script = root / 'capture.js'
    harness = Path('tests/fixtures/capture-worker.js').read_text()
    # Only the foreground test page may show the simulated account picker.
    harness = harness.replace('self.pickers++; throw Error();', "self.pickers++; if (typeof document === 'undefined') throw Error();")
    script.write_text(harness + '\n' + script.read_text())
    ctx = runner.chromium.launch_persistent_context(str(Path(tmp) / 'user'), headless=True, **options,
        args=['--disable-extensions-except=' + str(root), '--load-extension=' + str(root)])
    page = ctx.new_page()
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)
    page.clock.install()
    page.goto(url)
    page.evaluate('seed => chrome.storage.local.set(seed)', {'account': seed['account'], 'files': seed['files']})
    page.check('#remember')
    page.click('#connect')
    expect(page.locator('#qr')).to_be_visible()
    expect(page.locator('#access')).to_be_hidden()
    assert page.evaluate('pickers === 1')
    pic = page.locator('#qr').screenshot()
    result = zxingcpp.read_barcode(Image.open(io.BytesIO(pic)))
    assert result and result.valid
    # Losing the connection for a moment keeps the same QR waiting.
    page.evaluate('() => { self.drop = 2; }')
    page.wait_for_function('() => self.drop === 0')
    page.wait_for_timeout(500)
    expect(page.locator('#qr')).to_be_visible()
    expect(page.locator('#remaining')).to_contain_text('Waiting for approval')
    print(result.text, flush=True)
    response = json.loads(input())
    expect(page.locator('#number')).to_have_text(response['number'])
    page.evaluate('files => chrome.storage.local.set({files})', response['files'])
    page.click('#more')
    expect(page.locator('#remembered')).to_be_visible()
    page.wait_for_function("async () => (await chrome.storage.session.get('state')).state === 'synced'")
    expect(page.locator('#summary')).to_have_text('Synced')
    expect(page.locator('#threads .name')).to_have_count(1)
    page.reload()
    expect(page.locator('#threads .name')).to_have_count(1)
    page.click('#more')
    page.click('#remembered summary')
    page.click('#forget')
    expect(page.locator('#forgetText')).to_contain_text('phone or recovery code')
    page.click('#forgetYes')
    expect(page.locator('#heading')).to_have_text('Unlock with your phone')
    page.click('#connect')
    expect(page.locator('#qr')).to_be_visible()
    page.clock.fast_forward(121000)
    expect(page.locator('#qr')).to_be_hidden()
    expect(page.locator('#remaining')).to_contain_text('expired')
    page.click('#refreshQR')
    expect(page.locator('#qr')).to_be_visible()
    assert page.evaluate('pickers === 1')
    page.click('#useCode')
    expect(page.locator('#password')).to_be_hidden()
    page.fill('#code', seed['code'])
    page.click('#enter')
    expect(page.locator('#threads .name')).to_have_count(1)
    expect(page.locator('#status')).to_contain_text('Phone connected')
    page.fill('#note', 'Pending from temporary pairing')
    page.click('#save')
    expect(page.locator('#summary')).to_have_text('1 change waiting')
    page.click('#lock')
    page.click('#connect')
    page.click('#useCode')
    page.fill('#code', seed['code'])
    page.click('#enter')
    expect(page.locator('#summary')).to_have_text('Synced')
    expect(page.locator('#threads .name')).to_have_count(2)
    ctx.close()
