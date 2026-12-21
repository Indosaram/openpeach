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

### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `openpeach_list_targets` | List available simulation targets (`demo`, `rn`, `swift`, `kotlin`) and valid device presets. |
| `openpeach_describe` | Return deterministic accessibility + layout tree (`text` or `json` format). |
| `openpeach_do` | Execute `tap`, `type`, or `scroll` by `testID`, visible label, or `"x,y"` coordinates. Mutates live session state and returns an accessibility diff. |
| `openpeach_screenshot` | Render the live frame via Skia/CanvasKit to PNG (returns inline base64 image + optional file path via `out`). |
| `openpeach_reset` | Reset the live session to its initial state, or switch `target`, `project`, or `device`. |

Session state persists across `openpeach_do` calls inside a single MCP process, so agents can tap a button, verify the updated accessibility tree with `openpeach_describe`, and capture the resulting frame with `openpeach_screenshot`.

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

# Generate a 2-tier GitHub Actions CI workflow (Zero-VM Tier 1 + Native iOS Tier 2)
bunx @openpeach/cli init-ci --provider xenoci --publish-preview
```

For full headless QA replay and `.oprec` recordings:

```bash
bunx @openpeach/cli test --device iphone-17-pro
bunx @openpeach/cli record --out /tmp/session.oprec
bunx @openpeach/cli replay /tmp/session.oprec
```
