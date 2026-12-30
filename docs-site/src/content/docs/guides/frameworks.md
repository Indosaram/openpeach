---
title: Supported Frameworks
description: How OpenPeach runs unmodified React Native/Expo, SwiftUI, Capacitor, Flutter, and Kotlin/Compose apps.
---

OpenPeach executes unmodified apps across four primary mobile frameworks (**34/35 PASS, 97.1%** on the real-world preview scoreboard) plus a clean-room Kotlin/Compose target.

## React Native & Expo

- **Pipeline**: Bundles app source with Bun and runs the real upstream `ReactFabric` renderer wired to `FabricBridge`, paired with universal `wasm32` native package autolinking and Reanimated UI-thread worklets.
- **Zero-Diff Compatibility**: Targets unmodified Expo and React Native repositories (`13/14 PASS` on the 4-framework scoreboard, `8/8 < 1.0%` RGBA pixel diff on the C4 benchmark).
- **Bundle Size**: ~100–230 KB gzipped per app when sharing immutable runtime assets (`-11.5%` static runtime split savings).

```bash
bunx @openpeach/cli run ./my-expo-app --device iphone-17-pro
```

To inspect native module compatibility and generate an `openpeach.config.ts` stub for a React Native project:

```bash
bunx @openpeach/cli compat ./my-expo-app
```

## SwiftUI & UIKit (SwiftWasm)

- **Clean-Room SDK**: Compiles unmodified SwiftUI projects to WebAssembly against a single clean-room Swift 6 SDK (`OpenPeachSDK`) covering `SwiftUI`, `UIKit`, `QuartzCore`, `CoreText`, `Foundation`, `Observation`, `CoreLocation`, `WeatherKit`, `CoreMotion`, `CoreBluetooth`, `PhotosUI`, `AVKit`, and `Charts`.
- **Icons & CJK Typography**: Ships 160+ multicolor SF Symbols vector definitions and on-demand OFL Noto Sans KR/JP cached in `.openpeach-cache/fonts/` with zero proprietary Apple fonts.
- **Phase A & Phase B Size Optimization**:
  - **Phase A** (default): Import-graph pruning, `--gc-sections`, `wasm-opt -Oz`, and `sdk-link-manifest.json` direct linking (`13.38 MB` raw / `5.01 MB` gzip, `~501 ms` warm 1-line edit, `169x` shared cache hits).
  - **Phase B** (`--embedded auto|force`): Opt-in `OpenPeachEmbeddedSDK` compiles eligible apps (`NavigationStack`, `TabView`, `Form`, `Picker`, `Slider`, `Stepper`, `ProgressView`, `LazyVGrid`, `.sheet`, `.alert`, lightweight `Foundation`/`UIKit`/`SwiftData`) down to **`117.6–233.8 KB` raw / `46.1–85.7 KB` gzip (`-98.3%` to `-99.1%`)**.
  - **Deferred Packs**: HTTP Range `206` split packs avoid `89.88%` of SDK payload on cold start.

```bash
# Run with live HMR
bunx @openpeach/cli run ./SwiftUI-Landmarks --device iphone-17-pro

# Compile standalone stripped .wasm binary
bunx @openpeach/cli build-swiftwasm --project ./SwiftUI-Landmarks --out ./app.wasm --embedded auto
```

## Capacitor (React / Vue / Angular)

- **Pipeline**: Auto-detects `capacitor.config.{json,ts,js}` and serves `webDir` inside a device-framed WebView shim with safe-area insets and mobile chrome (`4/4 PASS` across Ionic React, Vue, and Angular apps).
- **Typical Payload**: ~300–870 KB gzipped, zero backend required.

```bash
bunx @openpeach/cli build ./my-capacitor-app --out ./dist-preview
```

## Flutter

- **Pipeline**: Builds the Flutter web JS/CanvasKit target and deduplicates heavy `flutter-canvaskit/<sha256-8>/` runtime files into shared immutable assets (`5/5 PASS` across Material 3, Cupertino Gallery, Navigation, Forms, and Animations).
- **Typical Payload**: ~2.4 MB gzipped with shared assets enabled (down from ~7.6 MB pruned standalone / ~20 MB unpruned).

## Kotlin / Jetpack Compose

- **Pipeline**: Clean-room `OpenPeachCompose` DSL emitting the same unified `SceneTree` IR JSON as React Native and SwiftUI.
- **Verification**: Run the built-in target with `bunx @openpeach/cli serve --target kotlin` or `bun run test:kotlin` from the repository root.
