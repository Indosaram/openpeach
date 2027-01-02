# OpenPeach native-host test harness

Wires `native/hosts/{macos,ios,linux}` into a build path and verifies the native
compositor frame loop is driven on the display clock (macOS/iOS) or on the
headless C++ frame stepper (Linux) with no JS on the frame path. This is the
harness for peach-feature-parity todo 5.

## Layout

- `CMakeLists.txt`: one harness project. On macOS it builds
  `op_frame_loop_probe` + `op_make_scene` + `op_ios_host_frame_loop_check`;
  on Linux it builds `openpeach_linux_host` + `op_make_scene`.
- `op_frame_loop_probe.mm` (macOS): creates the compositor (Metal backend),
  loads a representative OPCM scene, then drives `op_frame_loop_step` from a
  real `NSScreen` `CADisplayLink` (display clock, `link.targetTimestamp`) and
  presents each frame through the zero-copy `CAMetalLayer` Metal drawable
  path. Writes per-tick JSONL (display timestamps + frame-loop telemetry) and
  a PNG of the scene.
- `op_make_scene.cpp`: emits the representative scene (root + card + text +
  scroll list + sheet, same content class as the compositor conformance
  tests) as a single OPCM commit the hosts consume.
- `op_ios_host_frame_loop_check`: object-library target compiling
  `native/compositor/op_frame_loop.cpp` with `OP_FRAME_LOOP_STANDALONE=1`,
  the exact TU and define the iOS host (`native/hosts/ios`) builds. Guards the
  iOS host's C-ABI bridge surface against drift.
- `linux-verify.sh`: full Linux pipeline for a fresh Blaxel sandbox (Alpine
  x86_64). Shallow-clones pinned Skia + minimal externals, builds Skia with
  `skia_use_egl=true`, compiles the ICU subset (`icumake.sh`, RTTI on, no
  renaming -> `_74` symbol suffix, PIC) plus the `icudt74_dat` data blob,
  rebuilds the compositor with EGL on Mesa llvmpipe/surfaceless, runs ctest,
  then runs the linux host 240-frame batch on the EGL backend + a Vulkan
  capability probe.
- `icumake.sh`: compiles `icu/source/{common,i18n}/*.cpp` into a static
  `libicu.a` Skia's skunicode_icu can link. RTTI must be ON (several ICU TUs
  use dynamic_cast/typeid) and renaming OFF (default `_74` suffix) to match
  Skia's expectations.

## Build (macOS)

```
cmake -S native/host-harness -B native/host-harness/build
cmake --build native/host-harness/build -j
cmake -S native/hosts/macos -B build-mac-host && cmake --build build-mac-host -j
```

The compositor dylib must exist first (`native/compositor/build/libopenpeach_compositor.dylib`).

## Run (macOS display clock)

```
native/host-harness/build/op_make_scene /tmp/scene.opcm 393 852
native/host-harness/build/op_frame_loop_probe \
  --frames 240 --scene /tmp/scene.opcm \
  --png /tmp/scene.png --frames-json /tmp/frames.jsonl
```

The summary JSON on stdout carries: `interval_ms_{min,p50,p99,max}` measured
from high-resolution `CADisplayLink.targetTimestamp` deltas (real per-refresh
pacing), `presented`, `ts_boundary_calls` (must be 0), and the PNG path. The
per-tick `--frames-json` `link_ts_ms` field is truncated to whole ms (display
wall-clock); use the summary interval stats for pacing. Exit 3 = zero-TS gate
failed, 4 = PNG capture failed.

Verified on this Mac (Apple M4 Max, ProMotion): 240/240 presented,
`ts_boundary_calls=0`, interval p50 8.333 ms / p99 12.502 ms / max 26.304 ms
at 120 Hz, PNG `/tmp/opfix-t5/mac-scene.png`.

## Linux (headless, EGL/surfaceless)

GPU-less path, verified in a Blaxel sandbox:

```
# inside the sandbox, with the repo subset at /work
sh /work/native/host-harness/linux-verify.sh
```

The script ends with ctest (2/2 green) and the linux host 240-frame EGL batch:
`backend=egl, frames=240, under_budget=240, ts_boundary_calls=0, png_ok=true`.

Decision: **Linux is scoped to the verified EGL/surfaceless path.** The white
paper's Linux host targets Dawn on Vulkan, but the prebuilt linux-x64 Skia and
the source-built `skia_use_egl` Skia both lack Vulkan symbols; `--vulkan` falls
back to the CPU backend. Vulkan requires a Vulkan-enabled Skia build (new
dependency: `skia_use_vulkan=true` + a Vulkan ICD) and is a named gap, not
asserted here. Mesa llvmpipe is software GL, so this verifies the compositor's
EGL drive path and zero-JS frame loop, not hardware Vulkan presentation.

## iOS

`native/hosts/ios` builds as an Xcode project via `xcodegen`. A manual-signing
build against a physical device (repo rule: no simulators for device
comparison):

```
cd native/hosts/ios && xcodegen generate
xcodebuild -project OpenPeachIOSHost.xcodeproj -scheme OpenPeachIOSHost \
  -destination 'generic/platform=iOS' \
  DEVELOPMENT_TEAM=<TEAM_ID> CODE_SIGN_STYLE=Manual \
  CODE_SIGN_IDENTITY='iPhone Developer' \
  PROVISIONING_PROFILE_SPECIFIER=<profile> build
```

Deploy to a paired, unlocked physical device and read frame telemetry from the
device console. The device must be unlocked at install time (a locked device
fails `devicectl` install with error 10003 / MobileInstallation 1016).

## Cold-start measurement (todo 6a)

`op_cold_start_probe` + `run-cold-start.sh` measure cold-start-to-first-frame
on the macOS native host. One process = one measurement; the runner spawns N
fresh processes and, in `--mode cold`, removes the user-level OS Metal shader
cache (`$(getconf DARWIN_USER_CACHE_DIR)com.apple.metal{,fe}`) before each run.

- START event: probe `main()` entry on `mach_continuous_time`.
- END event: the first present command-buffer GPU completion
  (`addCompletedHandler` on the buffer that presents the first CAMetalDrawable).
  In a headless harness the drawable is dropped by CoreAnimation
  (`MTLDrawable.presentedTime` stays 0.0), so the last honest in-process
  timestamp is the present's GPU completion; the frame reaches the glass at the
  next vsync, at most one refresh later.
- Independent validation: `run-cold-start.sh --validate-log` streams the
  probe's `os_signpost` interval (subsystem `dev.openpeach.coldstart`, name
  `cold_start`) with `log stream --signpost --info` and compares the
  externally-timestamped begin->end duration against the in-process
  `cold_start_ms` within a tolerance; `--validate-warm` proves cleared-cold
  p50 > warm p50 (cache-clearing bites).

Build and run:

```
cmake --build native/host-harness/build --target op_cold_start_probe op_make_scene
native/host-harness/run-cold-start.sh --runs 12 --mode cold \
  --jsonl /tmp/opfix-t6a/cold-runs.jsonl --validate-log --validate-warm
```

Measured baseline on this Mac (Apple M4 Max, macOS 27.2, 393x852@2, N=12):
min=126.971 p50=135.394 p95=151.331 p99=152.223 max=152.446 ms; log-stream
validation agreed within 11.827 ms (tol 15 ms); cleared-cold p50 134.466 ms >
warm p50 34.578 ms. Raw per-run timings:
`.omo/evidence/task-6a-peach-feature-parity.log`. This is a native-host
surface; the 0.95 s target in todo 6 is a browser open-to-first-paint, so the
surfaces differ and the numbers are not directly comparable.

iOS gap: no physical iOS device was reachable in this session, so the harness
is Mac-native only. Reusing it on iOS needs the probe compiled into the
`native/hosts/ios` app and a physically-connected iPhone (repo rule: physical
devices only for device comparison).
