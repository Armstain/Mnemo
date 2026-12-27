"""Exercise the binary in a blank, offline emulator with synthetic notes."""
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

app = 'com.mnemo.app.locallab'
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


def write():
    press('Capture. Tap for options')
    press('^Write[., ]')
    press('^Note text$')


def remove():
    press('Thread options')
    press('Delete thread')


try:
    assert shell('settings', 'get', 'global', 'airplane_mode_on').strip() == '1'
    launch()
    press('Record or type a note')
    press('^Type$')
    press('Your first thought')
    shell('input', 'text', 'Books')
    press('Save note')
    find('See my thread')
    shot('first-save')
    launch()
    find('Books')
    shot('cold-start')
    print('PASS saved offline note survives force-stop')
    write()
    shell('input', 'text', 'ReviewChapterTwo')
    time.sleep(1.5)
    launch()
    find('Books')
    write()
    find('ReviewChapterTwo')
    shot('draft-after-restart')
    print('PASS draft after force-stop')
    press('^Save$')
    find('ReviewChapterTwo')
    find('Thread options')
    shot('thread')
    remove()
    started = time.monotonic()
    launch()
    find('^Undo$', tap=True, wait=6)
    print('Undo action tapped after restart at', round(time.monotonic() - started, 2), 'seconds after delete helper')
    launch()
    find('ReviewChapterTwo')
    shot('restored')
    print('PASS restarted during Undo and restored note survives another restart')
    press('ReviewChapterTwo')
    remove()
    time.sleep(.8)
    shell('am', 'force-stop', app)
    time.sleep(8)
    launch()
    nodes = find('Books')
    assert not any('reviewchaptertwo' in label.lower() for label in nodes)
    shot('expired')
    print('PASS deletion survives force-stop after expiry')
    write()
    shell('input', 'text', 'FreshEntry')
    press('^Save$')
    press('Entry options')
    press('^Edit$')
    press('Entry text')
    shell('input', 'keyevent', 'KEYCODE_MOVE_END')
    shell('input', 'text', 'Edited')
    shell('input', 'keyevent', 'KEYCODE_BACK')
    time.sleep(.6)
    shot('entry-edit')
    press('^Save$')
    launch()
    find('FreshEntryEdited')
    print('PASS edited entry after force-stop')
    press('FreshEntry')
    press('Entry options')
    press('^Move$')
    press('Books')
    find('FreshEntryEdited')
    shot('moved')
    launch()
    press('Books')
    find('FreshEntryEdited')
    print('PASS moved entry after force-stop')
    press('Mark as done')
    find('Reopen')
    shot('completed')
    print('PASS completion')
    press('Reopen')
    launch()
    find('Books')
    print('PASS reopened after force-stop')
finally:
    shot('last')
    log = shell('logcat', '-d', '-t', '1500')
    errors = [line for line in log.splitlines() if re.search('ReactNativeJS|AndroidRuntime|Fatal signal', line)]
    (evidence / 'runtime.txt').write_text('\n'.join(errors))
    for line in errors[-20:]:
        print(line[:300])
