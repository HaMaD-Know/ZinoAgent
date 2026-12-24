#!/usr/bin/env bash
set -euo pipefail

# Builds ZinoGen.xcframework (GGUF images, video and 3D; iOS device + simulator) from
# native/zinogen and a pinned stable-diffusion.cpp commit.
#   build-zinogen-xcframework.sh                      everything
#   build-zinogen-xcframework.sh slice iphoneos       one platform (or iphonesimulator)
#   build-zinogen-xcframework.sh assemble             joins the two finished slices
SD_COMMIT="${SD_COMMIT:-d38b39e93e556918208dbebd7c749d957ade1ed8}"
GGML_COMMIT="${GGML_COMMIT:-26f3353cd91d165d3668419079b8e79e33454747}"
MIN_IOS=17.0

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/native/zinogen"
DEST="$ROOT/native/zino-native/Frameworks/ZinoGen.xcframework"
WORK="${ZINOGEN_BUILD_DIR:-$ROOT/.build/zinogen}"
SD="$WORK/stable-diffusion.cpp"

hash_sources() { (cd "$SRC" && cat CMakeLists.txt exports.txt ./*.h ./*.cpp "$ROOT/scripts/build-zinogen-xcframework.sh") | shasum -a 256 | cut -c1-16; }
TAG="${SD_COMMIT:0:12}-$(hash_sources)"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "error: ZinoGen.xcframework must be built on macOS (run via GitHub Actions workflow)." >&2
  exit 1
fi

fetch() {
  if [[ ! -d "$SD/.git" ]]; then
    rm -rf "$SD"
    mkdir -p "$SD"
    git -C "$SD" init -q
    git -C "$SD" remote add origin https://github.com/leejet/stable-diffusion.cpp
    git -C "$SD" fetch -q --depth 1 origin "$SD_COMMIT"
    git -C "$SD" checkout -q FETCH_HEAD
    git -C "$SD" submodule update --init --depth 1 ggml
  fi
  [[ "$(git -C "$SD" rev-parse HEAD)" == "$SD_COMMIT" ]] || { echo "error: unexpected stable-diffusion.cpp commit" >&2; exit 1; }
  [[ "$(git -C "$SD/ggml" rev-parse HEAD)" == "$GGML_COMMIT" ]] || { echo "error: unexpected ggml commit" >&2; exit 1; }
}

slice() {
  local sdk="$1" platform="iPhoneOS"
  [[ "$sdk" == iphonesimulator ]] && platform="iPhoneSimulator"
  fetch
  cmake -S "$SRC" -B "$WORK/$sdk" -DZG_SD_DIR="$SD" -DZG_SD_COMMIT="${SD_COMMIT:0:10}" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$sdk" \
    -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_IOS"
  cmake --build "$WORK/$sdk" --target ZinoGen -j "$(sysctl -n hw.ncpu)"

  local fw="$WORK/slices/$sdk/ZinoGen.framework"
  rm -rf "$fw"
  mkdir -p "$fw/Headers" "$fw/Modules"
  cp "$(find "$WORK/$sdk" -type f -path '*ZinoGen.framework*' -name ZinoGen | head -1)" "$fw/ZinoGen"
  strip -x "$fw/ZinoGen"
  cp "$SRC/zinogen.h" "$fw/Headers/"
  mkdir -p "$fw/licenses"
  cp "$SD/LICENSE" "$fw/licenses/stable-diffusion.cpp.txt"
  cp "$SD/ggml/LICENSE" "$fw/licenses/ggml.txt"
  printf 'framework module ZinoGen {\n  header "zinogen.h"\n  export *\n}\n' > "$fw/Modules/module.modulemap"
  cat > "$fw/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>ZinoGen</string>
  <key>CFBundleIdentifier</key><string>com.zinoagent.ZinoGen</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>ZinoGen</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>$platform</string></array>
  <key>MinimumOSVersion</key><string>$MIN_IOS</string>
</dict></plist>
PLIST
  # Only the zg_ functions may be visible: anything else could clash with llama.xcframework.
  local leaked
  leaked="$(nm -gU "$fw/ZinoGen" | awk '{print $NF}' | grep -v '^_zg_' || true)"
  [[ -z "$leaked" ]] || { echo "error: unexpected exported symbols:"; echo "$leaked" | head -20; exit 1; } >&2
  du -sh "$fw"
}

assemble() {
  rm -rf "$DEST"
  mkdir -p "$(dirname "$DEST")"
  chmod +x "$WORK"/slices/*/ZinoGen.framework/ZinoGen
  xcodebuild -create-xcframework -framework "$WORK/slices/iphoneos/ZinoGen.framework" \
    -framework "$WORK/slices/iphonesimulator/ZinoGen.framework" -output "$DEST"
  echo "$TAG" > "$DEST/.zino-tag"
  echo "Installed $DEST ($TAG)"
}

case "${1:-all}" in
  slice) slice "$2" ;;
  assemble) assemble ;;
  all)
    if [[ -f "$DEST/.zino-tag" && "$(cat "$DEST/.zino-tag")" == "$TAG" ]]; then
      echo "ZinoGen.xcframework $TAG is already installed."
      exit 0
    fi
    slice iphoneos
    slice iphonesimulator
    assemble ;;
  *) echo "usage: $0 [all | slice iphoneos|iphonesimulator | assemble]" >&2; exit 2 ;;
esac
