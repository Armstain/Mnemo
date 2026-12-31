"""Load the ZIP as a temporary Firefox extension in a fresh profile."""
import time
import io
import json
from PIL import ImageGrab
import os
import subprocess
import uuid
from pathlib import Path

from selenium import webdriver
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

extension_id = 'capture-lab@mnemo.invalid'
identifier = str(uuid.uuid4())
options = webdriver.FirefoxOptions()
options.add_argument('-no-remote')
options.set_preference('signon.rememberSignons', False)
options.set_preference('signon.generation.enabled', False)
options.set_preference('extensions.webextensions.uuids', json.dumps({extension_id: identifier}))
options.binary_location = os.environ['FIREFOX']
service = Service(executable_path=os.environ['GECKODRIVER'])
with webdriver.Firefox(service=service, options=options) as driver:
    driver.set_window_size(1100, 940)
    loaded = driver.install_addon(str(Path('dist/mnemo-firefox.zip').resolve()), temporary=True)
    assert loaded == extension_id
    print('PASS Firefox accepted the temporary ZIP', flush=True)
    # Firefox rejects WebDriver navigation to moz-extension: URLs. Exercise
    # the installed page through the address bar of the disposable desktop.
    def keyboard(*args):
        subprocess.run(['xdotool', *args], check=True, timeout=8)
    url = 'moz-extension://' + identifier + '/index.html'
    # Firefox startup UI can take focus just as the first keystrokes arrive.
    # Retry navigation only, before entering any test data.
    for attempt in range(3):
        keyboard('search', '--sync', '--onlyvisible', '--class', 'firefox', 'windowfocus')
        keyboard('key', '--clearmodifiers', 'Escape', 'ctrl+l')
        time.sleep(.35)
        keyboard('type', '--clearmodifiers', '--delay', '30', url)
        keyboard('key', 'Return')
        try:
            WebDriverWait(driver, 6).until(lambda browser: browser.current_url == url)
            break
        except TimeoutException:
            if attempt == 2:
                raise
    # Firefox does not expose privileged extension DOM to Selenium.
    # Use the desktop keyboard and the visible text in the disposable X display.
    def screen():
        shot = ImageGrab.grab(xdisplay=os.environ["DISPLAY"]).convert('L')
        shot = shot.resize((shot.width * 2, shot.height * 2))
        buffer = io.BytesIO()
        shot.save(buffer, format='PNG')
        result = subprocess.run(['tesseract', 'stdin', 'stdout', '--psm', '11'],
                                input=buffer.getvalue(), capture_output=True, check=True, timeout=15)
        return ' '.join(result.stdout.decode().lower().split())

    def verify(*labels, everything=False):
        for _ in range(3):
            time.sleep(1)
            visible = screen()
            if (all if everything else any)(label in visible for label in labels):
                return
        raise AssertionError((labels, visible[:900]))

    def key(*keys):
        keyboard('key', '--clearmodifiers', '--delay', '120', *keys)

    def type_text(value):
        keyboard('type', '--delay', '25', value)

    # The text around the button. Its own label is light on dark, which the
    # recognizer cannot read. Pressing it is what proves it works.
    verify('sync with my phone', 'start with a passphrase', everything=True)
    # Start is focused as soon as the page is ready.
    key('Return')
    verify('want to remember')
    # The note is focused. Thread, category and Save follow it.
    type_text('Study article')
    key('Tab', 'Tab', 'Tab', 'Return')
    # The empty note's own question returns, and the thread is listed, only
    # once the note is saved.
    verify('want to remember', 'study article', everything=True)
    key('ctrl+r')
    # It opens by itself. Pairing covers the passphrase in this browser.
    verify('want to remember', 'study article', everything=True)
    print('PASS installed Firefox add-on, one-press start, offline save and reopen')
