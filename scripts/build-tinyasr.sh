#!/usr/bin/env bash
# Builds tinyasr (on-device speech to text, Apache-2.0) as a static library for the Android app.
# Needs Rust (rustup). No NDK needed: a static library isn't linked here; Gradle's CMake links it into
# modules/mnemo-voice. The models are downloaded by the app, so they're left out of the checkout.
set -euo pipefail

REPO=https://github.com/dkaraush/tinyasr.git
# Pinned: the app downloads model files from this same commit (lib/phone-voice-model.ts), and the
# library must read their format. Change both together.
COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
ABI=${1:-arm64-v8a}
case "$ABI" in
  arm64-v8a) TARGET=aarch64-linux-android ;;
  x86_64) TARGET=x86_64-linux-android ;;
  *) echo "unsupported ABI $ABI" >&2; exit 1 ;;
esac

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$ROOT/modules/mnemo-voice/android/src/main/cpp/tinyasr/lib/$ABI
WORK=${TINYASR_WORK:-$ROOT/node_modules/.cache/tinyasr}

if [ ! -d "$WORK/.git" ]; then
  rm -rf "$WORK"
  git clone --quiet --filter=blob:none --no-checkout "$REPO" "$WORK"
  git -C "$WORK" sparse-checkout set --no-cone /Cargo.toml /src/ /include/ /LICENSE
fi
git -C "$WORK" fetch --quiet --filter=blob:none origin "$COMMIT"
git -C "$WORK" checkout --quiet --detach "$COMMIT"

# The headers the bridge compiles against must be this commit's.
cmp -s "$WORK/include/tinyasr.h" "$ROOT/modules/mnemo-voice/android/src/main/cpp/tinyasr/include/tinyasr.h" &&
  cmp -s "$WORK/include/tinylid.h" "$ROOT/modules/mnemo-voice/android/src/main/cpp/tinyasr/include/tinylid.h" ||
  { echo "the headers in modules/mnemo-voice differ from tinyasr $COMMIT: copy them over" >&2; exit 1; }

rustup target add "$TARGET" >/dev/null
(cd "$WORK" && cargo build --quiet --release --features c-api --target "$TARGET")

mkdir -p "$OUT"
cp "$WORK/target/$TARGET/release/libtinyasr.a" "$OUT/libtinyasr.a"
echo "tinyasr $COMMIT -> $OUT/libtinyasr.a"
