---
title: Verified Benchmarks
description: Pixel-diff conformance against iOS 27.2 Simulator, 4-framework preview scoreboard, performance timings, and formal verification.
---

OpenPeach is graded against real `iOS 27.2` Simulator baselines (`1206x2622@3x`, `threshold=12`, `ignoreTopPx=0`, `ignoreBottomPx=0`) with zero-line git diff on external upstream apps.

## Conformance & Performance Summary

| Metric | Verified Result |
| --- | --- |
| **SwiftUI-14 Conformance (`iOS 27.2`)** | **14 / 14 `< 0.5%`** RGBA pixel diff — avg `0.3912%`, max `0.5000%` (`0.499979%` on `10-liquid-glass-materials`) |
| **UIKit-8 Conformance** | **8 / 8 `< 1.0%`** RGBA pixel diff — avg `0.3430%`, max `0.8434%` (`06-shadows-clipping`) |
| **Browser CanvasKit Parity** | **14 / 14 `< 1.0%`** — avg `0.2131%`, max `0.8212%` (`13-sf-symbols-multicolor`), 0 console errors, 0 CJK tofu |
| **Liquid Glass 3-Backend Parity** | Native Metal, CPU, Browser CanvasKit — `tsVsWorker=0.2625%`, `nativeCpuVsTs=0.2687%`, `nativeMetalVsTs=0.2063%` |
| **4-Framework Preview Scoreboard** | **34 / 35 PASS (97.1%)** — RN/Expo `13/14`, SwiftUI `12/12`, Capacitor `4/4`, Flutter `5/5` |
| **Unmodified Upstream Apps** | **16 / 16 C4 apps** + **12 / 12 held-out apps** + **8 / 8 behavioral parity scenarios** |
| **Swift 6 & Compositor Gates** | **156 / 156** Swift 6 tests (`OpenPeachSDK`) · **4 / 4** 120fps compositor gates |
| **SwiftWasm Phase A / B Shrink** | Phase A: `13.38 MB` raw / `5.01 MB` gzip (`~501 ms` warm edit, `169x` cache) · Phase B `--embedded=auto`: `117.6–233.8 KB` raw / `46.1–85.7 KB` gzip (`-98.3%` to `-99.1%`) · Range `206` `89.88%` avoided |
| **120fps Compositor & Layout** | Metal GPU: `0.039 ms` 500-layer / `0.004 ms` Liquid Glass `sigma=24` · CPU 3x fallback: `3.175 ms` Liquid Glass · `computeLayout`: `0.119 ms` p50 · `computeDamageRects`: `0.003 ms` |
| **Binary Streaming & Rust Wasm** | OPSD v1 binary WS: `0.419 ms` p50 / `21.9 KB` (`-88.4%` wire) · `openpeach_engine.wasm` (`2.69 KB`): `0.025 ms` 10k-spring batch · `0.37–0.45 ms` 3x RGBA diff |
| **Single-Package CLI Budget** | `3.4954 MiB` `bun pm pack` tarball (`<= 3.6 MiB`), bundled fonts `<= 500 KB` each, zero proprietary Apple fonts |

## 4-Framework Preview Scoreboard

| Framework | Pass Rate | Median Build (ms) | Median FMF (ms) | Median Gzip Bundle (KB) |
| --- | ---: | ---: | ---: | ---: |
| `react-native` | **13/14** (92.9%) | 106 | 334 | 230 |
| `swiftui` | **12/12** (100%) | 25755 | 346 | 5335 |
| `capacitor` | **4/4** (100%) | 78 | 354 | 870 |
| `flutter` | **5/5** (100%) | 79 | 839 | 2445 |

## Core 10-App iOS Simulator Pixel-Diff Breakdown

Average `0.5811%`, Max `0.9114%` (plus 6 complex Chrome E2E apps under `< 1.00%`: `expo-tab-router`, `rn-query-boilerplate`, `expo-stepcounter`, `swiftui-bookworm`, `swiftui-moonshot`, `swiftui-flashzilla`):

| App | Framework | Upstream Source | RGBA Diff | Status |
| --- | --- | --- | ---: | --- |
| Expo Blank | RN / Expo | `expo/examples` (`blank`) | `0.32%` | PASS |
| Expo StickerSmash | RN / Expo | `expo/examples` (`stickersmash`) | `0.40%` | PASS |
| Expo TypeScript Starter | RN / Expo | `expo/typescript-starter-example` | `0.65%` | PASS |
| React Native Calculator | React Native | `shubhu3dev/react-native-calculator` | `0.86%` | PASS |
| Expo React Navigation | RN / Expo | `expo/examples` (`with-react-navigation`) | `0.91%` | PASS |
| HackingWithSwift iExpense | SwiftUI | `twostraws/HackingWithSwift` (`project7`) | `0.17%` | PASS |
| HackingWithSwift BucketList | SwiftUI | `twostraws/HackingWithSwift` (`project14`) | `0.22%` | PASS |
| HackingWithSwift CupcakeCorner | SwiftUI | `twostraws/HackingWithSwift` (`project10`) | `0.63%` | PASS |
| SwiftUI Landmarks | SwiftUI | `iamageo/SwiftUI-Landmarks` | `0.79%` | PASS |
| HackingWithSwift WeSplit | SwiftUI | `twostraws/HackingWithSwift` (`project1`) | `0.86%` | PASS |

## Formal Verification & CI Reproduction

Concurrency, CAS lease recovery, and rebuild/streaming state-machine invariants are checked continuously using TLA+ (`specs/ShareCasAndLocks.tla`, `specs/RebuildAndStreaming.tla`), trace checks, Kani Rust proofs, `proptest`, and `fast-check`:

```bash
bun run verify:formal
bun run bench:swiftui-conformance
bun run bench:uikit-conformance
bun run bench:preview
bun run bench:ci
bun run pack:check
```
