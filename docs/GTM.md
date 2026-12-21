# OpenPeach v1.0.0 — GTM Launch Kit

Ready-to-execute launch checklist and copy for OpenPeach `v1.0.0`. Every number below is grounded in `benchmarks/PREVIEW_SCOREBOARD.md`, `README.md`, `docs/HOSTING.md`, and `docs/PRODUCTION.md`.

## 1. Pre-Launch Checklist

- [ ] **npm publish `@openpeach/cli`**
  - Run `bun run pack:check` to verify the `2.85 MB` single-package tarball and `bunx` smoke tests.
  - Publish `@openpeach/cli@1.0.0` (with provenance) and verify `bunx @openpeach/cli --version` prints `1.0.0`.
  - Verify the non-Bun installer (`https://raw.githubusercontent.com/Indosaram/openpeach/main/scripts/install.sh`) fetches and executes cleanly on macOS arm64 and Linux x64.
- [ ] **GitHub Release `v1.0.0`**
  - Tag `v1.0.0` on `main`, attach release notes linking to `benchmarks/PREVIEW_SCOREBOARD.md`, `docs/HOSTING.md`, and `https://indosaram.github.io/openpeach/#playground`.
  - Confirm `docs/assets/hero/openpeach-hero-readme.gif` and `docs/assets/openpeach-demo.gif` render on GitHub.
- [ ] **GitHub Repository Topics & Social Preview**
  - Set topics: `react-native`, `expo`, `swiftui`, `swiftwasm`, `flutter`, `capacitor`, `skia`, `canvaskit`, `mcp`, `mobile-simulator`, `bun`, `webassembly`.
  - Confirm repo description and homepage point to `https://indosaram.github.io/openpeach/`.
- [ ] **Fly.io Platform Deploy**
  - Run `fly deploy --config deploy/fly.toml` with `OPENPEACH_PLATFORM_MASTER_KEY`, `OPENPEACH_WORKER_URL`, `OPENPEACH_WORKER_TOKEN`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` set (see [PRODUCTION.md](PRODUCTION.md)).
  - Verify `/_openpeach_shared/*` serves immutable cache headers and `/p/<id>/` returns `Content-Security-Policy: sandbox allow-scripts allow-forms allow-pointer-lock`.
- [ ] **XenoCI Mac mini M4 Smoke**
  - Run `BOX_API_KEY="box_live_..." bun run smoke:xenoci --mode device-build`.
  - Run TestFlight verification with tenant ASC credentials: `bun run smoke:xenoci --mode testflight`.
  - Confirm `video/x-promo/out/openpeach-x-promo.mp4` plays cleanly with audio/captions before posting the X thread.

## 2. Show HN

**Title**
> Show HN: OpenPeach – Run unmodified RN, SwiftUI, Capacitor, and Flutter in the browser (zero VM)

**Launch Comment**
> Hi HN — I built OpenPeach, an MIT-licensed clean-room runtime that runs unmodified mobile apps directly in the browser without booting an iOS/Android OS VM or streaming video.
>
> Live interactive playground: https://indosaram.github.io/openpeach/#playground
> Repo: https://github.com/Indosaram/openpeach
>
> **How it works**
> Instead of virtualizing a mobile OS, OpenPeach replaces the platform at the framework and compositor boundary:
> - React Native / Expo (real upstream `ReactFabric` + universal `wasm32` native autolinking) and SwiftUI (compiled to stripped SwiftWasm against a clean-room `OpenPeachSDK`) lower into a single deterministic `SceneTree` IR.
> - Frames render via a Native Skia C++20 compositor (`bun:ffi`) with CanvasKit/Skia WebGL parity in the browser.
> - Capacitor (React/Vue/Angular) and Flutter targets run through the same static preview and inspector pipeline.
>
> **Benchmarks (0 lines changed in the apps under test)**
> - 4-framework preview scoreboard: **34/35 unmodified open-source apps PASS (97.1%)** — SwiftUI `12/12`, Capacitor `4/4`, Flutter `5/5`, React Native/Expo `13/14`.
> - Pixel parity vs. real iOS Simulator baselines: **16/16 C4 + 8/8 UIKit-8 apps under 1.0% RGBA pixel diff** (per-channel threshold 12).
> - Single **2.85 MB** Bun-only CLI tarball.
>
> **Try it locally or in CI**
> - Run: `bunx @openpeach/cli run ./your-app` (or standalone shell installer without Bun: `curl -fsSL https://raw.githubusercontent.com/Indosaram/openpeach/main/scripts/install.sh | sh`)
> - AI agent / MCP server: `bunx @openpeach/cli mcp` exposes `describe`, `do`, and `screenshot` tools (plus `SKILL.md` for Claude Code, Cursor, and Codex).
> - PR previews: `bunx @openpeach/cli init-ci --publish-preview` scaffolds a 2-tier GitHub Actions workflow — Zero-VM static previews on every PR, optional real-iPhone / TestFlight builds via `openpeach worker` (local Mac or XenoCI M4).
>
> The core scheduling, billing, CAS/locking, and streaming state machines are checked with TLA+ specs, Kani Rust proofs, and `fast-check` property tests in `specs/`.
>
> OpenPeach is an independent MIT clean-room project inspired by the public architectural concepts in the Peach white paper, with no proprietary code or assets from Apple, Google, or Peach. Would love feedback on what real-world apps you'd like to test against it next (and the 1/35 RN runtime edge case in `heldout-supabase-user-management`).

## 3. X (Twitter) 5-Tweet Launch Thread

Attach **`video/x-promo/out/openpeach-x-promo.mp4`** to Tweet 1.

1. **Tweet 1 (Hook + Video)**
   > Meet OpenPeach v1.0.
   >
   > Run unmodified React Native/Expo, SwiftUI, Capacitor, and Flutter apps right in the browser. Zero mobile OS VM. Zero video streaming.
   >
   > Try the live playground: https://indosaram.github.io/openpeach/#playground
   >
   > [Attach: `video/x-promo/out/openpeach-x-promo.mp4`]

2. **Tweet 2 (Benchmarks)**
   > Tested on unmodified open-source apps (0 lines changed):
   >
   > • 34/35 PASS across 4 frameworks (97.1%)
   > • 16/16 + 8/8 apps <1.0% RGBA pixel diff vs iOS Simulator
   > • RN median build: 106 ms · 230 KB gzip
   > • SwiftUI: 12/12 PASS via SwiftWasm
   > • Capacitor 4/4 · Flutter 5/5

3. **Tweet 3 (Developer UX + AI/MCP)**
   > One command to run locally, and built-in MCP so AI agents can actually see and drive your app:
   >
   > `bunx @openpeach/cli run ./your-app`
   > `bunx @openpeach/cli mcp`
   >
   > Exposes `describe`, `do`, and `screenshot` — plus `SKILL.md` for Claude Code, Cursor, and Codex.

4. **Tweet 4 (PR Previews + Real iPhone Hybrid)**
   > Instant PR previews without paying for idle macOS VMs:
   >
   > `bunx @openpeach/cli init-ci --publish-preview`
   >
   > Zero-VM static preview on every PR. When you need native hardware or TestFlight, escalate to `openpeach worker` on your own Mac or XenoCI M4.

5. **Tweet 5 (Open Source + CTA)**
   > OpenPeach is MIT-licensed, clean-room, and formally verified (TLA+ specs, Kani Rust proofs, fast-check in `specs/`).
   >
   > 2.85 MB Bun-only CLI (or no-Bun `curl` installer).
   >
   > GitHub: https://github.com/Indosaram/openpeach
   > Live Playground: https://indosaram.github.io/openpeach/#playground

## 4. Framework-Specific Reddit & Korean Community Outlines

### `r/reactnative`
- **Title**: OpenPeach v1.0: Run unmodified RN/Expo apps in the browser via real ReactFabric + Skia/CanvasKit (13/14 PASS, <1% diff vs iOS Simulator)
- **Angle**: Real upstream `ReactFabric` + universal `wasm32` native autolinking (not a fake DOM shim).
- **Key stats**: `106 ms` median build, `334 ms` median first meaningful frame, `230 KB` median gzip, `expo-blank`, `stickersmash`, `with-react-navigation`, `ignite-boilerplate`, `rn-community-template` all passing. Honest note on the 1 failure (`heldout-supabase-user-management`).
- **Demo/CTA**: Playground link, `bunx @openpeach/cli run ./your-app`, `init-ci --publish-preview` for PR preview links, `mcp` for Claude Code/Cursor/Codex UI loops.

### `r/SwiftUI`
- **Title**: OpenPeach v1.0: Compile unmodified SwiftUI apps to SwiftWasm & preview them in the browser (12/12 PASS, <1% diff)
- **Angle**: Single clean-room `OpenPeachSDK` (`SwiftUI`, `UIKit`, `QuartzCore`, `CoreText`, `Observation`), Phase A/B SwiftWasm shrink (`--embedded=auto` down to 117.6–233.8 KB raw / 46.1–85.7 KB gzip for small apps, ~501 ms warm edit).
- **Key stats**: 12/12 SwiftUI apps pass (`Landmarks`, `WeSplit`, `iExpense`, `CupcakeCorner`, `BucketList`, `Bookworm`, `Moonshot`, `Flashzilla`, `Scrumdinger`, `Food Truck`, `Backyard Birds`, `jinxiansen/SwiftUI`), `137/137` Swift 6 SDK tests, `346 ms` median FMF.
- **Demo/CTA**: Playground link, `bunx @openpeach/cli build-swiftwasm --project ./your-app`, optional real-iPhone/TestFlight escalation via `openpeach worker`.

### `r/FlutterDev`
- **Title**: OpenPeach v1.0: Zero-VM PR preview hub for Flutter (5/5 PASS) alongside RN, SwiftUI, and Capacitor
- **Angle**: Fast static browser previews with shared immutable `flutter-canvaskit/` caching (drops per-app gzip payload to ~2.4 MB median from ~7.6 MB pruned / ~20 MB unpruned) and 1-command GitHub Actions PR preview comments.
- **Key stats**: 5/5 Flutter apps PASS (`material-3-demo`, `navigation-routing`, `form-app`, `animations`, `cupertino-gallery`), `79 ms` median packaging build, `839 ms` median FMF.
- **Demo/CTA**: `bunx @openpeach/cli init-ci --publish-preview`, `docs/HOSTING.md` immutable CDN cache headers, MIT clean-room repo link.

### GeekNews (`news.hada.io`)
- **Title**: OpenPeach v1.0 – VM 없이 브라우저에서 네이티브 모바일 앱(RN/Expo, SwiftUI, Capacitor, Flutter) 실행하기
- **Outline**:
  1. 문제 정의: 모바일 OS VM/에뮬레이터 부팅 비용과 영상 스트리밍 방식의 한계.
  2. 접근법: OS 대신 프레임워크/컴포지터 경계 교체(`SceneTree` IR + Native Skia C++20 / CanvasKit WebGL).
  3. 실측 지표: 4개 프레임워크 원본 앱 `34/35 PASS (97.1%)`, iOS 시뮬레이터 대비 `16/16 + 8/8` `<1.0%` RGBA 픽셀 오차, `2.85 MB` Bun 단일 패키지.
  4. AI 에이전트 연동: `bunx @openpeach/cli mcp` (`describe`, `do`, `screenshot`, `SKILL.md`).
  5. PR 프리뷰 & 실기기 하이브리드: `init-ci --publish-preview` + `openpeach worker`(로컬 Mac / XenoCI M4).
  6. 정형 검증 & 라이선스: `specs/` 내 TLA+, Kani, `fast-check` + MIT 클린룸.
  7. 링크: Live Playground, GitHub, `benchmarks/PREVIEW_SCOREBOARD.md`.

### Disquiet (`disquiet.io`)
- **Title**: 모바일 앱 PR 프리뷰를 0.3초 만에 브라우저로 — OpenPeach v1.0 오픈소스 출시
- **Outline**:
  1. 빌드·실기기 공유를 기다리지 않고 링크 하나로 RN/Expo·SwiftUI·Capacitor·Flutter 앱을 공유하는 워크플로우.
  2. 데모 영상/GIF 삽입 (`video/x-promo/out/openpeach-x-promo.mp4` 또는 `docs/assets/openpeach-demo.gif`).
  3. Claude Code / Cursor / Codex가 직접 앱 화면을 보고 누르는 MCP 연동.
  4. 무료/셀프호스팅(`bunx @openpeach/cli`) + 팀용 Pro/Team(호스팅 PR Preview Hub, 실기기/TestFlight 빌드).
  5. 커뮤니티 피드백 요청: 실제 서비스 앱 테스트 및 우선 지원 희망 라이브러리 수집.
