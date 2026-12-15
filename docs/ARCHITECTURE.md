# OpenPeach Architecture

OpenPeach is designed around the framework-boundary simulation model: instead of emulating a mobile kernel, device drivers, and hardware, OpenPeach implements the UI framework surface and renders scenes through a shared deterministic compositor.

## Layer Stack

| Layer | Real iOS Device | OpenPeach (v0.1.0) | OpenPeach (Target) |
| :--- | :--- | :--- | :--- |
| **Application** | Swift / JS (React Native) / Kotlin | JS SDK + Swift `OpenPeachUI` IR | Unmodified Swift / RN / Kotlin |
| **UI Framework** | UIKit / SwiftUI / Android UI | `@openpeach/sdk` + `OpenPeachUI` | Clean-room Swift/Kotlin Wasm SDK |
| **Compositor** | Core Animation / SurfaceFlinger | Deterministic `FrameLoop` + Springs | Native C++ / WebAssembly Compositor |
| **GPU / Paint** | Metal / Vulkan | HTML5 Canvas 2D (Zero-DOM) | Skia Graphite on WebGPU / Dawn |
| **Host** | iOS / Android OS | Browser tab or Node headless QA | Multi-worker Browser + Native Desktop |

## Core Contracts Implemented in v0.1.0

1. **Single Shared Frame Clock**: Every tick increments `frameNumber` and `displayTimestampMs`, drains pending input events up to that timestamp, computes layout, steps spring physics, and produces a deterministic `sceneHash`.
2. **Model vs. Presentation Layer**: Layout writes to `modelRect`, while compositor-driven spring physics updates `presentationTransform`. Hit-testing runs against the **presentation layer**, ensuring taps on moving views match what is visually on screen.
3. **Deterministic Headless QA**: `QARunner` drives the exact same `FrameLoop` used by the browser host, verifying accessibility labels, text values, and reproducible frame hashes without booting an OS simulator.
