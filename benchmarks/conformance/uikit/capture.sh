#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC_DIR="$SCRIPT_DIR/UIKitConformanceApp"
OUT_CAPTURES_DIR="$SCRIPT_DIR/captures"
SCRATCH_DIR="/tmp/oparch-t6"
SIM_NAME="oparch-t6-uikit-conformance"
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

rm -rf "$SCRATCH_DIR"
mkdir -p "$SCRATCH_DIR/app" "$SCRATCH_DIR/captures" "$SCRATCH_DIR/dd" "$OUT_CAPTURES_DIR"

echo "[capture] Copying UIKitConformanceApp to scratch directory..."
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

echo "[capture] Running XCUITest capture suite..."
TEST_RUNNER_CONFORMANCE_OUT_DIR="$SCRATCH_DIR/captures" \
xcodebuild test \
  -project "$SCRATCH_DIR/app/UIKitConformanceApp.xcodeproj" \
  -scheme UIKitConformanceApp \
  -destination "id=$SIM_UDID" \
  -derivedDataPath "$SCRATCH_DIR/dd" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  -only-testing:UIKitConformanceUITests/UIKitConformanceCaptureTests/testCaptureAllConformanceScreens

echo "[capture] Copying captured PNGs to $OUT_CAPTURES_DIR..."
cp "$SCRATCH_DIR/captures/"*.png "$OUT_CAPTURES_DIR/"
ls -la "$OUT_CAPTURES_DIR"
echo "[capture] Capture complete! Temporary simulator $SIM_UDID will be deleted on exit."
