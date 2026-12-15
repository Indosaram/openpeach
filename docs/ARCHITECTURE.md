# OpenPeach Architecture

OpenPeach mirrors the framework-boundary simulation architecture described in the public Peach white paper (`peachsim.com/why`), implemented cleanly in **Bun + C++20 + Swift 6 + Kotlin + WebGPU/Canvas2D**.

## System Layers

1. **Native C++20 Compositor Core (`native/engine` + `packages/core/src/ffi.ts`)**
   - Compiled to `libopenpeach_engine.dylib` via CMake/Clang and loaded directly by Bun via `bun:ffi`.
   - Executes per-frame damped harmonic spring integration (`op_step_spring`), FNV-1a scene hashing (`op_fnv1a_hash`), and RGBA pixel-diff + magenta heatmap generation (`op_rgba_diff_count`).
2. **Framework Boundary (Clean-Room SDKs)**
   - **iOS (`swift/OpenPeachKit`)**: UIKit, SwiftUI (including Liquid Glass `.glassEffect()`), CoreAnimation (`CALayer` model/presentation), and Foundation (`OPUserDefaults`, `OPURLSessionReplay`).
   - **React Native (`packages/react-native`)**: RN primitives + `Animated.spring` + `NativeModules` instance/callback identity registry sharing the exact same Scene IR as Swift.
   - **Android (`kotlin/OpenPeachCompose`)**: Jetpack Compose-style DSL emitting the exact same Scene IR JSON.
   - **Deferred SDK Loading (`packages/core/src/deferred-sdk.ts`)**: Startup module + lazy deferred framework modules with byte-range slice loading and CI byte-budget enforcement.
3. **CPU-Only Scene Streaming & Zero-Pixel Recording (`packages/streaming` + `packages/cli`)**
   - `Bun.serve` streams incremental scene diffs and native `SpringDescriptor` payloads over WebSockets (1 controller + N spectators) instead of video frames.
   - `PlayoutBuffer` computes `min(minTransit + p95Jitter, 50ms)` during motion and bypasses delay when idle.
   - `.oprec` recordings store only timestamped scene commits, inputs, and recorded network responses; `GoLiveResumer` replays state up to any scrubbed timestamp to hand off a live app.
4. **Multi-Worker Browser Host (`packages/web/public`)**
   - Host page routes inputs over WebSocket; `compositor-worker.js` renders to `OffscreenCanvas` (WebGPU capability detection with Canvas2D fallback + Liquid Glass frosted tint/blur pass).
5. **QA, Pixel-Diff & Detox Harness (`packages/qa` + `packages/detox`)**
   - Enforces the `<1.0%` pixel-diff grading bar, deterministic network response replay, CI byte budgets, and Detox-compatible test syntax.
