---
title: Studio (iOS in iOS & WSL2)
description: Run OpenPeach Studio for live SwiftUI previews, Undo, phone PWA access, Windows WSL2, and Docker.
---

OpenPeach Studio serves a SwiftUI or SpriteKit project with a live browser preview that rebuilds on every edit, complete with **Activity history, Undo, compiler error links, WebAudio SFX, and QR/PWA phone access**. Because OpenPeach compiles Swift directly to **SwiftWasm** (`.wasm`) and renders via CanvasKit + WebAudio, **no macOS or Xcode is required**.

## Start Studio Locally

```bash
bunx @openpeach/cli studio ./path/to/swiftui-project
```

By default Studio binds to `http://127.0.0.1:4173`. Files saved in your editor are detected automatically and rebuilt into the running preview.

### Share Studio with Your iPhone on LAN

Pass `--host 0.0.0.0` to expose Studio on your local Wi-Fi network:

```bash
bunx @openpeach/cli studio ./examples/powderline-game --host 0.0.0.0 --port 4173
```

- Scan the terminal QR code (or click the **QR** button in Desktop Studio) with the iPhone Camera to open Studio in Safari.
- Tap **Share -> Add to Home Screen** on iOS for a fullscreen PWA experience.
- The printed URL contains an edit key that grants change permissions; links without the key open in **Play only** mode.

## Shell Control Commands

You can inspect and modify a running Studio instance directly from the terminal (every subcommand supports `--json` and `--studio <url>`):

```bash
openpeach studio status
openpeach studio read Tricks.swift
openpeach studio edit Tricks.swift \
  --old "backflipPoints: Int = 500" \
  --new "backflipPoints: Int = 900" \
  --label "Bigger backflips"
openpeach studio edit NewView.swift --content-file /tmp/NewView.swift
openpeach studio screenshot --out /tmp/studio.png
openpeach studio tap 0.5 0.8
openpeach studio undo
```

If an edit fails to compile, Studio reverts the source file, keeps the last working app frame live, and returns the exact Swift compiler errors with file and line numbers.

## Windows + WSL2 (Ubuntu 24.04)

1. Install WSL2 Ubuntu (`wsl --install -d Ubuntu-24.04`) and enable mirrored networking in `%USERPROFILE%\.wslconfig` so your iPhone on the same Wi-Fi can reach port `4173`:

   ```ini
   [wsl2]
   networkingMode=mirrored
   ```

   Then run `wsl --shutdown` in PowerShell and reopen Ubuntu.

2. Inside WSL2 Ubuntu, install Bun, Swift (via `swiftly`), and the Swift WebAssembly SDK:

   ```bash
   curl -fsSL https://bun.sh/install | bash
   curl -L https://swiftlang.github.io/swiftly/swiftly-install.sh | bash
   swift sdk install <swift-wasm-artifactbundle-url>
   ```

3. Launch Studio bound to your LAN:

   ```bash
   bun install
   bun run packages/cli/src/cli.ts studio examples/powderline-game --host 0.0.0.0 --port 4173
   ```

## Docker (Windows Docker Desktop / Linux / VPS)

```bash
SWIFT_WASM_SDK_URL="<swift-wasm-artifactbundle-url>" \
OPENAI_API_KEY="sk-..." \
docker compose -f docker-compose.studio.yml up --build
```

Then open `http://<your-host-ip>:4173` on your iPhone or desktop browser.

## Environment Overrides

- `OPENPEACH_SWIFT_BIN` / `OPENPEACH_SWIFTC_BIN`: Override `swift` and `swiftc` executable paths on custom toolchains or Windows hosts.
- `OPENPEACH_SWIFTWASM_CACHE_DIR`: Persist prebuilt SwiftWasm SDK artifacts across runs for fast incremental hot reloads.
