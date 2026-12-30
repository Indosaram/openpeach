---
title: Installation
description: Install @openpeach/cli via Bun or the standalone shell installer, and check environment readiness.
---

OpenPeach ships as a single **Bun-only** npm package (`3.4954 MiB` packed tarball, `<= 3.6 MiB` ceiling, zero `node`/`npm`/`npx` runtime dependencies, zero proprietary Apple fonts) or as a standalone binary.

## Option 1: Run Directly with Bun (`bunx`)

Requires **Bun >= 1.1.0**.

```bash
bunx @openpeach/cli --version
```

To install globally with Bun:

```bash
bun add -g @openpeach/cli
openpeach --version
```

## Option 2: Standalone Binary (No Bun Required)

Install the standalone binary on macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/Indosaram/openpeach/main/scripts/install.sh | sh
```

## Verify Local Readiness

Run `doctor` to inspect your local environment (Bun runtime, CanvasKit, optional Native Skia compositor, Swift/SwiftWasm SDK, and optional Android/Flutter toolchains):

```bash
bunx @openpeach/cli doctor
```

For machine-readable output:

```bash
bunx @openpeach/cli doctor --json
```

## Optional Toolchains by Framework

| Framework | Required Local Toolchain | Notes |
| --- | --- | --- |
| **React Native / Expo** | Bun only | Uses upstream `ReactFabric` + Bun bundler + universal `wasm32` native autolinking. |
| **Capacitor** | Bun only | Serves built `webDir` inside device-framed WebView shim. |
| **SwiftUI (SwiftWasm)** | Swift 6 + SwiftWasm SDK | No macOS or Xcode required; runs on macOS, Linux, and Windows WSL2/Docker. |
| **Flutter** | Flutter SDK (web target) | Builds JS/CanvasKit bundle with shared immutable runtime deduplication. |
| **Real-iPhone / Native Verification** | macOS + Xcode (`simctl`) or remote Mac worker | Only required for `openpeach verify --native` or `openpeach worker`. |

## Workspace Development (From Source)

If you are contributing to OpenPeach itself:

```bash
git clone https://github.com/Indosaram/openpeach.git
cd openpeach
bun install
bun test
```

Optional native builds from the repository root:

```bash
bun run build:compositor   # Native Skia C++20 compositor (libopenpeach_compositor.{dylib,so})
bun run build:native       # C++20 engine kernels + Native Skia compositor
bun run build:wasm         # Rust wasm32 engine (openpeach_engine.wasm)
bun run test:swift         # 156 Swift 6 OpenPeachSDK tests
bun run test:kotlin        # Clean-room Kotlin/Compose prototype checks
```
