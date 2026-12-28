#!/usr/bin/env bash
set -euo pipefail
mkdir -p evidence
sudo setfacl -m u:$USER:rw /dev/kvm
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
echo "$ANDROID_HOME/platform-tools" >> "$GITHUB_PATH"
sdkmanager 'platform-tools' 'emulator' 'system-images;android-30;google_apis;x86_64' > /tmp/sdk.log
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
avdmanager create avd -n lab -k 'system-images;android-30;google_apis;x86_64' -d pixel_2 <<< no
emulator -list-avds
test -s "$ANDROID_AVD_HOME/lab.ini"
emulator -avd lab -no-window -no-audio -no-snapshot -no-boot-anim -gpu swiftshader_indirect -memory 3072 -cores 2 -camera-back none -camera-front none > /tmp/emulator.log 2>&1 &
pid=$!
for i in {1..75}; do
  if ! kill -0 "$pid"; then tail -45 /tmp/emulator.log; exit 1; fi
  if adb shell getprop sys.boot_completed 2>/dev/null | grep -q 1; then break; fi
  sleep 3
done
adb shell getprop sys.boot_completed | grep -q 1 || { tail -45 /tmp/emulator.log; exit 1; }
