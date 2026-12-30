---
title: Architecture
description: System layers, SceneTree IR, Native Skia C++20 compositor, CanvasKit WebGL parity, and clean-room boundaries.
---

OpenPeach implements a **framework-boundary simulation architecture** as a single real-device pipeline in **Bun + C++20 (Native Skia) + Swift 6 / SwiftWasm + ReactFabric + Kotlin + CanvasKit/Skia WebGL**.

## System Layers

### 1. Native Skia C++20 Compositor & Engine Kernels

Located in `native/compositor`, `native/engine`, `native/wasm-engine`, and `packages/core/src/compositor-ffi.ts`:

- `native/compositor` compiles to `libopenpeach_compositor.{dylib,so}` against Skia (Metal GPU on macOS, ranked Vulkan GPU on Linux, and CPU raster fallback) and is loaded by Bun over zero-copy `bun:ffi`.
- Enforces 6 dirty-rect invalidation invariants, 2D leaf viewport culling, cached Z-sorted children, downsampled CPU Liquid Glass backdrop blur (`sigma_dev >= 6`, `3.175 ms` p50 at `393x852@3x` on CPU / `0.004 ms` on Metal GPU), and a bounded `<= 128 MB` LRU texture/layer cache.
- Liquid Glass achieves 3-backend parity across native Metal, CPU, and Browser CanvasKit (`tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%`).
- `native/engine` (`libopenpeach_engine`) and `native/wasm-engine` (`openpeach_engine.wasm`, `2,692 B`) provide damped harmonic spring integration (`op_step_spring`, `op_wasm_spring_batch` `0.025 ms` for 10k springs), FNV-1a scene hashing (`op_fnv1a_hash`), and 4x `u64` unrolled RGBA pixel-diff + heatmap kernels (`0.37–0.45 ms` at 3x).
- `packages/core/src/scene.ts` maintains cross-frame incremental dirty-subtree layout caching (`0.119 ms` p50 for 2,000-node 1-node dirty, `0.674 ms` fresh rebuild), a 4,096-entry `measureText` cache, and `O(1)` `computeDamageRects` reference short-circuiting (`0.003 ms` p50).

### 2. 120fps Animation Engine

- Clean-room `QuartzCore` drives `CADisplayLink`, `CALayer.presentation()`, and implicit `CATransaction` animations.
- Interruptible SwiftUI springs and Reanimated UI-thread worklets execute at 120fps (`8.33 ms` frame budget) without round-tripping animation frames through the JS bridge.

### 3. Framework Boundary (Clean-Room SDKs & Upstream Renderers)

- **iOS (`swift/OpenPeachSDK` + opt-in `swift/OpenPeachEmbeddedSDK`)**: Clean-room Swift 6 / SwiftWasm SDK covering `SwiftUI` (`_ViewReconciler` structural diffing, `@State`/`@StateObject` identity, 2-pass `Layout`, live `Canvas`/`OPCM` vector commands, `EnvironmentObject`, Liquid Glass `.glassEffect()`), `UIKit` (iOS 27.2 `UINavigationBar` geometry, keyboard avoidance, gesture arbitration), `QuartzCore`, `CoreText` (custom TTF registration via `CGFontCreateWithDataProvider` / `CTFontCreateWithGraphicsFont`), `Foundation`, `Observation`, `CoreLocation`, `WeatherKit`, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, and `Charts`. Backed by **160+ multicolor SF Symbols** vector definitions and on-demand OFL Noto Sans KR/JP CJK typography cached in `.openpeach-cache/fonts/`.
- **SwiftWasm Phase A/B Shrink**: Phase A performs import-graph pruning, `--gc-sections`, `wasm-opt -Oz`, and `sdk-link-manifest.json` direct linking (`13.38 MB` raw / `5.01 MB` gzip, `~501 ms` warm 1-line edit). Phase B (`--embedded off|auto|force`) compiles eligible apps against `OpenPeachEmbeddedSDK` down to `117.6–233.8 KB` raw / `46.1–85.7 KB` gzip (`-98.3%` to `-99.1%`), paired with HTTP Range `206` deferred SDK pack splitting (`89.88%` avoided on cold start).
- **React Native (`packages/react-native`)**: Wires upstream `ReactFabric` to `FabricBridge` alongside universal `wasm32` native package autolinking, emitting the exact same `SceneTree` IR as Swift.
- **Android (`kotlin/OpenPeachCompose`)**: Clean-room Jetpack Compose-style DSL emitting the shared Scene IR JSON.

### 4. CPU-Only Scene Streaming & Zero-Pixel Recording

- `Bun.serve` streams incremental scene diffs and native `SpringDescriptor` payloads over WebSockets (1 controller + N spectators) with negotiated OPSD v1 binary framing (`/ws?encoding=binary`, `0.419 ms` p50 / `21.9 KB` vs `189.3 KB` JSON, `-88.4%` wire) instead of compressed video frames.
- `PlayoutBuffer` computes `min(minTransit + p95Jitter, 50ms)` during motion and bypasses delay when idle.
- `.oprec` recordings store only timestamped scene commits, inputs, and recorded network responses; `GoLiveResumer` replays state up to any scrubbed timestamp to hand off a live session.

### 5. Multi-Worker Browser Host

- `packages/web/public` routes pointer, keyboard, and hardware mock inputs over WebSocket; `compositor-worker.js` renders directly to `OffscreenCanvas` via `CanvasKit-Wasm` WebGL (with Software/Canvas2D fallback and frosted glass passes), achieving **14/14 `< 1.0%`** cross-backend Browser CanvasKit parity (avg `0.2131%`, max `0.8212%` on `13-sf-symbols-multicolor`, zero console errors, zero CJK tofu).

## Repository Layout

| Path | Stack | Responsibility |
| --- | --- | --- |
| `packages/core` | Bun + TypeScript + `bun:ffi` | `SceneTree` IR, Flexbox layout, Native Skia C++ compositor FFI, CanvasKit renderer, 160+ SF Symbols, CJK font cache, SwiftWasm builder & shared cache, device presets, `MapView` |
| `packages/react-native` | Bun + TypeScript | Upstream `ReactFabric` + `FabricBridge`, RN primitives, `wasm32` native autolinking, Reanimated worklets, project bundler |
| `packages/cli` | `Bun.serve` (HTTP + WS) | `openpeach` CLI (`run`, `studio`, `build`, `share`, `serve`, `mcp`, `test`, `worker`, `init-ci`, etc.) and live HMR watcher |
| `packages/web` | Browser CanvasKit/Skia + Workers | Simulator host UI, `compositor-worker.js`, SceneTree Inspector, FPS/p95 HUD, Mock Control Panel, Studio UI |
| `packages/streaming` | Bun + TypeScript | CPU-only OPSD binary scene diff wire protocol, controller/spectator roles, `PlayoutBuffer`, `.oprec` recorder |
| `packages/qa` & `packages/detox` | Bun + TypeScript | `QARunner`, RGBA pixel-diff grader, conformance suites, 120fps gate, network replay tape, Detox driver |
| `native/` | C++20 (CMake + Skia) & Rust (`wasm32`) | Native Skia compositor (`libopenpeach_compositor`), spring/hash/diff kernels (`libopenpeach_engine`), Rust `wasm32` engine |
| `swift/` | Swift 6 / SwiftWasm | Clean-room `OpenPeachSDK`, opt-in `OpenPeachEmbeddedSDK`, `OpenPeachExpoModulesCore` |
| `kotlin/OpenPeachCompose` | Kotlin | Clean-room Jetpack Compose-style DSL emitting shared Scene IR JSON |
| `specs/` | TLA+ & Kani | Formal concurrency, lease recovery, and state-machine verification |
