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

    def verify(*labels):
        for _ in range(3):
            time.sleep(1)
            visible = screen()
            if any(label in visible for label in labels):
                return
        raise AssertionError((labels, visible[:900]))

    def key(*keys):
        keyboard('key', '--clearmodifiers', '--delay', '120', *keys)

    def type_text(value):
        keyboard('type', '--delay', '25', value)

    verify('create notebook', 'start a local notebook', 'confirm passphrase')
    # Local and Phone sync come before the passphrase fields.
    key('Tab', 'Tab', 'Tab')
    type_text('TemporaryLabWords42')
    key('Tab')
    type_text('TemporaryLabWords42')
    key('Return')
    verify('new thread', 'note or quote')
    # With the access form hidden, tab order starts at Lock, then the
    # two page tools, destination, title and note. Select the note by label
    # on the screen so this works with or without activeTab support.
    def click_label(label, offset):
        image = ImageGrab.grab(xdisplay=os.environ["DISPLAY"])
        stream = io.BytesIO()
        image.resize((image.width * 2, image.height * 2)).save(stream, format="PNG")
        rows = subprocess.check_output(['tesseract', 'stdin', 'stdout', '--psm', '11', 'tsv'],
                                       input=stream.getvalue(), timeout=15).decode().splitlines()
        for row in rows[1:]:
            columns = row.split('\t')
            if len(columns) == 12 and columns[11].lower() == label and int(columns[7]) > 200:
                x = int(columns[6]) // 2 + 12
                y = int(columns[7]) // 2 + offset
                keyboard('mousemove', str(x), str(y), 'click', '1')
                return
        raise AssertionError((label, screen()[:900]))

    click_label('quote', 42)
    type_text('Study article')
    key('Tab', 'Tab', 'Return')
    verify('saved in this browser', '1 thread')
    key('ctrl+r')
    verify('unlock your notebook', 'browser passphrase')
    key('Tab', 'Tab', 'Tab')
    type_text('TemporaryLabWords42')
    key('Return')
    verify('study article')
    print('PASS installed Firefox add-on, offline save, lock and reopen')
