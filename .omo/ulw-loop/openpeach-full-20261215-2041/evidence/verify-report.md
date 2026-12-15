# OpenPeach Independent Verification Report (Goal g5-independent-verify)

- **Role / Rigor**: Independent Release Verifier / HEAVY
- **Worktree**: `/Users/indo/code/project/openpeach`
- **Timestamp**: `2026-12-15T20:51:30+09:00`
- **Overall Gate Status**: **PASS (with non-blocking `package.json` script hygiene findings)**
  - All 6 verification checks passed via live execution.
  - Note: `bun run test:kotlin` failed with exit code `127` (`./gradlew: No such file or directory`), while the specified fallback (`kotlinc` + `java -jar`) passed 100%. No repository code was modified by the verifier.

## Summary Matrix

| # | Check | Status | Exit Code | Key Metrics / Output |
|---|-------|--------|-----------|----------------------|
| 1 | Native C++20 Build & Bun FFI | **PASS** | `0` | `openpeach_engine` built; `loaded: true`, `version: "openpeach-engine/0.2.0 (C++20)"` |
| 2 | Full Bun Test Suite | **PASS** | `0` | `31 pass`, `0 fail`, `740 expect() calls` across 4 test files (`156.00ms`) |
| 3 | Swift 6 Clean-Room SDK | **PASS** | `0` | `5 tests, 0 failures` in `OpenPeachKitTests` (`0.008s`) |
| 4a | Android Kotlin (`bun run test:kotlin`) | **FAIL** | `127` | `./gradlew: No such file or directory` in `kotlin/OpenPeachCompose` |
| 4b | Android Kotlin (`kotlinc` fallback) | **PASS** | `0` | Compiled & ran `OpenPeachCompose.kt`, printed valid Scene IR JSON, deleted temp jar |
| 5a | CLI QA (`bun run qa`) | **PASS** | `0` | `6 actions, 32 frames, 7.04ms` |
| 5b | CLI Record & Go-Live Replay | **PASS** | `0` | `32 commits, 6 inputs, 1 network, 92.89 KB`; replay verified (`frame=32`, `hash=84d4cd2b`) |
| 6 | Live Server (`:4181`) & WebSocket | **PASS** | `0` | `GET /` 200 HTML, `GET /api/scene` 200 JSON, `ws://127.0.0.1:4181/ws` handshake + `role_assigned` + `scene_diff` |

---

## Detailed Check Results

### 1. Native C++20 Build & Bun FFI — PASS

**Command**:
```bash
bun run build:native && bun -e "import { isNativeLoaded, nativeEngineVersion } from './packages/core/src/index.ts'; console.log({ loaded: isNativeLoaded(), version: nativeEngineVersion() })"
```
**Exit Code**: `0` (`1429ms`)
**Observed Output**:
```text
-- Configuring done (0.3s)
-- Generating done (0.1s)
-- Build files have been written to: /Users/indo/code/project/openpeach/native/engine/build
[100%] Built target openpeach_engine
{
  loaded: true,
  version: "openpeach-engine/0.2.0 (C++20)",
}
```

### 2. Full Bun Test Suite — PASS

**Command**:
```bash
bun test
```
**Exit Code**: `0` (`239ms` total, `156.00ms` test runner)
**Observed Metrics**:
- `packages/core/test/core.test.ts`: 11 pass, 0 fail
- `packages/react-native/test/react-native.test.ts`: 6 pass, 0 fail
- `packages/qa/test/qa.test.ts`: 9 pass, 0 fail
- `packages/streaming/test/streaming.test.ts`: 5 pass, 0 fail
- **Total**: `31 pass`, `0 fail`, `740 expect() calls` across 4 files.

### 3. Swift 6 Clean-Room SDK — PASS

**Command**:
```bash
swift test --package-path swift/OpenPeachKit
```
**Exit Code**: `0` (`5563ms`)
**Observed Output**:
```text
Test Suite 'OpenPeachKitTests' passed at 2026-12-15 20:50:16.321.
	 Executed 5 tests, with 0 failures (0 unexpected) in 0.006 (0.007) seconds
Test Suite 'All tests' passed at 2026-12-15 20:50:16.321.
	 Executed 5 tests, with 0 failures (0 unexpected) in 0.006 (0.008) seconds
```

### 4. Android Kotlin/Compose Clean-Room SDK — PASS (via `kotlinc` fallback; `bun run test:kotlin` FAIL)

**Command 4a (`bun run test:kotlin`)**:
```bash
bun run test:kotlin
```
**Exit Code**: `127` (`82ms`)
**Verbatim Stderr**:
```text
$ cd kotlin/OpenPeachCompose && ./gradlew test
/opt/homebrew/bin/bash: line 1: ./gradlew: No such file or directory
error: script "test:kotlin" exited with code 127
```

**Command 4b (`kotlinc` fallback)**:
```bash
kotlinc kotlin/OpenPeachCompose/src/OpenPeachCompose.kt -include-runtime -d /tmp/op-kt-verify.jar && java -jar /tmp/op-kt-verify.jar && rm -f /tmp/op-kt-verify.jar
```
**Exit Code**: `0` (`20809ms`)
**Observed Output**:
- Compiled `OpenPeachCompose.kt` cleanly with zero stderr.
- Executed JAR and printed valid Scene IR JSON rooted at `type: "View"`, `testID: "android-home"` containing `hero-banner`, `action-row` (`run-btn`, `reset-btn`), and `task-list` (`ScrollView` with `task-row-0..2`).
- Deleted `/tmp/op-kt-verify.jar`.

### 5. CLI & Recording/Go-Live Replay — PASS

**Command 5a**:
```bash
bun run qa
```
**Exit Code**: `0` (`278ms`)
**Observed Output**:
```text
PASS OpenPeach QA Flow (6 actions, 32 frames, 7.04ms)
  [frame 02] tap      btn-inc -> hash=4bd23d67
  [frame 09] tap      btn-inc -> hash=3b2df9cd
  [frame 16] typeText task-input -> hash=12406395
  [frame 17] tap      btn-add-task -> hash=4b09f476
  [frame 22] scroll   task-list -> hash=692619dd
  [frame 26] tap      btn-reset -> hash=0faeafcc
```

**Command 5b**:
```bash
bun packages/cli/src/cli.ts record --out /tmp/op-g5.oprec && bun packages/cli/src/cli.ts replay /tmp/op-g5.oprec && rm -f /tmp/op-g5.oprec
```
**Exit Code**: `0` (`643ms`)
**Observed Output**:
```text
RECORDED /tmp/op-g5.oprec (32 commits, 6 inputs, 1 network, 92.89 KB, 6 QA steps, 140.28ms)
PASS .oprec Replay & Go-Live Resume (32 commits verified, final frame=32, hash=84d4cd2b, 140.34ms)
```

### 6. Real-Surface Live Server & WebSocket Check — PASS

- **Server Process**: `bun packages/cli/src/cli.ts serve --port 4181` (PID `83812`)
  - Startup log: `OpenPeach Streaming Host listening on 127.0.0.1:4181`
- **HTML Surface (`GET /`)**:
  - Command: `curl -sS -i 127.0.0.1:4181/ | head -n 15`
  - Exit Code: `0`
  - Response: `HTTP/1.1 200 OK`, `Content-Type: text/html; charset=utf-8`, `content-length: 19427`, `<title>OpenPeach — Multi-Worker Scene Streaming Simulator</title>`
- **Scene API (`GET /api/scene`)**:
  - Command: `curl -sS -i 127.0.0.1:4181/api/scene | head -n 15`
  - Exit Code: `0`
  - Response: `HTTP/1.1 200 OK`, `Content-Type: application/json;charset=utf-8`, `Content-Length: 15941`, `frameNumber: 1`, `sceneHash: "25c23781"`, `profile: "iPhone 17 Pro"`
- **Live WebSocket (`ws://127.0.0.1:4181/ws`)**:
  - Exit Code: `0`
  - Observed JSON receipt:
    ```json
    {
      "connected": true,
      "messageCount": 2,
      "messages": [
        {
          "type": "role_assigned",
          "keys": ["type", "clientId", "role", "controllerId", "spectatorCount"],
          "role": "controller",
          "clientId": "client-1"
        },
        {
          "type": "scene_diff",
          "keys": ["type", "seq", "frameNumber", "displayTimestampMs", "sentAtMs", "sceneHash", "isKeyframe", "inMotion", "patches", "springs", "damageRects", "fullScene", "accessibilityTree"],
          "frameNumber": 1,
          "sceneHash": "25c23781"
        }
      ]
    }
    ```

---

## Adversarial Findings (Not Modified by Verifier)

1. **`package.json` `test:kotlin` script broken (Exit 127)**: `"test:kotlin": "cd kotlin/OpenPeachCompose && ./gradlew test"` fails because `kotlin/OpenPeachCompose/gradlew` does not exist. The standalone `kotlinc` build/run succeeds.
2. **`package.json` `test:swift` path drift**: `"test:swift": "swift test --package-path swift/OpenPeachUI"` points to `swift/OpenPeachUI`, while the Swift 6 package lives at `swift/OpenPeachKit`.
3. **`package.json` `.js` vs `.ts` CLI references**: `bin.openpeach`, `serve`, `qa`, and `inspect` still reference `./packages/cli/src/cli.js` (deleted in favor of `cli.ts`). Bun resolves `.js` -> `.ts` transparently today, so `bun run qa` passes, though updating paths to `cli.ts` would avoid ambiguity.

---

## Cleanup Receipt

- **Background Server Stopped**: Process `proc_47cb783db6b9` (PID `83812`, `bun packages/cli/src/cli.ts serve --port 4181`) terminated with `SIGTERM` at `2026-12-15T11:51:21.066Z`.
- **Port Verification**: `lsof -iTCP:4181 -sTCP:LISTEN` returned empty (exit `0` via `|| true`, 0 listeners on port 4181).
- **Temp File Verification**:
  - `ls -la /tmp/op-g5.oprec` -> `No such file or directory`
  - `ls -la /tmp/op-kt-verify.jar` -> `No such file or directory`
