---
title: CLI Commands
description: Complete command reference for @openpeach/cli.
---

Run commands via `bunx @openpeach/cli <command>` or `openpeach <command>` if installed globally.

## Running & Previewing Apps

| Command | Description |
| --- | --- |
| `openpeach run <dir\|file.ipa>` | Auto-detect React Native/Expo, SwiftUI, Capacitor, Flutter, Android/Compose, Tauri, or `.ipa` and start the live browser simulator. Flags: `--port 4173`, `--host 127.0.0.1`, `--no-hmr`, `--device <preset>`, `--embedded off\|auto\|force`. |
| `openpeach open <port\|url\|bundle\|file.ipa\|dir>` | Open a Metro/Expo/One dev server, `.jsbundle`, `.ipa`/`.app`, or project directory. Flags: `--device <preset>`, `--profile <name>`, `--json`. |
| `openpeach ios [target]` | Start or open an iOS simulator target (`--device <preset>`, `--stream`). |
| `openpeach android [target]` | Start or open an Android simulator target (`--device <preset>`, `--stream`). |
| `openpeach serve` | Serve built-in simulator targets (`demo`, `rn`, `swift`, `kotlin`, `landmarks`, `rn-external`). Flags: `--port 4173`, `--bridge`, `--host 127.0.0.1`, `--target <name>`, `--device <preset>`. |
| `openpeach stream <start\|list\|stop>` | Stream a booted Xcode iOS Simulator or Android Emulator locally (`ios`, `android`, `--all`, `--fps <n>`, `--record <out.mp4>`, `--no-input`). |

## Studio (Live SwiftUI Workbench)

| Command | Description |
| --- | --- |
| `openpeach studio [dir]` | Launch Studio for a SwiftUI project with live rebuilds, Undo, and QR/PWA phone sharing (`--port 4173`, `--host 127.0.0.1`, `--device iphone-17-pro`, `--embedded off\|auto\|force`). |
| `openpeach studio status\|read\|edit\|screenshot\|tap\|undo` | Read and modify a running Studio session from the terminal (`--studio <url>`, `--json`). |

## Static Build, Share & SwiftWasm

| Command | Description |
| --- | --- |
| `openpeach build <dir>` | Export a self-contained static HTML/JS/Wasm preview (`--out <dir>`, `--base-url <path>`, `--preview-id <id>`, `--device <preset>`, `--embedded off\|auto\|force`, `--shared-assets-dir`, `--shared-assets-url`, `--prune-shared-root`). |
| `openpeach share <dir> --serve` | Serve a static preview locally (`--port 4173`, `--host 127.0.0.1`, `--base-url <path>`, `--coop-coep`, `--update-manifest`). |
| `openpeach share <dir> --upload s3\|r2` | Upload a static preview via pure-Bun AWS SigV4 (`--bucket <name>`, `--endpoint <url>`, `--prefix <path>`, `--update-manifest`, `--dry-run`). |
| `openpeach build-swiftwasm` | Compile a SwiftUI project directly into a stripped browser-ready `.wasm` binary (`--project <dir>`, `--out <file.wasm>`, `--force`, `--embedded off\|auto\|force`). |

## Inspection, Interaction & AI Agents

| Command | Description |
| --- | --- |
| `openpeach describe [filter]` | Print deterministic accessibility and layout tree (`--subtree <id>`, `--only <glob>`, `--compact`, `--no-xy`, `--ipa <file>`, `--target`, `--project <dir>`, `--device <preset>`, `--json`). |
| `openpeach find [<text>]` | Locate UI elements and tap targets (`--testid <id>`, `--role <role>`, `--type <type>`, `--pressable`, `--visible`, `--interactive-targets`, `--json`). |
| `openpeach do <action> <target>` | Drive live UI (`tap`, `tap-text`, `type`, `swipe`, `drag`, `pinch`, `scan`, `--then`, `--value <text>`, `--ipa <file>`, `--json`). |
| `openpeach assert <verb> <args...>` | Assert read output with bisect-friendly exit codes (`--count <n>`, `--exists`, `--contains <str>`, `--within <ms>`, `--negate`). |
| `openpeach wait <ready\|idle\|selector\|event> [target]` | Wait deterministically for runtime state (`--max-ms <ms>`, `--gone`). |
| `openpeach get <topic>` | Query `tree`, `a11y`, `layout`, `node`, `count`, `diagnosis`, `errors`, `warnings`, `requests`, `state`, `animations`, `globals`, `keyboard`, `screens`, or `url` (`--redact`, `--json`). |
| `openpeach screenshot` | Capture deterministic PNG screenshots, isolated layers, or App Store canvases (`--out <file.png>`, `--base64`, `--area <x,y,w,h>`, `--id <id>`, `--no-shell`). |
| `openpeach inspect [<file.ipa>]` | Inspect a target or `.ipa` archive (`--target`, `--device`, `--json`). |
| `openpeach mcp` | Start the MCP JSON-RPC 2.0 stdio server (`--studio <url>`, `--target`, `--project <dir>`, `--device <preset>`). |
| `openpeach skill <install\|show>` | Install or inspect bundled agent skills (`claude`, `codex`, `all`, `--target <dir>`). |

## Testing, Recording & CI

| Command | Description |
| --- | --- |
| `openpeach test [<target>]` | Run Maestro YAML, Detox Jest (`--detox`), Report Card (`--report-card`), headless QA, or `.ipa` tests (`--format junit`, `--ios-results <dir>`, `--list-compat`). |
| `openpeach record [render <file.oprec>]` | Record zero-pixel `.oprec` JSONL sessions or render MP4/WebM/GIF/PNG frames (`--out <path>`, `--format`, `--frames <n>`, `--device <preset>`). |
| `openpeach replay <file.oprec>` | Replay an `.oprec` session and verify Go-Live Resume. |
| `openpeach init-ci` | Generate a 2-tier GitHub Actions workflow (`--provider xenoci\|byo\|github-macos`, `--out <path>`, `--publish-preview`, `--release-ipa`). |
| `openpeach verify [dir] --native` | Run on-demand native simulator verification (`--backend auto\|local\|remote\|xenoci`, `--remote <url>`). |
| `openpeach worker --token <secret>` | Start a self-hosted native verification worker daemon (`--port 4789`, `--host 127.0.0.1`, `--allow-origin <origin>`). |
| `openpeach daemon <start\|stop\|status\|install\|uninstall>` | Manage the localhost Browser Studio multi-project bridge daemon (`--port 4791`, `--foreground`). |

## Sessions, Device State & Diagnostics

| Command | Description |
| --- | --- |
| `openpeach list \| use <id> \| claim <id> \| close` | Manage persistent multi-simulator sessions and exclusive leases (`--force`, `--all`, `--others`). |
| `openpeach what-happened \| timeline \| logs \| network \| perf \| debug \| state \| reset` | Inspect semantic events, logs, requests, FPS/hitches, snapshots, and runtime state. |
| `openpeach permissions \| location \| push \| defaults \| camera \| storage \| device \| settings \| shell \| mode \| agent` | Control simulated hardware/device state and the agent inbox. |
| `openpeach setup` | Guided 2-stage project setup and readiness check (`--app <dir>`, `--yes`, `--dry-run`, `--json`). |
| `openpeach doctor` | Check local environment readiness (`--json`). |
| `openpeach compat [package\|<project-dir>]` | Native API compatibility scan and `openpeach.config.ts` stub generator (`--app <dir>`, `--verbose`, `--json`). |
| `openpeach project-report` | Read-only workspace dependency and toolchain metadata report (`--app <dir>`, `--json`). |
| `openpeach cleanup` | Inspect and reclaim local OpenPeach cache disk usage (`--apply`, `--aggressive`, `--json`). |
| `openpeach runtime \| compiler \| sdk \| upgrade \| version` | Manage local runtimes, compilers, SDKs, and inspect detailed version metadata. |
