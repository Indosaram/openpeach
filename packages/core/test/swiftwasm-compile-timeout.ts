/**
 * Per-test budget for tests that run a cold `swift build --swift-sdk <wasm>` (fresh cache dir, so
 * SwiftPM resolves, plans and compiles every OpenPeachSwiftUI SDK module from scratch).
 * A cold e2e build measured 446 s end to end at load average 170-850 (resolution 64 s, build
 * planning 95 s, compile + link 267 s), so a 120 s budget kills the compiler mid-build.
 */
export const SWIFTWASM_COLD_COMPILE_TIMEOUT_MS = 600_000;
