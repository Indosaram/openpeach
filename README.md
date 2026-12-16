# OpenPeach

**An open-source, Bun-powered clean-room mobile UI simulator that runs unmodified React Native/Expo and SwiftUI apps in the browser — without booting a mobile OS VM.**

![OpenPeach Live Simulator Demo](docs/assets/openpeach-demo.gif)

Instead of emulating an entire mobile operating system and streaming compressed video frames, OpenPeach replaces the platform at the **framework and compositor boundary**. React Native/Expo and SwiftUI (compiled to SwiftWasm) lower into a single deterministic `SceneTree` IR, rendered with **CanvasKit/Skia** in the browser and verified against real iOS Simulator baselines at **`< 1.0%` RGBA pixel diff across 16 unmodified upstream apps** (10 core + 6 complex apps with 0-line git diff).

> OpenPeach is an independent MIT-licensed clean-room implementation inspired by the public architectural concepts in the [Peach white paper](https://peachsim.com/why). It contains no proprietary code, private frameworks, or binary assets from Apple, Google, or Peach.

## Visual Showcase

| Live RN / Expo + Mock Control Panel | Live SwiftUI (SwiftWasm) | Static Share Preview (Zero-Server) |
| :---: | :---: | :---: |
| ![React Native / Expo Simulator](docs/assets/simulator-rn-expo.png) | ![SwiftUI Landmarks Simulator](docs/assets/simulator-swiftui.png) | ![Static Share Preview](docs/assets/static-share-preview.png) |
| Unmodified Expo app with iPhone 17 Pro bezel, Simulator Chrome, and interactive Mock Control Panel (GPS, Notifications, Network, BLE/Sensors). | Unmodified `SwiftUI-Landmarks` compiled to SwiftWasm and rendered via CanvasKit/Skia in the browser. | Self-contained `openpeach build` export served via `openpeach share --serve` at `/previews/demo/` with zero WebSocket server required. |

## Architecture

```mermaid
flowchart LR
  subgraph Apps["Unmodified Mobile Apps (0-Line Git Diff)"]
    RN["React Native / Expo\n(.tsx / .js)"]
    SW["SwiftUI\n(.swift)"]
  end

  subgraph Toolchains["Framework-Boundary Compilers & Bridges"]
    BB["Bun Bundler & Custom React Reconciler\n+ Unified Expo / OS Bridge Registry"]
    SWW["SwiftWasm Compiler (-Osize --strip-all)\n+ Clean-Room SwiftUI / UIKit / CoreMotion / BLE"]
  end

  IR["Unified Deterministic SceneTree IR\n(Flexbox Layout · Theme Tokens · Hit-Testing)"]
  SKIA["CanvasKit / Skia Compositor\n(OffscreenCanvas Worker + C++20 bun:ffi / Rust Wasm)"]

  subgraph Delivery["Interactive Runtime, Sharing & Verification"]
    LIVE["Live Browser Simulator\n(WebSocket HMR · Mock Control Panel · .oprec)"]
    STATIC["Static Share Preview\n(openpeach build · --serve · S3 / R2 SigV4)"]
    CI["16-App Parity CI\n(ubuntu-latest + macos-15 · <1.0% RGBA Diff)"]
  end

  RN --> BB --> IR
  SW --> SWW --> IR
  IR --> SKIA
  SKIA --> LIVE
  SKIA --> STATIC
  SKIA --> CI
```

## How It Works

1. **React Native & Expo Runtime (`packages/react-native`)** — Custom `react-reconciler` host, Bun-native project resolver and bundler, clean-room primitives (`View`, `Text`, `TouchableOpacity`, `Pressable`, `TextInput`, `ScrollView`, `FlatList`, `StyleSheet`, `Animated.spring`, modals, alerts, navigation), and live OS/Expo bridges (`expo-location`, `expo-image-picker`, permissions, deep links, `AsyncStorage`, `SecureStore`).
2. **SwiftUI → SwiftWasm Pipeline (`swift/`, `packages/core/src/swiftwasm-*.ts`)** — Scans arbitrary SwiftUI projects, compiles them to browser-ready `.wasm` with a **content-hashed shared SwiftWasm cache + cross-process build lock** (sub-50ms warm cache hits, 169× faster warm static exports), and lowers SwiftUI views into the shared `SceneTree` IR alongside clean-room `UIKit`, `SwiftUI` (including `.glassEffect()`), `CoreAnimation`, and `Foundation` modules.
3. **Shared `SceneTree` → CanvasKit/Skia Compositor (`packages/core`, `native/engine`, `native/wasm-engine`, `packages/web`)** — Deterministic Flexbox layout, **73 built-in SF Symbols vector paths** (`packages/core/src/sf-symbols.ts`), **cross-platform font metric calibration** (Inter / JetBrains Mono fallback calibration on Linux/CI without affecting native macOS SF Pro parity), `FrameLoop`, scroll physics, focus and gesture managers, tile-backed `MapView` with offline fallback, Light/Dark semantic theme tokens, Dynamic Type scaling, C++20 `bun:ffi` kernels (`libopenpeach_engine.dylib`), and a Rust `wasm32` engine (`openpeach_engine.wasm`).
4. **Calibrated Multi-Device Presets & Collaboration Toolbar (`packages/core/src/device-presets.ts`, `packages/web`)** — Switch viewports, safe-area insets, cutouts, and chrome across `iphone-17-pro` (`402×874 @3x`, Dynamic Island), `ipad-pro-11` (`834×1194 @2x`, Split View), and `pixel-9` (`412×915 @2.625x`, punch-hole & gesture bar), paired with a **SceneTree Layout Inspector, live FPS/p95 HUD, and Collaboration Toolbar** (portrait/landscape rotation, Safe Area guides, 1-click PNG capture, and offline pure-SVG QR share).
5. **Interactive Simulator Mock Control Panel & Framework-Split Static Exports (`packages/web`, `packages/cli`)** — Live-override GPS presets (`Seoul`, `Joshua Tree`, `Tokyo`, or custom coordinates), toggle runtime permissions (`location`, `camera`, `mediaLibrary`), inject mock image picker photos or custom uploads, fire deep-link URLs, inspect the live native bridge call log, and export **framework-split static runtimes** (`openpeach-browser-runtime-rn.js` −11.5%, `openpeach-browser-runtime-swiftui.js` −66.3% vs unified runtime).
6. **CPU-Only Scene Streaming, `.oprec` Recording & QA (`packages/streaming`, `packages/qa`, `packages/detox`)** — Streams incremental scene diffs over WebSockets (1 controller + N spectators) with an adaptive `PlayoutBuffer` (capped at `50ms`, idle bypass), records zero-pixel `.oprec` sessions with **Go-Live Resume**, and ships a `< 1.0%` RGBA pixel-diff grader plus a Detox-compatible test driver.

## Verified 10-App Pixel Parity Benchmark

OpenPeach is graded against real **iOS 27.2 Simulator (`1206×2622 @3x`)** baselines across 10 unmodified open-source apps (5 React Native/Expo + 5 SwiftUI) pinned in `benchmarks/external-apps-manifest.json`. Every app passes the `< 1.0%` RGBA pixel-diff bar (per-channel threshold `12`, `3,162,132` pixels per frame; average diff **`0.5811%`**, max diff **`0.9114%`**):

| App | Framework | Upstream Source | RGBA Diff % | Status |
| :--- | :--- | :--- | ---: | :--- |
| Expo Blank | React Native / Expo | `expo/examples` (`blank`) | `0.32%` | PASS |
| Expo StickerSmash | React Native / Expo | `expo/examples` (`stickersmash`) | `0.40%` | PASS |
| Expo TypeScript Starter | React Native / Expo | `expo/typescript-starter-example` | `0.65%` | PASS |
| React Native Calculator | React Native | `shubhu3dev/react-native-calculator` | `0.86%` | PASS |
| Expo React Navigation | React Native / Expo | `expo/examples` (`with-react-navigation`) | `0.91%` | PASS |
| HackingWithSwift iExpense | SwiftUI | `twostraws/HackingWithSwift` (`project7`) | `0.17%` | PASS |
| HackingWithSwift BucketList | SwiftUI | `twostraws/HackingWithSwift` (`project14`) | `0.22%` | PASS |
| HackingWithSwift CupcakeCorner | SwiftUI | `twostraws/HackingWithSwift` (`project10`) | `0.63%` | PASS |
| SwiftUI Landmarks | SwiftUI | `iamageo/SwiftUI-Landmarks` | `0.79%` | PASS |
| HackingWithSwift WeSplit | SwiftUI | `twostraws/HackingWithSwift` (`project1`) | `0.86%` | PASS |

The CI suite (`bun run bench:ci`) also verifies a live headless Chrome E2E render (`0` console errors, `0` page exceptions) and a synthetic regression check (`2.5%` pixel perturbation caught and rejected).

## Quick Start (Bun)

**Requirements:** [Bun](https://bun.sh) (workspace runtime and test runner). Optional toolchains for native/cross-platform targets: CMake + C++20 compiler (`build:native`), Rust `wasm32-unknown-unknown` (`build:wasm`), Swift 6 (`test:swift` / SwiftWasm), and `kotlinc` + JVM (`test:kotlin`).

```bash
# Install dependencies
bun install

# 1. Build the native C++20 compositor library (libopenpeach_engine.dylib)
bun run build:native

# 2. Run the Bun test suite across core, react-native, streaming, web, qa, and detox
bun test

# 3. Point OpenPeach at any React Native/Expo or SwiftUI project directory (with live HMR)
bun packages/cli/src/cli.ts run ./examples/rn-app --device iphone-17-pro

# 4. Or launch the built-in simulator host (http://127.0.0.1:4173)
bun run serve
```

### Bun CLI Reference (`bunx openpeach` / `openpeach`)

OpenPeach ships as a single Bun-powered package (`bunx openpeach`) with zero `node`/`npm`/`npx` dependencies:

```bash
# Auto-detect a React Native/Expo or SwiftUI project and launch with live WebSocket HMR
bunx openpeach run <dir> [--port 4173] [--no-hmr] [--device iphone-17-pro|ipad-pro-11|pixel-9]

# Export a 100% self-contained static HTML/JS/Wasm preview (zero server required)
bunx openpeach build <dir> [--out ./dist-openpeach] [--base-url ./] [--preview-id <id>] [--device iphone-17-pro]

# Serve a static export locally (zero-cost) or upload to S3 / Cloudflare R2 via native SigV4
bunx openpeach share <dir-or-dist> --serve [--port 4173]
bunx openpeach share <dir-or-dist> --s3 s3://<bucket>/<prefix> [--endpoint <url>] [--public-url <url>]

# Start the HTTP + WebSocket scene streaming hub for a built-in target
bunx openpeach serve [--port 4173] [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device iphone-17-pro|ipad-pro-11|pixel-9]

# Compile a SwiftUI project into a stripped browser-ready .wasm binary
bunx openpeach build-swiftwasm [--project <dir>] [--out <file.wasm>] [--force]

# Run deterministic headless QA replay
bunx openpeach test [--device iphone-17-pro|ipad-pro-11|pixel-9]

# Record and replay zero-pixel .oprec sessions with Go-Live Resume
bunx openpeach record [--out /tmp/session.oprec] [--device iphone-17-pro|ipad-pro-11|pixel-9]
bunx openpeach replay /tmp/session.oprec

# Print the rendered accessibility tree as JSON
bunx openpeach inspect [--target demo|rn|swift|kotlin|landmarks|rn-external] [--device iphone-17-pro|ipad-pro-11|pixel-9]
```

## 2-Tier GitHub Actions CI (`.github/workflows/ci.yml`)

- **Tier 1 (`ubuntu-latest`, every PR & push to `main`)**: Runs Bun-only (`oven-sh/setup-bun@v2`) unit & integration suites across `core`, `react-native`, `web`, `cli`, and `qa`, builds & smoke-tests the `bunx openpeach` tarball (`bun run build:cli` + `bun pm pack`), verifies `openpeach build` static export, and posts a fork-safe sticky PR summary via `packages/qa/src/pr-comment.ts` (falling back to `$GITHUB_STEP_SUMMARY` on read-only fork tokens, with zero paid secrets required).
- **Tier 2 (`macos-15`, nightly `schedule`, `workflow_dispatch`, `run-macos-parity` PR label, or `main` push)**: Runs `bun run test:swift` and the full 16-app unmodified external parity matrix (`packages/qa/test/c4-sixteen-app-benchmark.test.ts`) enforcing `< 1.0%` RGBA pixel diff and 0-line git diff, uploads visual diff artifacts on failure, and posts sticky PR diff comments.

Additional workspace scripts in `package.json`:

- `bun run build:wasm` — Compile `native/wasm-engine` (Rust) to `packages/web/public/openpeach_engine.wasm`.
- `bun run test:swift` — Run Swift 6 clean-room framework tests (`OpenPeachKit` and `OpenPeachUI`).
- `bun run test:kotlin` — Compile and run the clean-room Kotlin/Compose prototype (`OpenPeachCompose`).
- `bun run bench:ci` — Execute the 10-app pixel-parity benchmark suite (requires pinned external apps and baselines).

## Repository Layout

| Path | Stack | Responsibility |
| :--- | :--- | :--- |
| `packages/core` | Bun + TypeScript + `bun:ffi` | `SceneTree` IR, Flexbox layout, CanvasKit/Skia renderer, SwiftUI/SwiftWasm builder & runtime, device presets, theme tokens, `MapView`, deferred SDK packs |
| `packages/react-native` | Bun + TypeScript | Custom React reconciler, RN primitives, project resolver & bundler, Expo/OS & storage bridges |
| `packages/cli` | `Bun.serve` (HTTP + WS) | `openpeach` CLI (`run`, `serve`, `build-swiftwasm`, `test`, `record`, `replay`, `inspect`) and live HMR watcher |
| `packages/web` | Browser CanvasKit/Skia + Workers | Simulator host UI, `compositor-worker.js`, interactive Mock Control Panel, `.oprec` scrubber + Go-Live Resume |
| `packages/streaming` | Bun + TypeScript | CPU-only scene diff wire protocol, controller/spectator role management, adaptive `PlayoutBuffer`, `.oprec` recorder |
| `packages/qa` & `packages/detox` | Bun + TypeScript | `QARunner`, `< 1.0%` RGBA pixel-diff grader, network replay tape, byte-budget guard, Detox driver |
| `native/engine` & `native/wasm-engine` | C++20 (CMake) & Rust (`wasm32`) | Spring physics, FNV-1a scene hashing, and RGBA diff/heatmap kernels |
| `swift/` | Swift 6 / SwiftWasm | Clean-room `OpenPeachKit`, `OpenPeachUI`, `OpenPeachSwiftUI`, `OpenPeachSwiftWasm`, `OpenPeachExpoModulesCore` |
| `kotlin/OpenPeachCompose` | Kotlin | Clean-room Jetpack Compose-style DSL emitting shared Scene IR JSON |
| `docs/ARCHITECTURE.md` | Markdown | Deep-dive on system layers and clean-room boundaries |

## Roadmap (0.1 → 1.0)

OpenPeach `0.1` ships the core framework-boundary architecture, Bun CLI with live HMR, CanvasKit/Skia rendering, Mock Control Panel, multi-device presets, and verified `< 1.0%` RGBA parity across 10 unmodified React Native/Expo and SwiftUI apps. Key milestones toward `1.0`:

- **Expanded Framework Coverage** — Broader SwiftUI/UIKit modifier and layout coverage, richer Expo SDK / TurboModule / Nitro bridges, and full interactive Jetpack Compose / Android parity.
- **Hardware WebGPU Compositor & Materials** — Promote the browser compositor from CanvasKit/Canvas2D to a native WebGPU shader pipeline with full Liquid Glass material fidelity.
- **Standalone Distribution & CI Integrations** — Single-binary / package distribution for `openpeach` CLI, turnkey GitHub Actions visual-diff workflows, and expanded Detox E2E matchers.
- **Multi-Screen & Network Debugging** — Interactive network tape inspector, expanded accessibility auditing, and shareable cloud-free `.oprec` replay bundles.

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md) for clean-room engineering rules and test instructions.  
Licensed under the [MIT License](LICENSE).
