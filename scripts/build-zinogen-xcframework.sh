#!/usr/bin/env bash
set -euo pipefail

# Builds the GGUF engines as iOS frameworks (device + simulator):
#   ZinoGen.xcframework      images, video, TripoSR   native/zinogen      + stable-diffusion.cpp
#   ZinoTrellis.xcframework  TRELLIS.2 3D             native/zinotrellis  + trellis.cpp
# Usage:
#   build-zinogen-xcframework.sh                      everything
#   build-zinogen-xcframework.sh slice iphoneos       one platform (or iphonesimulator)
#   build-zinogen-xcframework.sh assemble             joins the finished slices
SD_COMMIT="${SD_COMMIT:-d38b39e93e556918208dbebd7c749d957ade1ed8}"
SD_GGML_COMMIT="${SD_GGML_COMMIT:-26f3353cd91d165d3668419079b8e79e33454747}"
TRELLIS_COMMIT="${TRELLIS_COMMIT:-6b9d57fb556641497e5b1e09a4b6b021e9c551c5}"
TRELLIS_GGML_COMMIT="${TRELLIS_GGML_COMMIT:-f8697b33795db2ee6a2569b40853ca6aaa69f9b9}"
MIN_IOS=17.0

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/native/zino-native/Frameworks"
WORK="${ZINOGEN_BUILD_DIR:-$ROOT/.build/zinogen}"
SD="$WORK/stable-diffusion.cpp"
TRELLIS="$WORK/trellis.cpp"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "error: the engine frameworks must be built on macOS (run via GitHub Actions workflow)." >&2
  exit 1
fi

# fetch <dir> <repository> <commit> <ggml path> <ggml commit>
fetch() {
  if [[ ! -d "$1/.git" ]]; then
    rm -rf "$1"
    mkdir -p "$1"
    git -C "$1" init -q
    git -C "$1" remote add origin "https://github.com/$2"
    git -C "$1" fetch -q --depth 1 origin "$3"
    git -C "$1" checkout -q FETCH_HEAD
    git -C "$1" submodule update --init --depth 1 "$4"
  fi
  [[ "$(git -C "$1" rev-parse HEAD)" == "$3" ]] || { echo "error: unexpected $2 commit" >&2; exit 1; }
  [[ "$(git -C "$1/$4" rev-parse HEAD)" == "$5" ]] || { echo "error: unexpected ggml commit in $2" >&2; exit 1; }
}

# framework <sdk> <name> <source dir> <symbol prefix> <cmake options...>
framework() {
  local sdk="$1" name="$2" header="$3" src="$ROOT/native/$3" prefix="$4" platform="iPhoneOS"
  shift 4
  [[ "$sdk" == iphonesimulator ]] && platform="iPhoneSimulator"
  local build="$WORK/$name-$sdk" fw="$WORK/slices/$sdk/$name.framework"
  cmake -S "$src" -B "$build" "$@" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$sdk" \
    -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_IOS"
  cmake --build "$build" --target "$name" -j "$(sysctl -n hw.ncpu)"

  rm -rf "$fw"
  mkdir -p "$fw/Headers" "$fw/Modules" "$fw/licenses"
  cp "$(find "$build" -type f -path "*$name.framework*" -name "$name" | head -1)" "$fw/$name"
  strip -x "$fw/$name"
  cp "$src/$header.h" "$fw/Headers/"
  printf 'framework module %s {\n  header "%s.h"\n  export *\n}\n' "$name" "$header" > "$fw/Modules/module.modulemap"
  cat > "$fw/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>com.zinoagent.$name</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>$platform</string></array>
  <key>MinimumOSVersion</key><string>$MIN_IOS</string>
</dict></plist>
PLIST
  # Only the engine's own functions may be visible: each framework has its own copy of ggml.
  local leaked
  leaked="$(nm -gU "$fw/$name" | awk '{print $NF}' | grep -v "^_${prefix}_" || true)"
  [[ -z "$leaked" ]] || { echo "error: unexpected exported symbols in $name:"; echo "$leaked" | head -20; exit 1; } >&2
  du -sh "$fw"
}

slice() {
  fetch "$SD" leejet/stable-diffusion.cpp "$SD_COMMIT" ggml "$SD_GGML_COMMIT"
  fetch "$TRELLIS" pwilkin/trellis.cpp "$TRELLIS_COMMIT" thirdparty/ggml "$TRELLIS_GGML_COMMIT"
  framework "$1" ZinoTrellis zinotrellis zt -DZT_DIR="$TRELLIS" -DZT_COMMIT="${TRELLIS_COMMIT:0:10}"
  cp "$TRELLIS/LICENSE" "$WORK/slices/$1/ZinoTrellis.framework/licenses/trellis.cpp.txt"
  cp "$TRELLIS/thirdparty/ggml/LICENSE" "$WORK/slices/$1/ZinoTrellis.framework/licenses/ggml.txt"
  cp "$TRELLIS/thirdparty/meshoptimizer/LICENSE.md" "$WORK/slices/$1/ZinoTrellis.framework/licenses/meshoptimizer.txt"
  sed -n '1,/\*\//p' "$TRELLIS/thirdparty/xatlas/xatlas.h" > "$WORK/slices/$1/ZinoTrellis.framework/licenses/xatlas.txt"
  framework "$1" ZinoGen zinogen zg -DZG_SD_DIR="$SD" -DZG_SD_COMMIT="${SD_COMMIT:0:10}"
  cp "$SD/LICENSE" "$WORK/slices/$1/ZinoGen.framework/licenses/stable-diffusion.cpp.txt"
  cp "$SD/ggml/LICENSE" "$WORK/slices/$1/ZinoGen.framework/licenses/ggml.txt"
}

assemble() {
  local name
  mkdir -p "$DEST"
  for name in ZinoGen ZinoTrellis; do
    rm -rf "${DEST:?}/$name.xcframework"
    chmod +x "$WORK"/slices/*/"$name.framework/$name"
    xcodebuild -create-xcframework -framework "$WORK/slices/iphoneos/$name.framework" \
      -framework "$WORK/slices/iphonesimulator/$name.framework" -output "$DEST/$name.xcframework"
  done
}

case "${1:-all}" in
  slice) slice "$2" ;;
  assemble) assemble ;;
  all)
    slice iphoneos
    slice iphonesimulator
    assemble ;;
  *) echo "usage: $0 [all | slice iphoneos|iphonesimulator | assemble]" >&2; exit 2 ;;
esac
