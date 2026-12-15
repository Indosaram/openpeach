# OpenPeach

An open-source, **Bun-powered**, clean-room mobile UI simulator implementing the full architectural blueprint from the public [Peach white paper](https://peachsim.com/why).

Instead of booting a full mobile OS image, OpenPeach replaces the platform at the **framework and compositor layer**—combining a **native C++20 engine (`bun:ffi`)**, clean-room **iOS Swift / React Native / Android Kotlin-Compose** frameworks, a **multi-worker WebGPU/Canvas2D browser host with Liquid Glass**, **CPU-only WebSocket scene streaming & `.oprec` Go-Live recording**, and a **Pixel-Diff + Detox QA harness**.

## Architecture & Packages

| Module | Stack | Capabilities |
| :--- | :--- | :--- |
| `native/engine` | C++20 + CMake | Shared library (`libopenpeach_engine.dylib`) exporting Core Animation spring physics, FNV-1a scene hashing, and RGBA pixel-diff + heatmap kernels |
| `packages/core` | Bun + TypeScript + `bun:ffi` | Scene Graph, Flexbox layout, Liquid Glass descriptors, damage-rect tracking, Model/Presentation layers, deterministic `FrameLoop`, `DeferredSDKRegistry` + byte-range slice loader |
| `swift/OpenPeachKit` | Swift 6 | Clean-room `UIKit` (`UIView`, `UILabel`, `UIButton`, `UITextField`, `UIScrollView`, `UITableView`, `UIViewController`, `UINavigationController`), `SwiftUI` (`VStack`, `HStack`, `ZStack`, `Text`, `Button`, `List`, `ScrollView`, `NavigationStack`, `.glassEffect()`), `CoreAnimation`, `Foundation` (`OPUserDefaults`, `OPURLSessionReplay`) |
| `packages/react-native` | Bun + TypeScript | Clean-room `View`, `Text`, `TouchableOpacity`, `Pressable`, `TextInput`, `ScrollView`, `FlatList`, `StyleSheet`, `Animated.spring`, and Expo/TurboModule/Nitro `NativeModules` registry |
| `kotlin/OpenPeachCompose` | Kotlin | Clean-room Compose DSL (`Modifier`, `Column`, `Row`, `Box`, `Text`, `Button`, `LazyColumn`) emitting shared OpenPeach Scene IR JSON |
| `packages/streaming` | Bun + TypeScript | CPU-only scene diff protocol, `SessionRoleManager` (1 controller + N spectators), adaptive `PlayoutBuffer` (minTransit + p95Jitter capped at 50ms, idle bypass), `.oprec` zero-pixel `SceneRecorder` & `GoLiveResumer` |
| `packages/web` | OffscreenCanvas + WebGPU/Canvas2D | Multi-worker browser host (`compositor-worker.js`), Liquid Glass frosted backdrop pass, damage-rect & hitbox overlays, Accessibility Tree inspector, `.oprec` scrubber + **Go Live Here** |
| `packages/qa` & `packages/detox` | Bun + TypeScript | `QARunner`, `<1.0%` RGBA `compareRgbaBuffers` + magenta diff heatmap, `NetworkReplayTape`, `ByteBudgetGuard`, and drop-in Detox driver (`element(by.id(...)).tap()`) |
| `packages/cli` | `Bun.serve` (HTTP + WS) | `openpeach serve`, `openpeach test`, `openpeach record`, `openpeach replay`, `openpeach inspect` |

## Quick Start (Bun)

```bash
# 1. Build the native C++20 compositor library (libopenpeach_engine.dylib)
bun run build:native

# 2. Run the full Bun test suite (core, react-native, streaming, qa, detox)
bun test

# 3. Run Swift 6 clean-room framework tests
bun run test:swift

# 4. Compile & run Kotlin/Compose clean-room SDK
bun run test:kotlin

# 5. Run headless deterministic QA flow
bun run qa

# 6. Launch the interactive browser simulator (127.0.0.1:4173)
bun run serve
```

## Legal & Clean-Room Notice

OpenPeach is an independent MIT-licensed clean-room implementation built solely from public documentation and architectural concepts. It contains no proprietary code, private frameworks, or binary assets from Apple, Google, or Peach.
