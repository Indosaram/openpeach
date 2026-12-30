---
title: Quick Start
description: Launch an unmodified mobile app in the browser, export a static preview, or inspect the live SceneTree.
---

## 1. Run an Unmodified Mobile App Locally

Point `openpeach run` at any React Native/Expo, SwiftUI, Capacitor, Flutter, Android/Compose, or Tauri project directory (or a `.ipa` archive):

```bash
bunx @openpeach/cli run ./your-mobile-app --device iphone-17-pro
```

Available device presets include `iphone-17-pro`, `iphone-12-pro`, `ipad-pro-11`, `pixel-9`, `macos-desktop`, and `windows-desktop`.

OpenPeach auto-detects the framework, launches a local WebSocket HMR server (`http://127.0.0.1:4173`), and renders the app inside the browser simulator workbench with:

- **SceneTree Layout Inspector**: live node hierarchy, box-model geometry, hitboxes, damage rects, and FPS/p95 HUD.
- **Mock Control Panel**: live GPS presets, runtime permissions, push notifications, network throttling, camera/photo picker, deep links, accelerometer/gyro sliders, and BLE peripherals.
- **Collaboration Toolbar**: device preset switcher, portrait/landscape rotation, Safe Area guides, PNG capture, and offline SVG QR sharing.

## 2. Try a Built-In Target

Explore the simulator workbench without pointing at a local repository:

```bash
bunx @openpeach/cli serve --target landmarks --device iphone-17-pro
```

Built-in targets: `demo`, `rn`, `swift`, `kotlin`, `landmarks`, and `rn-external`.

## 3. Export a Zero-Backend Static Preview

Compile any supported app into a static HTML/JS/Wasm directory that needs no WebSocket server:

```bash
bunx @openpeach/cli build ./your-mobile-app \
  --out ./dist-openpeach \
  --base-url /previews/demo/
```

Preview it locally or upload it directly to S3 or Cloudflare R2 using OpenPeach's built-in pure-Bun AWS SigV4 uploader:

```bash
# Serve locally
bunx @openpeach/cli share ./dist-openpeach --serve --port 4173

# Upload to S3 or Cloudflare R2
bunx @openpeach/cli share ./dist-openpeach \
  --upload r2 \
  --bucket my-previews \
  --update-manifest
```

## 4. Drive and Inspect from the Terminal

Inspect the deterministic accessibility and layout tree, trigger semantic UI actions, and capture real Skia/CanvasKit screenshots directly from the shell:

```bash
# Inspect accessibility + layout tree
bunx @openpeach/cli describe --target demo --device iphone-17-pro

# Interact by testID, label, or coordinates
bunx @openpeach/cli do tap btn-inc --target demo
bunx @openpeach/cli do type task-input --value "Ship v1" --target demo

# Capture a deterministic PNG screenshot
bunx @openpeach/cli screenshot --target demo --out /tmp/screen.png
```

## Next Steps

- [Supported Frameworks](/openpeach/docs/guides/frameworks/) — details on React Native/Expo, SwiftUI/SwiftWasm, Capacitor, and Flutter.
- [Studio (iOS in iOS & WSL2)](/openpeach/docs/guides/studio/) — live SwiftUI editing with Undo and phone PWA access.
- [Static Previews & CI](/openpeach/docs/guides/static-previews-ci/) — one-command GitHub Actions PR preview workflows.
