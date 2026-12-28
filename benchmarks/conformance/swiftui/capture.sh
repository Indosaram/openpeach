#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC_DIR="$SCRIPT_DIR/SwiftUIConformanceApp"
OUT_CAPTURES_DIR="$SCRIPT_DIR/captures"
SCRATCH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oparch-swiftui-conformance.XXXXXX")"
SIM_NAME="oparch-swiftui-conformance-$$"
DEVICE_TYPE="com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro"
RUNTIME="com.apple.CoreSimulator.SimRuntime.iOS-27-2"
SIM_UDID=""

cleanup() {
  if [[ -n "$SIM_UDID" ]]; then
    echo "[capture] Shutting down and deleting temporary simulator $SIM_NAME ($SIM_UDID)..."
    xcrun simctl shutdown "$SIM_UDID" 2>/dev/null || true
    xcrun simctl delete "$SIM_UDID" 2>/dev/null || true
  fi
  rm -rf "$SCRATCH_DIR"
}
trap cleanup EXIT

mkdir -p "$SCRATCH_DIR/app" "$SCRATCH_DIR/captures" "$SCRATCH_DIR/dd" "$OUT_CAPTURES_DIR"

echo "[capture] Copying SwiftUIConformanceApp to scratch directory..."
cp -R "$APP_SRC_DIR/." "$SCRATCH_DIR/app/"

echo "[capture] Generating Xcode project via xcodegen..."
(cd "$SCRATCH_DIR/app" && xcodegen generate)

echo "[capture] Creating temporary iOS 27.2 iPhone 17 Pro simulator ($SIM_NAME)..."
SIM_UDID="$(xcrun simctl create "$SIM_NAME" "$DEVICE_TYPE" "$RUNTIME")"
echo "[capture] Created temporary simulator UDID: $SIM_UDID"

echo "[capture] Booting temporary simulator..."
xcrun simctl boot "$SIM_UDID"
xcrun simctl bootstatus "$SIM_UDID" -b

echo "[capture] Setting deterministic status bar override (9:41, wifi 3, cellular 4, 100%)..."
xcrun simctl status_bar "$SIM_UDID" override \
  --time "9:41" \
  --dataNetwork wifi \
  --wifiMode active \
  --wifiBars 3 \
  --cellularMode active \
  --cellularBars 4 \
  --batteryState charged \
  --batteryLevel 100
sleep 1

echo "[capture] Running XCUITest capture suite for all 14 SwiftUI conformance screens..."
TEST_RUNNER_CONFORMANCE_OUT_DIR="$SCRATCH_DIR/captures" \
TEST_RUNNER_CONFORMANCE_WEATHER_SOURCE="fixture" \
xcodebuild test \
  -project "$SCRATCH_DIR/app/SwiftUIConformanceApp.xcodeproj" \
  -scheme SwiftUIConformanceApp \
  -destination "id=$SIM_UDID" \
  -derivedDataPath "$SCRATCH_DIR/dd" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  -only-testing:SwiftUIConformanceUITests/SwiftUIConformanceCaptureTests/testCaptureAllConformanceScreens

echo "[capture] Copying captured PNGs to $OUT_CAPTURES_DIR..."
rm -f "$OUT_CAPTURES_DIR/"*.png
cp "$SCRATCH_DIR/captures/"*.png "$OUT_CAPTURES_DIR/"

echo "[capture] Writing manifest.json and provenance.json..."
XCODE_VERSION="$(xcodebuild -version | awk 'NR==1{v=$2} NR==2{b=$3} END{printf "%s (%s)", v, b}')"
RUNTIME_LABEL="$(xcrun simctl list runtimes | awk '/com\.apple\.CoreSimulator\.SimRuntime\.iOS-27-2/{gsub(/^[[:space:]]+/, ""); split($0, a, " - "); print a[1]; exit}')"
if [[ -z "$RUNTIME_LABEL" ]]; then
  RUNTIME_LABEL="iOS 27.2"
fi

python3 - "$SCRIPT_DIR" "$SIM_NAME" "$DEVICE_TYPE" "$RUNTIME_LABEL" "$XCODE_VERSION" <<'PY'
import datetime
import hashlib
import json
import os
import struct
import sys

script_dir, sim_name, device_type, runtime_label, xcode_version = sys.argv[1:6]
captures_dir = os.path.join(script_dir, "captures")

screens_meta = [
    ("01-tabview-liquid-glass", "TabView Liquid Glass Pill", "light", "Floating iOS 27.2 Liquid Glass TabView pill bar with active tab selection and content view."),
    ("02-navigation-stack-toolbar", "NavigationStack & Toolbar", "light", "NavigationStack with large title, toolbar action items, and Liquid Glass navigation chrome."),
    ("03-list-form-styles", "List & Form Styles", "light", "SwiftUI insetGrouped List and Form sections with headers, footers, badges, and row accessories."),
    ("04-buttons-styles-sizes", "Button Styles & Control Sizes", "light", "SwiftUI Button styles (automatic, plain, bordered, borderedProminent, borderless, glass) across control sizes."),
    ("05-toggle-stepper", "Toggle & Stepper Controls", "light", "SwiftUI Toggle switches (on/off/tinted) and Stepper controls at normal and boundary values."),
    ("06-slider-progress", "Slider & ProgressView", "light", "SwiftUI Slider controls and determinate linear / circular ProgressView indicators."),
    ("07-picker-variants", "Picker Variants", "light", "SwiftUI Picker segmented, menu, and inline variants with deterministic selections."),
    ("08-sheet-alert-presentations", "Sheet & Alert Presentations", "light", "Medium-detent sheet presentation with continuous squircle corners, drag indicator, and action buttons."),
    ("09-scrollview-safearea", "ScrollView & SafeArea Insets", "light", "ScrollView and GeometryReader reporting iPhone 17 Pro safeAreaInsets with safeAreaInset bars."),
    ("10-liquid-glass-materials", "Liquid Glass & Materials", "dark", "Liquid Glass .glassEffect() and system Material layers over a vibrant dark backdrop."),
    ("11-typography-weights-tracking", "Typography Weights & Tracking", "light", "SF Pro Dynamic Type styles, non-linear UIFont.Weight ladder, optical tracking, and multi-run text."),
    ("12-cjk-korean-japanese", "CJK Korean & Japanese Typography", "light", "Korean Hangul and Japanese Kanji/Kana mixed typography, line wrapping, and weights."),
    ("13-sf-symbols-multicolor", "SF Symbols Multicolor & Rendering Modes", "dark", "SF Symbols grid rendered in monochrome, hierarchical, palette, and multicolor modes."),
    ("14-weather-composite", "Weather Composite (Chiyoda-ku)", "dark", "Deterministic Chiyoda-ku Japanese weather composite screen (--weather-source fixture, ja_JP locale) with 7-day forecast and Liquid Glass tab bar."),
]

manifest_screens = []
provenance_captures = []

for screen_id, title, style, description in screens_meta:
    png_path = os.path.join(captures_dir, f"{screen_id}.png")
    if not os.path.isfile(png_path):
        raise SystemExit(f"ERROR: Missing captured PNG: {png_path}")
    with open(png_path, "rb") as f:
        data = f.read()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise SystemExit(f"ERROR: Invalid PNG header for {png_path}")
    width, height = struct.unpack(">II", data[16:24])
    if (width, height) != (1206, 2622):
        raise SystemExit(f"ERROR: Unexpected dimensions for {screen_id}: {width}x{height} (expected 1206x2622)")
    digest = hashlib.sha256(data).hexdigest()
    rel_png = f"captures/{screen_id}.png"
    manifest_screens.append({
        "id": screen_id,
        "title": title,
        "baselinePng": rel_png,
        "width": width,
        "height": height,
        "scale": 3,
        "sha256": digest,
        "interfaceStyle": style,
        "description": description,
    })
    provenance_captures.append({
        "id": screen_id,
        "baselinePng": rel_png,
        "sha256": digest,
        "width": width,
        "height": height,
        "scale": 3,
        "bytes": len(data),
    })

manifest = {
    "schemaVersion": 1,
    "suiteId": "swiftui-conformance",
    "framework": "swiftui",
    "device": {
        "name": "iPhone 17 Pro",
        "deviceType": device_type,
        "runtime": runtime_label,
        "width": 1206,
        "height": 2622,
        "scale": 3,
    },
    "grading": {
        "threshold": 12,
        "maxDiffPercent": 0.5,
        "ignoreTopPx": 0,
        "ignoreBottomPx": 0,
    },
    "screens": manifest_screens,
}

provenance = {
    "schemaVersion": 1,
    "suiteId": "swiftui-conformance",
    "capturedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    "source": {
        "appDir": "benchmarks/conformance/swiftui/SwiftUIConformanceApp",
        "noPlatformConditionals": True,
        "screenCount": len(manifest_screens),
    },
    "build": {
        "xcode": xcode_version,
        "projectGenerator": "xcodegen (project.yml)",
        "scheme": "SwiftUIConformanceApp",
        "bundleId": "dev.openpeach.conformance.swiftui",
    },
    "capture": {
        "simulator": {
            "name": sim_name,
            "deviceType": device_type,
            "runtime": runtime_label,
            "temporary": True,
            "deletedAfterCapture": True,
        },
        "statusBarOverride": "xcrun simctl status_bar <udid> override --time 9:41 --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100",
        "method": "XCUIScreen.main.screenshot().pngRepresentation via SwiftUIConformanceUITests (benchmarks/conformance/swiftui/capture.sh; --weather-source fixture, -AppleLanguages (ja) -AppleLocale ja_JP for 14-weather-composite)",
    },
    "captures": provenance_captures,
}

with open(os.path.join(script_dir, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2, ensure_ascii=False)
    f.write("\n")

with open(os.path.join(script_dir, "provenance.json"), "w", encoding="utf-8") as f:
    json.dump(provenance, f, indent=2, ensure_ascii=False)
    f.write("\n")

print(f"[capture] Verified {len(manifest_screens)} PNGs (1206x2622) and wrote manifest.json & provenance.json.")
PY

ls -la "$OUT_CAPTURES_DIR"
echo "[capture] Capture complete! Temporary simulator $SIM_UDID will be deleted on exit."
