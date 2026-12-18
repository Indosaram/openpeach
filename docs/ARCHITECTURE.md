# OpenPeach Architecture

OpenPeach mirrors the framework-boundary simulation architecture described in the public Peach white paper (`peachsim.com/why`), implemented cleanly as a single real-device pipeline in **Bun + C++20 (Native Skia) + Swift 6 / SwiftWasm + ReactFabric + Kotlin + CanvasKit/Skia WebGL**.

## System Layers

1. **Native Skia C++20 Compositor & Engine Kernels (`native/compositor`, `native/engine`, `packages/core/src/compositor-ffi.ts`)**
   - `native/compositor` compiles to `libopenpeach_compositor.{dylib,so}` against Skia and is loaded by Bun over zero-copy `bun:ffi`.
   - Enforces 6 dirty-rect invalidation invariants and a bounded `<= 128 MB` LRU texture/layer cache, achieving `< 0.5%` pixel parity with the browser WebGL `CanvasKit-Wasm` worker (`packages/web/public/compositor-worker.js`).
   - `native/engine` (`libopenpeach_engine`) and `native/wasm-engine` (`openpeach_engine.wasm`) provide damped harmonic spring integration (`op_step_spring`), FNV-1a scene hashing (`op_fnv1a_hash`), and RGBA pixel-diff + heatmap kernels (`op_rgba_diff_count`).

2. **120fps Animation Engine (`QuartzCore`, SwiftUI Springs & Reanimated Worklets)**
   - Clean-room `QuartzCore` drives `CADisplayLink`, `CALayer.presentation()`, and implicit `CATransaction` animations.
   - Interruptible SwiftUI springs and Reanimated UI-thread worklets execute at 120fps (`8.33 ms` frame budget) without round-tripping animation frames through the JS bridge.

3. **Framework Boundary (Clean-Room SDKs & Real Upstream Renderers)**
   - **iOS (`swift/OpenPeachSDK` + opt-in `swift/OpenPeachEmbeddedSDK`)**: Single clean-room Swift 6 / SwiftWasm SDK covering `SwiftUI` (`_ViewReconciler` structural diffing, `@State`/`@StateObject` identity, 2-pass `Layout`, live `Canvas`/`OPCM` vector commands, `EnvironmentObject`, Liquid Glass `.glassEffect()`), `UIKit` (iOS 27.2 `UINavigationBar` geometry, keyboard avoidance, gesture arbitration), `QuartzCore`, `CoreText` (custom TTF registration via `CGFontCreateWithDataProvider` / `CTFontCreateWithGraphicsFont`), `Foundation`, `Observation`, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, and `Charts`.
   - **SwiftWasm Phase A/B Shrink & Packaging**: Phase A performs import-graph pruning, `--gc-sections`, `wasm-opt -Oz`, and `sdk-link-manifest.json` direct linking (`13.38 MB` raw / `5.01 MB` gzip, `~501 ms` warm 1-line edit) with asset codegen and multi-target `@main` isolation. Opt-in Phase B adds `OpenPeachEmbeddedSDK` and HTTP Range `206` deferred SDK pack splitting (`packages/core/src/deferred-sdk.ts`).
   - **React Native (`packages/react-native`)**: Wires the real upstream `ReactFabric` renderer to `FabricBridge` alongside universal `wasm32` native package autolinking, sharing the exact same `SceneTree` IR as Swift.
   - **Android (`kotlin/OpenPeachCompose`)**: Clean-room Jetpack Compose-style DSL emitting the same Scene IR JSON.

4. **CPU-Only Scene Streaming & Zero-Pixel Recording (`packages/streaming` + `packages/cli`)**
   - `Bun.serve` streams incremental scene diffs and native `SpringDescriptor` payloads over WebSockets (1 controller + N spectators) instead of compressed video frames.
   - `PlayoutBuffer` computes `min(minTransit + p95Jitter, 50ms)` during motion and bypasses delay when idle.
   - `.oprec` recordings store only timestamped scene commits, inputs, and recorded network responses; `GoLiveResumer` replays state up to any scrubbed timestamp to hand off a live session.

5. **Multi-Worker Browser Host (`packages/web/public`)**
   - Host page routes pointer, keyboard, and hardware mock inputs over WebSocket; `compositor-worker.js` renders directly to `OffscreenCanvas` via `CanvasKit-Wasm` WebGL (with Software/Canvas2D fallback and frosted glass passes).

6. **Verification, Pixel-Diff & Behavioral Parity Harness (`packages/qa` + `packages/detox`)**
   - Enforces the `< 1.0%` RGBA pixel-diff bar across C4-16 (`16/16`), UIKit-8 (`8/8`), held-out (`12/12`), and behavioral parity (`8/8`: coasting-scroll tap, nested gestures, keyboard avoidance, AX4 Dynamic Type), plus the `4/4` 120fps compositor gate, Linux FreeType `kSlight` typography calibration, deterministic network replay, CI byte budgets, and Detox-compatible test syntax.

