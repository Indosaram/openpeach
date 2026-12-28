# OpenPeach Architecture

OpenPeach mirrors the framework-boundary simulation architecture described in the public Peach white paper (`peachsim.com/why`), implemented cleanly as a single real-device pipeline in **Bun + C++20 (Native Skia) + Swift 6 / SwiftWasm + ReactFabric + Kotlin + CanvasKit/Skia WebGL**.

## System Layers

1. **Native Skia C++20 Compositor & Engine Kernels (`native/compositor`, `native/engine`, `packages/core/src/compositor-ffi.ts`)**
   - `native/compositor` compiles to `libopenpeach_compositor.{dylib,so}` against Skia (Metal GPU on macOS, ranked Vulkan GPU on Linux, and CPU raster fallback) and is loaded by Bun over zero-copy `bun:ffi`.
   - Enforces 6 dirty-rect invalidation invariants, 2D leaf viewport culling, cached Z-sorted children, downsampled CPU Liquid Glass backdrop blur (`σ_dev >= 6`, `3.175 ms` p50 at `393×852@3x` on CPU / `0.004 ms` on Metal GPU), and a bounded `<= 128 MB` LRU texture/layer cache. Liquid Glass achieves 3-backend parity across native Metal, CPU, and Browser CanvasKit (`tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%`).
   - `native/engine` (`libopenpeach_engine`) and `native/wasm-engine` (`openpeach_engine.wasm`, `2,692 B`) provide damped harmonic spring integration (`op_step_spring`, `op_wasm_spring_batch` `0.025 ms` for 10k springs), FNV-1a scene hashing (`op_fnv1a_hash`), and 4× `u64` unrolled RGBA pixel-diff + heatmap kernels (`op_rgba_diff_count` / `op_wasm_rgba_diff` `0.37–0.45 ms` at 3x).
   - `packages/core/src/scene.ts` maintains cross-frame incremental dirty-subtree layout caching (`0.119 ms` p50 for 2,000-node 1-node dirty, `0.674 ms` fresh rebuild), a 4,096-entry `measureText` cache, and `O(1)` `computeDamageRects` reference short-circuiting (`0.003 ms` p50).

2. **120fps Animation Engine (`QuartzCore`, SwiftUI Springs & Reanimated Worklets)**
   - Clean-room `QuartzCore` drives `CADisplayLink`, `CALayer.presentation()`, and implicit `CATransaction` animations.
   - Interruptible SwiftUI springs and Reanimated UI-thread worklets execute at 120fps (`8.33 ms` frame budget) without round-tripping animation frames through the JS bridge.

3. **Framework Boundary (Clean-Room SDKs & Real Upstream Renderers)**
   - **iOS (`swift/OpenPeachSDK` + opt-in `swift/OpenPeachEmbeddedSDK`)**: Single clean-room Swift 6 / SwiftWasm SDK covering `SwiftUI` (`_ViewReconciler` structural diffing, `@State`/`@StateObject` identity, 2-pass `Layout`, live `Canvas`/`OPCM` vector commands, `EnvironmentObject`, Liquid Glass `.glassEffect()`), `UIKit` (iOS 27.2 `UINavigationBar` geometry, keyboard avoidance, gesture arbitration), `QuartzCore`, `CoreText` (custom TTF registration via `CGFontCreateWithDataProvider` / `CTFontCreateWithGraphicsFont`), `Foundation`, `Observation`, `CoreLocation`, `WeatherKit`, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, and `Charts`, backed by **160+ multicolor SF Symbols** vector definitions and on-demand OFL Noto Sans KR/JP CJK typography cached in `.openpeach-cache/fonts/` (zero proprietary Apple fonts; bundled `Inter-Variable.ttf` and `JetBrainsMono-Variable.ttf` each `<= 500 KB`, npm tarball `3.4954 MiB` `<= 3.6 MiB`).
   - **SwiftWasm Phase A/B Shrink & Packaging**: Phase A performs import-graph pruning, `--gc-sections`, `wasm-opt -Oz`, and `sdk-link-manifest.json` direct linking (`13.38 MB` raw / `5.01 MB` gzip, `~501 ms` warm 1-line edit) with asset codegen and multi-target `@main` isolation. Phase B (`--embedded off|auto|force`) compiles eligible apps against `OpenPeachEmbeddedSDK` (`NavigationStack`, `TabView`, `Form`, `Picker`, `Slider`, `Stepper`, `ProgressView`, `LazyVGrid`, `.sheet`, `.alert`, lightweight `Foundation`, `UIKit`, `SwiftData`) down to `117.6–233.8 KB` raw / `46.1–85.7 KB` gzip (`−98.3%` to `−99.1%`), paired with HTTP Range `206` deferred SDK pack splitting (`89.88%` avoided on cold start).
   - **React Native (`packages/react-native`)**: Wires the real upstream `ReactFabric` renderer to `FabricBridge` alongside universal `wasm32` native package autolinking, sharing the exact same `SceneTree` IR as Swift.
   - **Android (`kotlin/OpenPeachCompose`)**: Clean-room Jetpack Compose-style DSL emitting the same Scene IR JSON.

4. **CPU-Only Scene Streaming & Zero-Pixel Recording (`packages/streaming` + `packages/cli`)**
   - `Bun.serve` streams incremental scene diffs and native `SpringDescriptor` payloads over WebSockets (1 controller + N spectators) with negotiated OPSD v1 binary framing (`/ws?encoding=binary`, `0.419 ms` p50 / `21.9 KB` vs `189.3 KB` JSON, `−88.4%` wire) instead of compressed video frames.
   - `PlayoutBuffer` computes `min(minTransit + p95Jitter, 50ms)` during motion and bypasses delay when idle.
   - `.oprec` recordings store only timestamped scene commits, inputs, and recorded network responses; `GoLiveResumer` replays state up to any scrubbed timestamp to hand off a live session.

5. **Multi-Worker Browser Host (`packages/web/public`)**
   - Host page routes pointer, keyboard, and hardware mock inputs over WebSocket; `compositor-worker.js` renders directly to `OffscreenCanvas` via `CanvasKit-Wasm` WebGL (with Software/Canvas2D fallback and frosted glass passes), achieving **14/14 `< 1.0%`** cross-backend Browser CanvasKit parity (avg **`0.2131%`**, max **`0.8212%`** on `13-sf-symbols-multicolor`, zero console errors, zero CJK tofu).

6. **Verification, Pixel-Diff & Behavioral Parity Harness (`packages/qa` + `packages/detox`)**
   - **SwiftUI-14 Conformance (`iOS 27.2` Simulator `1206×2622@3x`, `threshold=12`, `ignoreTopPx=0`, `ignoreBottomPx=0`)**: **14/14 `< 0.5%`** RGBA pixel diff — avg **`0.3912%`**, max **`0.5000%`** (`0.499979%` on `10-liquid-glass-materials`).
   - **UIKit-8 Conformance**: **8/8 `< 1.0%`** RGBA pixel diff — avg **`0.3430%`**, max **`0.8434%`** (`06-shadows-clipping`).
   - **Cross-Backend & Liquid Glass Parity**: Browser CanvasKit **14/14 `< 1.0%`** (avg **`0.2131%`**, max **`0.8212%`** on `13-sf-symbols-multicolor`, zero console errors, zero CJK tofu) and Liquid Glass 3-backend parity across native Metal, CPU, and Browser CanvasKit (`tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%`).
   - Also enforces `< 1.0%` RGBA pixel diff across C4-16 (`16/16`), held-out (`12/12`), and behavioral parity (`8/8`: coasting-scroll tap, nested gestures, keyboard avoidance, AX4 Dynamic Type), plus the `4/4` 120fps compositor gate, npm pack budget (`3.4954 MiB <= 3.6 MiB`, bundled fonts `<= 500 KB` each, zero proprietary Apple fonts), deterministic network replay, and Detox-compatible test syntax.

