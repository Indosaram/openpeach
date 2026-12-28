#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${1:-$HOME/.openpeach/native}"
mkdir -p "$OUT_DIR"

OUT_DYLIB="$OUT_DIR/libOpenPeachUIKit.dylib"

/usr/bin/clang++ \
  -std=c++17 \
  -fobjc-arc \
  -shared \
  -arch arm64 \
  -mmacosx-version-min=14.0 \
  -I"$SCRIPT_DIR" \
  -framework Foundation \
  -framework CoreGraphics \
  -framework AppKit \
  -framework QuartzCore \
  -framework WebKit \
  -install_name "@rpath/libOpenPeachUIKit.dylib" \
  -o "$OUT_DYLIB" \
  "$SCRIPT_DIR/OpenPeachDeviceConfig.mm" \
  "$SCRIPT_DIR/OpenPeachUIKitCore.mm" \
  "$SCRIPT_DIR/OpenPeachWebKitHost.mm" \
  "$SCRIPT_DIR/OpenPeachUIKit.mm"

/usr/bin/codesign --force --sign - "$OUT_DYLIB" 2>/dev/null || true
echo "$OUT_DYLIB"
