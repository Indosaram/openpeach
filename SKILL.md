---
name: openpeach
description: Run, inspect, interact with, screenshot, build, share, and CI-verify mobile apps (React Native / Expo, SwiftUI, Kotlin Compose) headlessly using OpenPeach CLI and MCP server.
---

# OpenPeach Agent Skill

OpenPeach is a deterministic, Bun-native mobile simulator built for AI agents. Inspect accessibility and layout trees, tap/type/scroll elements semantically, capture real Skia PNG screenshots, export self-contained static PR previews, and wire 2-tier CI — with zero macOS VM required for Tier-1 checks.

## 1. MCP Server Setup (Claude Code, Cursor, Codex, Gemini)

Register OpenPeach's zero-dependency stdio MCP server (`JSON-RPC 2.0`, supports newline-delimited and `Content-Length` framing):

### Claude Code / Codex / Gemini CLI (`mcp.json` or `.mcp.json`)

```json
{
  "mcpServers": {
    "openpeach": {
      "command": "bunx",
      "args": ["@openpeach/cli", "mcp", "--target", "demo", "--device", "iphone-17-pro"]
    }
  }
}
```

For a local React Native / Expo project:

```json
{
  "mcpServers": {
    "openpeach": {
      "command": "bunx",
      "args": ["@openpeach/cli", "mcp", "--target", "rn", "--project", ".", "--device", "iphone-17-pro"]
    }
  }
}
```

To change a SwiftUI app live, start Studio and register the server without a target; it finds the running Studio by itself (or name one with `--studio <url>`):

```json
{
  "mcpServers": {
    "openpeach": {
      "command": "bunx",
      "args": ["@openpeach/cli", "mcp"]
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `openpeach_list_targets` | List available simulation targets (`demo`, `rn`, `swift`, `kotlin`) and valid device presets. |
| `openpeach_describe` | Return deterministic accessibility + layout tree (`text` or `json` format). |
| `openpeach_do` | Execute `tap`, `type`, or `scroll` by `testID`, visible label, or `"x,y"` coordinates. Mutates live session state and returns an accessibility diff. |
| `openpeach_screenshot` | Render the live frame via Skia/CanvasKit to PNG (returns inline base64 image + optional file path via `out`). |
| `openpeach_reset` | Reset the live session to its initial state, or switch `target`, `project`, or `device`. |
| `openpeach_studio_status` | Running Studio: project, files, build state with compiler errors, preview tabs, recent changes. |
| `openpeach_studio_read` | Read a source file of the Studio project. |
| `openpeach_studio_edit` | Apply one or more edits together, build, and reload the running app. Edits that do not build are taken back. |
| `openpeach_studio_screenshot` | Picture of the app running in the Studio tab, with the texts it shows. |
| `openpeach_studio_tap` | Tap the running app at `x`, `y` (fractions of the screen, 0 to 1) and return what it shows. |
| `openpeach_studio_undo` | Take back the latest change and reload the app. |
| `openpeach_sim_command` | Run any persistent multi-sim bridge verb (`list`, `use`, `claim`, `close`, `find`, `assert`, `wait`, `get`, `do --then`, `what-happened`, `timeline`, `logs`, `network`, `permissions`, `location`, `push`, `defaults`, `camera`, `storage`, `device`, `settings`, `shell`, `mode`, `perf`, `debug`, `agent`). |
| `openpeach_test_maestro` | Execute a Maestro YAML flow or `.maestro/` workspace against the active session and return per-step results. |
| `openpeach_compat` | Deep native API compatibility scan & `openpeach.config.ts` stub snippet generator. |

Session state persists across `openpeach_do` calls inside a single MCP process, so agents can tap a button, verify the updated accessibility tree with `openpeach_describe`, and capture the resulting frame with `openpeach_screenshot`.

### Changing a SwiftUI App Live in Studio

Studio serves a SwiftUI project with a live preview. It has no model of its own: you are the one who edits the app, and the person watches it change.

```bash
bunx @openpeach/cli studio path/to/swiftui-project    # http://127.0.0.1:4173
```

1. `openpeach_studio_status` lists the files and shows whether a preview tab is open. Screenshots and taps need one: ask the person to open the Studio URL.
2. `openpeach_studio_read` the file, then `openpeach_studio_edit` with `oldText` / `newText`. `oldText` must occur exactly once. Put edits that belong together in one call, and give it a short `label`.
3. If the build fails, the source is put back, the app keeps running, and you get the compiler errors with file and line. Correct the edit and send it again.
4. `openpeach_studio_screenshot` to check the result, `openpeach_studio_tap` to try it, `openpeach_studio_undo` to take a change back.

A build that takes longer than 45 seconds answers "Still building" with an activity id; `openpeach_studio_status` shows how it ended. The same commands exist in the shell, each with `--json` and `--studio <url>`:

```bash
openpeach studio status
openpeach studio read Tricks.swift
openpeach studio edit Tricks.swift --old "backflipPoints: Int = 500" --new "backflipPoints: Int = 900" --label "Bigger backflips"
openpeach studio edit NewView.swift --content-file /tmp/NewView.swift
openpeach studio screenshot --out /tmp/studio.png
openpeach studio tap 0.5 0.8
openpeach studio undo
```

Files saved in an editor are picked up and built as well. `--host 0.0.0.0` opens Studio to other devices; the printed link holds a key that allows changes, and without it others can only play.

## 2. CLI Workflow (`describe` -> `do` -> `screenshot`)

When running via shell instead of MCP:

```bash
# 1. Inspect the deterministic accessibility + layout tree
bunx @openpeach/cli describe --target demo --device iphone-17-pro
bunx @openpeach/cli describe --target demo --json

# 2. Execute a semantic action by testID, label, or coordinates
bunx @openpeach/cli do tap btn-inc --target demo
bunx @openpeach/cli do type task-input --value "Ship v1" --target demo
bunx @openpeach/cli do scroll task-list --value 240 --target demo
bunx @openpeach/cli do tap 196,420 --target demo --json

# 3. Capture a real Skia/CanvasKit PNG screenshot
bunx @openpeach/cli screenshot --target demo --out /tmp/screen.png
bunx @openpeach/cli screenshot --target demo --base64
```

Target a custom React Native / Expo app by adding `--target rn --project <dir>`.

## 3. Static PR Previews & CI Commands

```bash
# Build a self-contained static browser export (zero WebSocket backend)
bunx @openpeach/cli build . --out ./dist-preview --device iphone-17-pro

# Serve a static preview locally (optional COOP/COEP + manifest update)
bunx @openpeach/cli share ./dist-preview --serve --port 4173 --coop-coep --update-manifest

# Upload a static preview to S3 or Cloudflare R2 (pure-Bun AWS SigV4)
bunx @openpeach/cli share ./dist-preview --upload r2 --bucket my-previews --update-manifest

# Generate a 2-tier GitHub Actions CI workflow (Zero-VM PR previews + optional native iOS lane)
bunx @openpeach/cli init-ci --publish-preview
```

For full headless QA replay and `.oprec` recordings:

```bash
bunx @openpeach/cli test --device iphone-17-pro
bunx @openpeach/cli record --out /tmp/session.oprec
bunx @openpeach/cli replay /tmp/session.oprec
```
