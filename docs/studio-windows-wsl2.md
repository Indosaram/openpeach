# Running OpenPeach "Develop iOS in iOS" Studio on Windows & Linux

OpenPeach compiles SwiftUI and SpriteKit apps directly to **SwiftWasm** (`.wasm`) and renders them inside any modern browser (including iPhone Safari) using CanvasKit + WebAudio. **No macOS or Xcode is required.**

## Option 1: Windows + WSL2 (Ubuntu 24.04) — Fastest Local Workflow

1. Install WSL2 Ubuntu (`wsl --install -d Ubuntu-24.04`) and enable mirrored networking in `%USERPROFILE%\.wslconfig` so your iPhone on the same Wi-Fi can reach port `4173` directly:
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

3. Start OpenPeach Studio bound to your LAN:
   ```bash
   bun install
   bun run packages/cli/src/cli.ts studio examples/powderline-game --host 0.0.0.0 --port 4173
   ```

4. Scan the terminal QR code (or click the **QR** button in Desktop Studio) from your iPhone Camera to open the live Studio in Safari, then tap **Share -> Add to Home Screen** for the fullscreen iOS PWA experience.

## Option 2: Docker (Windows Docker Desktop / Linux / Cloud VPS)

```bash
SWIFT_WASM_SDK_URL="<swift-wasm-artifactbundle-url>" \
OPENAI_API_KEY="sk-..." \
docker compose -f docker-compose.studio.yml up --build
```

Then open `http://<your-host-ip>:4173` on your iPhone or desktop browser.

## Environment Overrides

- `OPENPEACH_SWIFT_BIN` / `OPENPEACH_SWIFTC_BIN`: Override `swift` / `swiftc` executable paths on custom toolchains or Windows hosts.
- `OPENPEACH_SWIFTWASM_CACHE_DIR`: Persist prebuilt SwiftWasm SDK artifacts across runs for fast incremental hot reloads.
