# OpenPeach

An open-source, clean-room mobile UI simulator inspired by the public architecture described in the [Peach white paper](https://peachsim.com/why).

OpenPeach replaces the mobile platform at the **framework and scene-graph layer** rather than booting a full OS image—enabling fast browser-based UI rendering and deterministic headless QA replays without Xcode Simulator or Android Emulator.

## What's Included in v0.1.0 (Phase 1 MVP)

- **`@openpeach/core`**: Clean-room Flexbox layout engine, Core Animation-style **Model Layer vs. Presentation Layer** separation, damped spring physics, presentation-layer hit-testing, accessibility tree extraction, deterministic frame loop, and headless `QARunner`.
- **`@openpeach/sdk`**: Declarative React Native / SwiftUI-inspired primitives (`View`, `VStack`, `HStack`, `Text`, `Button`, `TextInput`, `ScrollView`) that commit directly to the OpenPeach scene graph (zero DOM).
- **`@openpeach/web`**: Interactive iPhone 17 Pro browser simulator rendering purely to `<canvas>` with live Accessibility Tree inspection, hitbox overlay, and one-click QA replay.
- **`openpeach` CLI**: `openpeach serve`, `openpeach test`, and `openpeach inspect`.
- **`swift/OpenPeachUI`**: Clean-room Swift package (`Swift 6`) implementing SwiftUI-style `VStack`, `HStack`, `Text`, `Button` that serialize directly to the shared OpenPeach Scene IR JSON.

## Quick Start

```bash
# Run core unit & deterministic QA replay tests
npm test

# Run the headless QA flow via CLI
npm run qa

# Inspect the Accessibility Tree
npm run inspect

# Run the Swift clean-room UI package tests
npm run test:swift

# Launch the interactive browser Canvas simulator (127.0.0.1:4173)
npm run serve
```

## Roadmap (Clean-Room Multi-Phase Plan)

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full design and multi-phase engineering roadmap:

1. **Phase 1 (Current — v0.1.0)**: Deterministic scene graph, Model/Presentation layers, spring physics, headless QA runner, Canvas browser host, and Swift Scene IR emitter.
2. **Phase 2**: Dedicated Web Worker separation (App Worker / Shell Worker / Compositor Worker), WebGPU/Skia CanvasKit renderer, and Metro/React Native bundler bridge.
3. **Phase 3**: Swift-to-WebAssembly (64-bit Wasm) clean-room UIKit/SwiftUI modules, deferred SDK module splitting, and automated iOS Simulator pixel-diff CI grading.

## Legal & Clean-Room Notice

OpenPeach is an independent MIT-licensed clean-room implementation built solely from public documentation and architectural concepts. It contains no proprietary code, private frameworks, or binary assets from Apple, Google, or Peach.
