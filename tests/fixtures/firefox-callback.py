"""Ask an installed test add-on for its public callback. Never launch an authorization request."""
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
import uuid
from zipfile import ZipFile

from selenium import webdriver
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

manifest = json.loads(Path('dist/capture/firefox/manifest.json').read_text())
assert 'identity' in manifest['permissions']
extension_id = manifest['browser_specific_settings']['gecko']['id']
identity = str(uuid.uuid4())
options = webdriver.FirefoxOptions()
options.binary_location = os.environ['FIREFOX']
options.set_preference('extensions.webextensions.uuids', json.dumps({extension_id: identity}))
service = Service(executable_path=os.environ['GECKODRIVER'])
with TemporaryDirectory() as tmp, webdriver.Firefox(service=service, options=options) as driver:
    fixture = Path(tmp) / 'callback.zip'
    # Keep only the identity permission in this temporary probe. No host
    # permissions or network requests. This probe never enters a shipped ZIP.
    with ZipFile(fixture, 'w') as package:
        package.writestr('manifest.json', json.dumps({
            'manifest_version': 3, 'name': 'Capture callback test', 'version': '1.0',
            'permissions': ['identity'], 'browser_specific_settings': manifest['browser_specific_settings'],
            'background': {'scripts': ['probe.js']},
        }))
        package.writestr('probe.js', """
          browser.tabs.create({url: browser.runtime.getURL('callback.html') +
            '#' + encodeURIComponent(browser.identity.getRedirectURL())});
        """)
        package.writestr('callback.html', '<!doctype html><title>Callback test</title>')
    assert driver.install_addon(str(fixture), temporary=True) == extension_id
    WebDriverWait(driver, 20).until(lambda d: len(d.window_handles) > 1)
    driver.switch_to.window(driver.window_handles[-1])
    WebDriverWait(driver, 15).until(lambda d: d.current_url.startswith('moz-extension://'))
    callback = unquote(urlsplit(driver.current_url).fragment)
    assert re.fullmatch(r'https://[a-z0-9-]+\.extensions\.allizom\.org/', callback)
    print('Public Firefox callback', callback, flush=True)
    with open(os.environ['GITHUB_ENV'], 'a') as output:
        print('TEST_FIREFOX_CALLBACK=' + callback, file=output)
