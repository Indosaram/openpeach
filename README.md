<div align="center">

<a href="https://indosaram.github.io/openpeach/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/openpeach-mark.svg" />
    <img src="docs/assets/brand/openpeach-mark-light.svg" alt="OpenPeach" width="84" height="84" />
  </picture>
</a>

<h1>OpenPeach</h1>

<h3>Run unmodified React Native/Expo, SwiftUI, Capacitor, and Flutter apps in the browser.<br />Zero mobile OS VM.</h3>

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-E8694A?style=flat-square" /></a>
  <img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun-1B1B1B?style=flat-square&logo=bun&logoColor=white" />
  <img alt="4 Frameworks: 34/35 PASS (97.1%)" src="https://img.shields.io/badge/4%20frameworks-34%2F35%20PASS%20(97.1%25)-E8694A?style=flat-square" />
  <img alt="Parity: 14/14 SwiftUI <0.5% + 8/8 UIKit <1.0% pixel diff" src="https://img.shields.io/badge/parity-14%2F14%20SwiftUI%20%3C0.5%25%20%2B%208%2F8%20UIKit%20%3C1.0%25-1B1B1B?style=flat-square" />
  <img alt="Renderer: CanvasKit/Skia" src="https://img.shields.io/badge/renderer-CanvasKit%2FSkia-1B1B1B?style=flat-square" />
</p>

<p>
  <a href="https://indosaram.github.io/openpeach/#playground"><strong>Live Playground</strong></a> &nbsp;·&nbsp;
  <a href="https://indosaram.github.io/openpeach/">Landing page</a> &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="#ai-agent--mcp-integration">AI / MCP</a> &nbsp;·&nbsp;
  <a href="#one-command-pr-preview-ci--real-iphone-hybrid">PR CI &amp; Hybrid</a> &nbsp;·&nbsp;
  <a href="#verified-parity-benchmarks">Benchmarks</a>
</p>

<br />

<a href="https://indosaram.github.io/openpeach/">
  <img src="docs/assets/hero/openpeach-hero-readme.gif" alt="OpenPeach product intro: the wordmark, phones running unmodified React Native/Expo and SwiftUI apps, the SceneTree layers exploding apart and snapping back, and the 16/16 apps under 1.0% pixel diff result" width="100%" />
</a>

<br />

```bash
# Run your mobile app in the browser (zero VM) or connect your AI coding agent via MCP
bunx @openpeach/cli run ./your-app
bunx @openpeach/cli mcp
# or install standalone (no Bun required):
curl -fsSL https://raw.githubusercontent.com/Indosaram/openpeach/main/scripts/install.sh | sh
```

<table>
  <tr>
    <td align="center" width="25%"><h3>34 / 35</h3><sub>4 frameworks (97.1%)<br />unmodified apps PASS</sub></td>
    <td align="center" width="25%"><h3>14/14 &lt; 0.5%</h3><sub>SwiftUI-14 iOS 27.2<br />+ 8/8 UIKit &lt; 1.0% diff</sub></td>
    <td align="center" width="25%"><h3>0 lines</h3><sub>changed in the apps<br />under test</sub></td>
    <td align="center" width="25%"><h3>3.50 MiB</h3><sub>Bun-only CLI package<br />(3.4954 MiB &le; 3.6 MiB)</sub></td>
  </tr>
</table>

</div>

## Why OpenPeach

Instead of booting a multi-gigabyte mobile OS emulator and streaming compressed video frames, **OpenPeach** replaces the platform at the **framework and compositor boundary**. Four frameworks run unmodified in the browser — **React Native/Expo**, **SwiftUI** (compiled to SwiftWasm against a single clean-room **OpenPeachSDK**), **Capacitor** (React/Vue/Angular), and **Flutter** — passing **34/35 (97.1%)** unmodified open-source apps in the [4-framework preview scoreboard](benchmarks/PREVIEW_SCOREBOARD.md). React Native/Expo and SwiftUI lower into a single deterministic `SceneTree` IR rendered by a **Native Skia C++ Compositor** (`bun:ffi`) with **CanvasKit/Skia WebGL** parity in the browser (**14/14 `< 1.0%`**, avg `0.2131%`, zero console errors, zero CJK tofu), graded against real `iOS 27.2` Simulator baselines (`1206×2622@3x`, `threshold=12`, `ignoreTopPx=0`, `ignoreBottomPx=0`) at **`< 0.5%` RGBA pixel diff across 14/14 SwiftUI conformance screens** (avg `0.3912%`, max `0.5000%`), **`< 1.0%` across 8/8 UIKit conformance screens** (avg `0.3430%`, max `0.8434%`), and 0-line git diff.

> [!NOTE]
> OpenPeach is an independent MIT-licensed clean-room implementation inspired by the public architectural concepts in the [Peach white paper](https://peachsim.com/why). It contains no proprietary code, private frameworks, or binary assets from Apple, Google, or Peach.

## Visual Showcase

<p align="center"><img src="docs/assets/openpeach-demo.gif" alt="OpenPeach 5-beat live simulator demo: RN/Expo, Light/Dark switching, SceneTree Inspector, SwiftUI/SwiftWasm and Static Share" width="100%" /></p>

<table>
  <thead>
    <tr>
      <th width="33.3%" align="center">React Native &amp; Expo</th>
      <th width="33.3%" align="center">SwiftUI / SwiftWasm</th>
      <th width="33.3%" align="center">Zero-Backend Static Share</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" valign="top">
        <img src="docs/assets/simulator-rn-expo.png" alt="React Native and Expo Simulator with Mock Control Panel" width="100%" />
        <br /><br />
        <sub>Unmodified Expo app on an iPhone 17 Pro bezel with Simulator Chrome and live <strong>Mock Control Panel</strong> (GPS, Permissions, Notifications, BLE/Sensors).</sub>
      </td>
      <td align="center" valign="top">
        <img src="docs/assets/simulator-swiftui.png" alt="SwiftUI Landmarks rendered via SwiftWasm and CanvasKit" width="100%" />
        <br /><br />
        <sub>Unmodified <code>SwiftUI-Landmarks</code> compiled to stripped SwiftWasm and rendered deterministically through CanvasKit/Skia.</sub>
      </td>
      <td align="center" valign="top">
        <img src="docs/assets/static-share-preview.png" alt="Self-contained static export preview served via openpeach share" width="100%" />
        <br /><br />
        <sub>Self-contained <code>openpeach build</code> bundle served via <code>openpeach share --serve</code> at <code>/previews/demo/</code> with zero WebSocket server.</sub>
      </td>
    </tr>
  </tbody>
</table>

## Quick Start

OpenPeach ships as a single **[Bun](https://bun.sh)-only** package (`3.4954 MiB` packed tarball `<= 3.6 MiB`, bundled fonts `<= 500 KB` each, zero proprietary Apple fonts, zero `node`/`npm`/`npx` dependencies) — or install the standalone binary via shell script without Bun.

```bash
# Install without Bun (macOS / Linux):
curl -fsSL https://raw.githubusercontent.com/Indosaram/openpeach/main/scripts/install.sh | sh

# 1. Run any unmodified React Native/Expo, SwiftUI, Capacitor, or Flutter project with live HMR
bunx @openpeach/cli run ./your-mobile-app --device iphone-17-pro

# 2. Export a 100% self-contained static HTML/JS/Wasm preview (framework-split runtime)
bunx @openpeach/cli build ./your-mobile-app --out ./dist-openpeach --base-url /previews/demo/

# 3. Share locally (zero-cost static server) or publish to S3 / Cloudflare R2 via native SigV4
bunx @openpeach/cli share ./dist-openpeach --serve --port 4173
bunx @openpeach/cli share ./dist-openpeach --upload s3 --bucket <name> [--endpoint <url>] [--prefix <path>]
```

<details>
<summary><strong>Full CLI Reference &amp; Workspace Development Commands</strong></summary>

<br />

```bash
# Built-in simulator targets (demo | rn | swift | kotlin | landmarks | rn-external)
bunx @openpeach/cli serve [--port 4173] [--target landmarks] [--device iphone-17-pro|ipad-pro-11|pixel-9]

# Compile a SwiftUI project directly into a stripped browser-ready .wasm binary
bunx @openpeach/cli build-swiftwasm [--project <dir>] [--out <file.wasm>] [--embedded off|auto|force] [--force]

# Deterministic headless QA replay & accessibility tree inspection
bunx @openpeach/cli test [--device iphone-17-pro|ipad-pro-11|pixel-9]
bunx @openpeach/cli inspect [--target rn] [--device iphone-17-pro]

# Record and replay zero-pixel .oprec sessions with Go-Live Resume
bunx @openpeach/cli record [--out /tmp/session.oprec]
bunx @openpeach/cli replay /tmp/session.oprec
```

**Workspace Development (from repo root):**

```bash
bun install                 # Install workspace dependencies
bun run build:compositor    # Build Native Skia C++20 compositor (libopenpeach_compositor.{dylib,so})
bun run build:native        # Build C++20 engine kernels + Native Skia compositor
bun run build:wasm          # Build Rust wasm32 engine (openpeach_engine.wasm)
bun test                    # Run 689 Bun unit, integration, and E2E tests
bun run test:swift              # Run 156 Swift 6 framework tests (OpenPeachSDK)
bun run test:kotlin             # Compile & run clean-room Kotlin/Compose prototype
bun run bench:swiftui-conformance  # Execute 14-screen iOS 27.2 SwiftUI <0.5% conformance gate
bun run bench:uikit-conformance    # Execute 8-screen UIKit <1.0% conformance gate
bun run bench:preview           # Execute 4-framework 35-app preview scoreboard
bun run bench:ci                # Execute external app pixel-parity benchmark suite
bun run verify:formal       # Run TLA+ specs, trace checks, fast-check, proptest, and Kani proofs
bun run pack:check          # Verify single-package bunx tarball & smoke tests
```

</details>

## AI Agent &amp; MCP Integration

Give coding agents (**Claude Code**, **Cursor**, **Codex**, or any MCP client) direct eyes and hands on your running mobile app without booting an OS simulator:

```bash
# Start the OpenPeach MCP server over stdio
bunx @openpeach/cli mcp
```

- **`describe`** — returns the structured accessibility & `SceneTree` layout snapshot of the active screen (labels, roles, hitboxes, state).
- **`do`** — executes deterministic UI interactions (`tap`, `type`, `swipe`, `scroll`, `back`, device rotation, mock GPS/permissions) against the live runtime.
- **`screenshot`** — captures a deterministic PNG frame directly from the Skia compositor for visual verification.
- **`SKILL.md`** — drop-in agent skill instructions for Claude Code, Cursor, and Codex to run, inspect, interact, and self-verify mobile UI changes in a single loop.

## One-Command PR Preview CI &amp; Real-iPhone Hybrid

Scaffold a 2-tier GitHub Actions workflow that publishes shareable Zero-VM PR previews on every pull request and escalates to real-iPhone / TestFlight builds only when needed:

```bash
# Generate .github/workflows/openpeach.yml with Zero-VM PR preview publishing
bunx @openpeach/cli init-ci --publish-preview

# Optional: include native iOS / TestFlight release lane via XenoCI M4 or your own Mac
bunx @openpeach/cli init-ci --provider xenoci --publish-preview --release-ipa
```

**Zero-VM + Self-Hosted Real-iPhone Hybrid Architecture (100% MIT Open Source):**
- **Zero-VM PR Previews** — instant static HTML/JS/Wasm previews hosted on GitHub Pages, Cloudflare Pages, S3, or Cloudflare R2.
- **Self-Hosted Mac or Remote Worker** — run `bunx @openpeach/cli worker --backend local` on your own Mac (Xcode/`simctl`) or `--backend xenoci` with your own remote Mac runner key (`BOX_API_KEY`) for real-device builds and TestFlight uploads. See [docs/HOSTING.md](docs/HOSTING.md).

## Capabilities

<table>
  <thead>
    <tr>
      <th width="33.3%" align="left">Runtime &amp; Parity</th>
      <th width="33.3%" align="left">Developer UI &amp; Inspector</th>
      <th width="33.3%" align="left">Performance &amp; Packaging</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td valign="top">
        <strong>SwiftUI-14 (&lt;0.5%) &amp; UIKit-8 (&lt;1.0%) Conformance</strong><br />
        <code>14/14 &lt; 0.5%</code> RGBA pixel diff vs <code>iOS 27.2</code> Simulator (<code>1206×2622@3x</code>, avg <code>0.3912%</code>, max <code>0.5000%</code>), <code>8/8 &lt; 1.0%</code> UIKit-8 (avg <code>0.3430%</code>, max <code>0.8434%</code>), plus 16 C4 apps, 12 held-out apps, and 8 behavioral scenarios (0-line git diff).
        <br /><br />
        <strong>Real ReactFabric &amp; OpenPeachSDK</strong><br />
        Upstream <code>ReactFabric</code> + <code>FabricBridge</code> + universal <code>wasm32</code> native autolinking, plus single clean-room <code>OpenPeachSDK</code> (<code>SwiftUI</code>, <code>UIKit</code>, <code>QuartzCore</code>, <code>CoreText</code>, <code>Observation</code>, <code>CoreLocation</code>, <code>WeatherKit</code>, <code>CoreMotion</code>, <code>CoreBluetooth</code>).
        <br /><br />
        <strong>120fps Compositor, CJK &amp; SF Symbols</strong><br />
        Native Skia C++ compositor (<code>bun:ffi</code>) + Browser CanvasKit WebGL parity (<code>14/14 &lt; 1.0%</code>, avg <code>0.2131%</code>), Liquid Glass 3-backend parity (<code>tsVsWorker=0.2625%</code>, <code>nativeCpuVsTs=0.2687%</code>, <code>nativeMetalVsTs=0.2063%</code>), <code>CADisplayLink</code> / Reanimated worklets, CoreText + on-demand OFL Noto Sans KR/JP in <code>.openpeach-cache/fonts/</code>, and 160+ multicolor SF Symbols.
      </td>
      <td valign="top">
        <strong>SceneTree Layout Inspector</strong><br />
        Live node tree, box-model overlay, hitboxes, damage rects, and real-time <strong>FPS / p95 HUD</strong>.
        <br /><br />
        <strong>Interactive Mock Control Panel</strong><br />
        Live GPS presets, runtime permissions, push notifications, network throttling, camera/photo picker, deep links, accelerometer/gyro sliders, and BLE peripherals.
        <br /><br />
        <strong>Collaboration Toolbar</strong><br />
        Multi-device presets (<code>iphone-17-pro</code>, <code>ipad-pro-11</code>, <code>pixel-9</code>), portrait/landscape rotation, Safe Area guides, 1-click PNG capture, and offline pure-SVG QR share.
      </td>
      <td valign="top">
        <strong>Phase A/B SwiftWasm Shrink &amp; 169× Cache</strong><br />
        Phase A pruning + <code>wasm-opt -Oz</code> (<code>13.38 MB</code> raw / <code>5.01 MB</code> gzip, <code>~501 ms</code> warm edit), Phase B <code>--embedded=auto</code> (<code>117.6–233.8 KB</code> raw / <code>46.1–85.7 KB</code> gzip, <strong>−98.3% to −99.1%</strong>), and HTTP Range <code>206</code> split packs (<strong>89.88%</strong> avoided on cold start).
        <br /><br />
        <strong>120fps Compositor &amp; Binary Scene Streaming</strong><br />
        OPSD v1 binary WebSockets (<strong>−88.4%</strong> wire, <code>0.419 ms</code> diff), <code>0.119 ms</code> incremental layout, <code>0.025 ms</code> Rust Wasm 10k-spring batch, Metal <code>0.004 ms</code> / CPU <code>3.175 ms</code> 3x Liquid Glass, and framework-split static bundles (<strong>−66.3%</strong> SwiftUI / <strong>−11.5%</strong> RN).
        <br /><br />
        <strong>3.4954 MiB Single-Package CLI (&le; 3.6 MiB)</strong><br />
        Zero-server static exports, CPU-only WebSocket scene streaming (1 controller + N spectators), <code>.oprec</code> Go-Live Resume, and Detox-compatible driver.
      </td>
    </tr>
  </tbody>
</table>

## Architecture

```mermaid
flowchart LR
  subgraph Apps["Unmodified Mobile Apps (0-Line Git Diff)"]
    RN["React Native / Expo\n(.tsx / .js)"]
    SW["SwiftUI & UIKit\n(.swift)"]
  end

  subgraph Toolchains["Framework-Boundary Compilers & Bridges"]
    BB["Bun Bundler & Real ReactFabric\n+ FabricBridge & wasm32 Autolinking"]
    SWW["SwiftWasm Phase A/B (-Oz --gc-sections)\n+ OpenPeachSDK / OpenPeachEmbeddedSDK"]
  end

  IR["Unified Deterministic SceneTree IR\n(Flexbox · QuartzCore 120fps · CoreText · 160+ Multicolor SF Symbols · Hit-Testing)"]
  SKIA["Native Skia C++20 Compositor (bun:ffi)\n& Browser CanvasKit / Skia WebGL Worker"]

  subgraph Delivery["Interactive Runtime, Sharing & Verification"]
    LIVE["Live Browser Simulator\n(WebSocket HMR · Inspector · Mock Panel · .oprec)"]
    STATIC["Static Share Preview\n(Split Runtimes -66.3% / -11.5% · Range 206 · S3/R2)"]
    CI["2-Tier Parity CI\n(ubuntu-latest + macos-15 · SwiftUI-14 <0.5% · UIKit-8 <1.0%)"]
  end

  RN --> BB --> IR
  SW --> SWW --> IR
  IR --> SKIA
  SKIA --> LIVE
  SKIA --> STATIC
  SKIA --> CI
```

## Verified Parity Benchmarks

OpenPeach is verified across **156/156 Swift 6 tests (`OpenPeachSDK`)**, **4/4 120fps compositor gates**, **14/14 SwiftUI-14 conformance screens** (`< 0.5%` RGBA pixel diff, avg `0.3912%`, max `0.5000%` / `0.499979%` on `10-liquid-glass-materials`, `iOS 27.2` Simulator `1206×2622@3x`, `threshold=12`, `ignoreTopPx=0`, `ignoreBottomPx=0`), **8/8 UIKit-8 conformance screens** (`< 1.0%` RGBA pixel diff, avg `0.3430%`, max `0.8434%` on `06-shadows-clipping`), **14/14 cross-backend Browser CanvasKit parity** (`< 1.0%`, avg `0.2131%`, max `0.8212%` on `13-sf-symbols-multicolor`, zero console errors, zero CJK tofu), **Liquid Glass 3-backend parity** across native Metal, CPU, and Browser CanvasKit (`tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%`), **16/16 C4 unmodified upstream apps** (0-line git diff in `external-apps/`), **12/12 held-out apps**, and **8/8 behavioral parity scenarios**.

| Metric | Verified Result |
| :--- | :--- |
| **SwiftUI-14 Conformance (`iOS 27.2` `1206×2622@3x`)** | **14 / 14 `< 0.5%`** RGBA pixel diff (`threshold=12`, `ignoreTopPx=0`, `ignoreBottomPx=0`) — avg **`0.3912%`**, max **`0.5000%`** (`0.499979%` on `10-liquid-glass-materials`) |
| **UIKit-8 Conformance** | **8 / 8 `< 1.0%`** RGBA pixel diff — avg **`0.3430%`**, max **`0.8434%`** (`06-shadows-clipping`) |
| **Cross-Backend Browser CanvasKit Parity** | **14 / 14 `< 1.0%`** — avg **`0.2131%`**, max **`0.8212%`** (`13-sf-symbols-multicolor`), zero console errors, zero CJK tofu |
| **Liquid Glass 3-Backend Parity** | Native Metal, CPU, and Browser CanvasKit — `tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%` |
| **4-Framework Preview Scoreboard** | **34 / 35 PASS (97.1%)** — React Native/Expo `13/14` (`92.9%`), SwiftUI `12/12` (`100%`), Capacitor `4/4` (`100%`), Flutter `5/5` (`100%`) ([full scoreboard](benchmarks/PREVIEW_SCOREBOARD.md)) |
| **Unmodified Upstream Parity** | **16 / 16 C4 apps + 8 / 8 UIKit-8 apps PASS** (`< 1.0%` RGBA diff on macOS native Skia / CoreText SF Pro, 0-line git diff) |
| **Held-Out & Behavioral Parity** | **12 / 12 held-out apps** · **8 / 8 behavioral scenarios** (coasting-scroll tap, nested gestures, keyboard avoidance, AX4 Dynamic Type) |
| **Test Suites** | **156 / 156** Swift 6 (`OpenPeachSDK`) tests passing across 8 XCTest suites · **4 / 4** 120fps gate · Cross-platform Bun unit, integration & race-regression suites |
| **Formal Verification** | TLA+ model checks (`RebuildAndStreaming`, `ShareCasAndLocks`), trace checks, Kani Rust proofs, `proptest`, and `fast-check` property tests in [`specs/`](specs/) (`bun run verify:formal`) |
| **SwiftWasm Phase A / B Shrink** | Phase A: **13.38 MB** raw / **5.01 MB** gzip (`~501 ms` warm edit, **169×** cache) · Phase B `--embedded=auto`: **117.6–233.8 KB** raw / **46.1–85.7 KB** gzip (**−98.3% to −99.1%**) · Range `206` **89.88%** cold-start avoided |
| **120fps Compositor & Layout Engine** | Metal GPU: **0.039 ms** 500-layer / **0.004 ms** Liquid Glass `σ=24` · CPU 3x fallback: **3.175 ms** Liquid Glass / **0.114 ms** 2k-layer dirty · `computeLayout`: **0.119 ms** p50 (12.5×) · `computeDamageRects`: **0.003 ms** (195×) |
| **Binary Streaming & Rust Wasm Kernels** | OPSD v1 binary WS (`/ws?encoding=binary`): **0.419 ms** p50 / **21.9 KB** (**−88.4%** wire vs JSON) · `openpeach_engine.wasm` (`2.69 KB`): **0.025 ms** 10k-spring batch (134×) · **0.37–0.45 ms** 3x RGBA diff (11–13.8×) |
| **Static Runtime Split Savings** | **−66.3%** SwiftUI static runtime · **−11.5%** RN/Expo static runtime |
| **Built-in Vector Iconography & CJK Typography** | **160+ multicolor SF Symbols** (`packages/core/src/sf-symbols.ts`) + CoreText custom TTF registration + on-demand OFL Noto Sans KR/JP cached in `.openpeach-cache/fonts/` (zero proprietary Apple fonts, bundled fonts `<= 500 KB` each) |
| **Apple Frameworks** | `SwiftUI`, `UIKit`, `QuartzCore`, `CoreText`, `Foundation`, `Observation`, `CoreLocation` & `WeatherKit` bridges, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, `Charts` |
| **Single-Package Distribution** | **`3.4954 MiB`** `bun pm pack` tarball (`<= 3.6 MiB` ceiling, bundled fonts `<= 500 KB` each, zero `node`/`npm`/`npx`, zero proprietary Apple fonts) |

<details>
<summary><strong>Core 10-App iOS Simulator Pixel-Diff Breakdown (Avg 0.5811% · Max 0.9114%)</strong></summary>

<br />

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

Complex 6-app matrix (`expo-tab-router`, `rn-query-boilerplate`, `expo-stepcounter`, `swiftui-bookworm`, `swiftui-moonshot`, `swiftui-flashzilla`) is verified end-to-end in `packages/qa/test/c4-sixteen-app-benchmark.test.ts` alongside live headless Chrome E2E (`0` console errors, `0` page exceptions) and synthetic `2.5%` regression rejection.

</details>

## 2-Tier GitHub Actions CI

- **Tier 1 (`ubuntu-latest` — every PR & push to `main`)**: Bun-only (`oven-sh/setup-bun@v2`) unit & integration suites across `core`, `react-native`, `web`, `cli`, and `qa`; builds & smoke-tests the `3.4954 MiB` (`<= 3.6 MiB`) `bunx @openpeach/cli` tarball; verifies `openpeach build` static export; posts a fork-safe sticky PR summary via `packages/qa/src/pr-comment.ts` (falling back to `$GITHUB_STEP_SUMMARY` with zero paid secrets).
- **Tier 2 (`macos-15` + `xcode-27` — nightly `schedule`, `workflow_dispatch`, or `run-macos-parity` PR label)**: Runs `bun run test:swift` (`156` Swift 6 tests on `OpenPeachSDK`) on `macos-15`, and runs `bun run bench:swiftui-conformance` (`14/14 < 0.5%`), `bun run bench:uikit-conformance` (`8/8 < 1.0%`), and the full 16-app unmodified external parity matrix (`packages/qa/test/c4-sixteen-app-benchmark.test.ts`) on macOS 27 (`xcode-27`), uploading visual diff artifacts on failure and posting sticky PR diff comments.
- **Formal Verification (`specs/`)**: TLA+ specs (`ShareCasAndLocks.tla`, `RebuildAndStreaming.tla`), trace checks, Kani Rust proofs (`scripts/run-kani.mjs`), Rust `proptest`, and `fast-check` property tests (`bun run verify:formal`).

<details>
<summary><strong>Repository Layout</strong></summary>

<br />

| Path | Stack | Responsibility |
| :--- | :--- | :--- |
| `packages/core` | Bun + TypeScript + `bun:ffi` | `SceneTree` IR, Flexbox layout, Native Skia C++ compositor FFI (`compositor-ffi.ts`), CanvasKit/Skia renderer, 160+ multicolor SF Symbols, on-demand OFL Noto Sans KR/JP CJK font cache (`.openpeach-cache/fonts/`), SwiftWasm Phase A/B builder & shared cache, device presets, theme tokens, `MapView` |
| `packages/react-native` | Bun + TypeScript | Real upstream `ReactFabric` renderer + `FabricBridge`, RN primitives, universal `wasm32` native package autolinking, Reanimated UI-thread worklets, project resolver & bundler |
| `packages/cli` | `Bun.serve` (HTTP + WS) | `openpeach` CLI (`run`, `build`, `share`, `serve`, `build-swiftwasm`, `test`, `record`, `replay`, `inspect`) and live HMR watcher |
| `packages/web` | Browser CanvasKit/Skia + Workers | Simulator host UI, `compositor-worker.js` (WebGL CanvasKit parity), SceneTree Inspector, FPS/p95 HUD, Collaboration Toolbar, Mock Control Panel, `.oprec` Go-Live Resume |
| `packages/streaming` | Bun + TypeScript | CPU-only scene diff wire protocol, controller/spectator roles, adaptive `PlayoutBuffer`, `.oprec` recorder |
| `packages/qa` & `packages/detox` | Bun + TypeScript | `QARunner`, `< 1.0%` RGBA pixel-diff grader, UIKit-8 / held-out / behavioral parity suites, 120fps gate, network replay tape, byte-budget guard, sticky PR bot, Detox driver |
| `native/compositor`, `native/engine` & `native/wasm-engine` | C++20 (CMake + Skia) & Rust (`wasm32`) | Native Skia C++ compositor (`libopenpeach_compositor.{dylib,so}`, 6 dirty-rect invariants, `<= 128 MB` LRU cache), spring/hash/diff kernels (`libopenpeach_engine`), and Rust `wasm32` engine |
| `swift/` | Swift 6 / SwiftWasm | Single clean-room `OpenPeachSDK` (`SwiftUI`, `UIKit`, `QuartzCore`, `CoreText`, `Foundation`, `Observation`, `CoreLocation`, `WeatherKit`, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, `Charts`, etc.), opt-in `OpenPeachEmbeddedSDK` (Phase B), `OpenPeachExpoModulesCore`, and Wasm entrypoints |
| `kotlin/OpenPeachCompose` | Kotlin | Clean-room Jetpack Compose-style DSL emitting shared Scene IR JSON |
| `docs/ARCHITECTURE.md` | Markdown | Deep-dive on system layers and clean-room boundaries |

</details>

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md) for clean-room engineering rules and test instructions.  
Licensed under the [MIT License](LICENSE).
