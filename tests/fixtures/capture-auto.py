"""Install with a synthetic identity and Drive. Run without a sync tab."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from playwright.sync_api import expect, sync_playwright

url = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'temporary extension profile'
payload = json.load(sys.stdin)
expect.set_options(timeout=25000)
options = {'executable_path': os.environ['BRAVE']} if os.getenv('BRAVE') else {'channel': 'chromium'}

def install():
    ctx = runner.chromium.launch_persistent_context(str(profile), headless=True, **options,
        args=['--disable-extensions-except=' + str(root), '--load-extension=' + str(root)])
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    assert worker.url == url.replace('index.html', 'capture.js')
    # A browser may announce its worker before initializing the extension
    # bindings. Wait for the installed listener before seeding fake Drive.
    for _ in range(150):
        if worker.evaluate("typeof globalThis.pressMenu === 'function' && !!globalThis.chrome?.storage?.session"):
            return ctx, worker
        ctx.pages[0].wait_for_timeout(100)
    raise AssertionError('Background menu listener did not initialize')

def open_view():
    p = ctx.new_page()
    p.goto(url)
    return p

def wait_state(state, expected=None):
    ctx.pages[0].wait_for_timeout(120)
    for _ in range(200):
        if worker.evaluate("async () => (await chrome.storage.session.get('state')).state") == state:
            if expected is None or len(files()) == expected:
                return
        ctx.pages[0].wait_for_timeout(100)
    raise AssertionError('Worker did not reach ' + state)

def menu(kind):
    worker.evaluate("""kind => pressMenu({menuItemId:kind, pageUrl:'https://example.org/read?p=2&token=secret#private',
                    linkUrl:'https://example.net/link?item=1&fbclid=private', selectionText:'Passage · বই'},
                    {title:'Study material'})""", kind)

def files():
    return worker.evaluate("async () => (await chrome.storage.local.get('files')).files")

def forget(page):
    expect(page.locator('#lock')).to_be_hidden()
    page.click('#more')
    page.click('#remembered summary')
    page.click('#forget')
    expect(page.locator('#forgetText')).to_contain_text('browser passphrase')
    page.click('#forgetYes')
    expect(page.locator('#enter')).to_have_text('Unlock')

with tempfile.TemporaryDirectory() as tmp, sync_playwright() as runner:
    root = Path(tmp) / 'unpacked'
    profile = Path(tmp) / 'profile'
    shutil.copytree('dist/capture/chromium', root)
    script = root / 'capture.js'
    script.write_text(Path('tests/fixtures/capture-worker.js').read_text() + '\n' + script.read_text())
    ctx, worker = install()
    worker.evaluate('seed => chrome.storage.local.set(seed)', {'account':payload['account'], 'files':payload['files']})
    page = ctx.new_page()
    page.goto(url + '#sync')
    page.set_input_files('#pairFile', {'name': 'phone.json', 'mimeType': 'application/json', 'buffer': payload['phone'].encode()})
    page.fill('#code', payload['code'])
    page.fill('#password', password)
    page.fill('#repeat', password)
    page.click('#enter')
    expect(page.locator('#threads .name')).to_have_count(1)
    assert not worker.evaluate("chrome.alarms.getAll()")
    page.click('#more')
    page.click('#trustLabel')
    page.click('#enableTrust')
    expect(page.locator('#status')).to_contain_text('Syncing automatically')
    wait_state('synced')
    expect(page.locator('#summary')).to_have_text('Synced')
    assert worker.evaluate('silent === 1 && pickers === 0')
    assert worker.evaluate("async () => (await chrome.alarms.get('mnemo-pull')).periodInMinutes") == 30
    page.close()
    count = len(files())
    menu('selection')
    wait_state('synced', count + 1)
    menu('selection')
    for _ in range(100):
        if worker.evaluate("async () => !!(await chrome.storage.session.get('repeatSave')).repeatSave"):
            break
        ctx.pages[0].wait_for_timeout(50)
    else:
        raise AssertionError('Repeat save not acknowledged')
    assert len(files()) == count + 1, 'Repeat created a second batch'
    page = open_view()
    expect(page.locator('#capture')).to_be_visible()
    expect(page.locator('#status')).to_contain_text('Already saved')
    page.select_option('#category', 'ideas')
    page.fill('#note', 'Automatic from toolbar')
    page.click('#save')
    expect(page.locator('#status')).to_contain_text('Saved ')
    page.close()
    wait_state('synced', count + 2)
    assert worker.evaluate('pickers === 0')
    ctx.close()

    # The CryptoKey survives restart. The in-memory token must not.
    ctx, worker = install()
    page = open_view()
    expect(page.locator('#capture')).to_be_visible()
    expect(page.locator('#threads .meta').first).to_contain_text('Ideas')
    page.close()
    wait_state('synced')
    assert worker.evaluate('silent >= 1 && pickers === 0')
    worker.evaluate("async () => {self.deny=true; await chrome.storage.session.remove('drive')}")
    menu('link')
    wait_state('reconnect')
    assert len(files()) == count + 2
    worker.evaluate("async () => {self.deny=false; self.wrong=true; await chrome.storage.session.remove('state'); wakeAlarm({name:'mnemo-pull'})}")
    wait_state('reconnect')
    assert len(files()) == count + 2
    worker.evaluate("() => {self.wrong=false; wakeAlarm({name:'mnemo-pull'})}")
    wait_state('synced', count + 3)
    assert worker.evaluate('pickers === 0')
    page = open_view()
    expect(page.locator('#summary')).to_have_text('Synced')
    page.fill('#note', 'Unfinished in the popup')
    forget(page)
    assert not worker.evaluate("chrome.alarms.getAll()")
    assert not worker.evaluate("chrome.storage.session.get('drive')")
    with ctx.expect_page() as created:
        menu('page')
    review = created.value
    expect(review.locator('#status')).to_contain_text('review')
    assert 'example.org' not in review.url
    review.fill('#password', password)
    review.click('#enter')
    expect(review.locator('#url')).to_have_value('https://example.org/read?p=2')
    # A right-click preview must not replace the note left in the popup.
    review.fill('#note', 'Typed in the preview')
    assert len(files()) == count + 3
    review.close()
    popup = open_view()
    popup.fill('#password', password)
    popup.click('#enter')
    expect(popup.locator('#note')).to_have_value('Unfinished in the popup')
    popup.close()
    page.click('#local')
    page.click('#withPass')
    page.fill('#password', password)
    page.fill('#repeat', password)
    page.click('#enter')
    page.click('#more')
    page.click('#trustLabel')
    page.click('#enableTrust')
    expect(page.locator('#remembered')).to_be_visible()
    page.close()
    assert not worker.evaluate('chrome.alarms.getAll()')
    menu('selection')
    wait_state('local')
    page = open_view()
    expect(page.locator('#summary')).to_be_hidden()
    expect(page.locator('#threads .name')).to_have_count(1)
    assert len(files()) == count + 3
    forget(page)
    print(json.dumps(files()))
    ctx.close()
