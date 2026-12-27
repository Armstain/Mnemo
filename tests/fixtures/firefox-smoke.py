"""Load the ZIP as a temporary Firefox extension in a fresh profile."""
import json
import os
import subprocess
import uuid
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support import expected_conditions as ready
from selenium.webdriver.support.ui import WebDriverWait

extension_id = 'capture-lab@mnemo.invalid'
identifier = str(uuid.uuid4())
options = webdriver.FirefoxOptions()
options.add_argument('-no-remote')
options.set_preference('extensions.webextensions.uuids', json.dumps({extension_id: identifier}))
options.binary_location = os.environ['FIREFOX']
service = Service(executable_path=os.environ['GECKODRIVER'])
with webdriver.Firefox(service=service, options=options) as driver:
    loaded = driver.install_addon(str(Path('dist/mnemo-firefox.zip').resolve()), temporary=True)
    assert loaded == extension_id
    print('PASS Firefox accepted the temporary ZIP', flush=True)
    # Firefox rejects WebDriver navigation to moz-extension: URLs. Exercise
    # the installed page through the address bar of the disposable desktop.
    def keyboard(*args):
        subprocess.run(['xdotool', *args], check=True, timeout=8)
    keyboard('search', '--sync', '--onlyvisible', '--class', 'firefox', 'windowfocus')
    keyboard('key', '--clearmodifiers', 'ctrl+l')
    keyboard('type', '--delay', '15', 'moz-extension://' + identifier + '/index.html')
    keyboard('key', 'Return')
    WebDriverWait(driver, 12).until(lambda browser: browser.current_url.startswith('moz-extension:'))
    print('Opened', driver.title, flush=True)
    wait = WebDriverWait(driver, 12)

    def field(name):
        return wait.until(ready.element_to_be_clickable((By.ID, name)))

    word = 'temporary lab credential'
    field('password').send_keys(word)
    field('repeat').send_keys(word)
    field('enter').click()
    field('title').send_keys('Article')
    field('note').send_keys('Saved in Firefox')
    field('save').click()
    wait.until(ready.text_to_be_present_in_element((By.ID, 'status'), 'Saved in this browser'))
    field('lock').click()
    wait.until(ready.text_to_be_present_in_element((By.ID, 'enter'), 'Unlock'))
    field('password').send_keys(word)
    field('enter').click()
    wait.until(ready.element_to_be_clickable((By.CSS_SELECTOR, '#threads button'))).click()
    wait.until(ready.text_to_be_present_in_element((By.ID, 'reader'), 'Saved in Firefox'))
    print('PASS installed Firefox add-on, local encrypted storage and lock')
