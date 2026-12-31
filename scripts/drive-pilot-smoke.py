"""Exercise the binary in a blank, offline emulator with synthetic notes."""
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

app = 'com.mnemo.app.syncprobe'
evidence = pathlib.Path('evidence')


def shell(*args):
    return subprocess.check_output(['adb', 'shell', *map(str, args)], timeout=20).decode(errors='replace')


def shot(name):
    (evidence / (name + '.png')).write_bytes(subprocess.check_output(['adb', 'exec-out', 'screencap', '-p']))


def launch():
    shell('am', 'force-stop', app)
    print(shell('am', 'start', '-W', '-n', app + '/.MainActivity'))


def labels():
    result = {}
    shell('uiautomator', 'dump', '/sdcard/view.xml')
    data = shell('cat', '/sdcard/view.xml')
    (evidence / 'last.xml').write_text(data)
    for n in ET.fromstring(data).iter('node'):
        for k in ['text', 'content-desc']:
            label = n.get(k, '')
            if label and n.get('package') == app:
                result[label] = list(map(int, re.findall(r'\d+', n.get('bounds'))))
    return result


def find(pattern, tap=False, wait=28):
    end = time.monotonic() + wait
    while True:
        nodes = labels()
        for name, bounds in nodes.items():
            if re.search(pattern, name, re.I):
                print(('tap' if tap else 'found'), name)
                if tap:
                    x, y, r, b = bounds
                    shell('input', 'tap', (x+r)//2, (y+b)//2)
                    time.sleep(.45)
                return nodes
        if time.monotonic() > end:
            raise AssertionError((pattern, list(nodes)))
        if not shell('pidof ' + app + ' || true').strip():
            raise AssertionError('App exited')


def press(pattern):
    find(pattern, True)



assert shell('settings', 'get', 'global', 'airplane_mode_on').strip() == '1'
launch()
press('Record or type a note')
press('^Type$')
press('Your first thought')
shell('input', 'text', 'StudyPilot')
press('Save note')
find('See my thread')
launch()
find('StudyPilot')
shot('offline-note')
print('PASS offline note survived a force-stop')
# The note is drawn by the Markdown parser on the phone's own JS engine.
press('StudyPilot')
find('^Typed ·')
find('StudyPilot')
shot('thread-note')
print('PASS the thread draws its note')
launch()
find('StudyPilot')
press('Open settings')
find('^Settings$')
for _ in range(7):
    if any('Set up sync' in label for label in labels()):
        break
    shell('input', 'swipe', 500, 1460, 500, 820, 380)
    time.sleep(.7)
find('Set up sync', wait=5)
find('Off. Your notes stay', wait=5)
shot('sync-off')
print('PASS Drive is optional and starts off')
launch()
find('StudyPilot')
print('PASS opening sync settings leaves the notebook available offline')
