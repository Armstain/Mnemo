"""CI only. Install the last two Sync Lab emulator builds with a synthetic notebook."""
import os
from pathlib import Path
import runpy
import subprocess

assert os.getenv('GITHUB_ACTIONS') == 'true'
assert subprocess.check_output(['adb', 'shell', 'getprop', 'ro.kernel.qemu']).strip() == b'1'


def adb(*args):
    subprocess.run(['adb', *map(str, args)], check=True, timeout=100)


adb('shell', 'input', 'keyevent', 82)
for name in ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']:
    adb('shell', 'settings', 'put', 'global', name, 0)
adb('shell', 'svc', 'wifi', 'disable')
adb('shell', 'svc', 'data', 'disable')
adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
adb('install', '--no-streaming', next(Path('old').glob('*.apk')))
smoke = runpy.run_path('scripts/drive-pilot-smoke.py')
print('Upgrading the installed app with its existing notebook')
adb('install', '-r', '--no-streaming', next(Path('beta').glob('*.apk')))
smoke['launch']()
smoke['find']('StudyPilot')
smoke['shot']('after-upgrade')
assert smoke['shell']('settings', 'get', 'global', 'airplane_mode_on').strip() == '1'
smoke['launch']()
smoke['find']('StudyPilot')
print('PASS offline note survived the upgrade and another force-stop')
smoke['press']('Library')
smoke['find']('StudyPilot')
smoke['find']('Phone only')
smoke['shot']('offline-library')
print('PASS local storage shown in the upgraded Library')

# Read and operate the upgraded Home screen at a larger system font size.
adb('shell', 'settings', 'put', 'system', 'font_scale', '1.3')
smoke['launch']()
smoke['find']('StudyPilot')
smoke['shot']('large-font-home')
smoke['press']('Open settings')
smoke['find']('^Settings$')
smoke['shot']('large-font-settings')
print('PASS note and settings accessible by UI Automator at 130% system font scale')

# Same-version lab builds only. Never uninstall or clear an incompatible notebook.
if os.getenv('GITHUB_REF_NAME') in ['codex/mnemo-sync-phase6', 'adnan/compassionate-gates-1spnb8']:
    adb('shell', 'settings', 'put', 'system', 'font_scale', '1.0')
    for build in ['old', 'beta']:
        adb('install', '-r', '--no-streaming', next(Path(build).glob('*.apk')))
        smoke['launch']()
        smoke['find']('StudyPilot')
        assert smoke['shell']('settings', 'get', 'global', 'airplane_mode_on').strip() == '1'
        smoke['shot']('return-to-' + build)
    print('PASS offline note survived rollback to the previous phase and reinstallation of this build')
