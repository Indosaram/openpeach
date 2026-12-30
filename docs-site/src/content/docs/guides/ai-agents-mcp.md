---
title: AI Agents & MCP
description: Connect Claude Code, Cursor, Codex, or Gemini CLI to OpenPeach over stdio MCP or shell CLI commands.
---

OpenPeach ships a zero-dependency **Model Context Protocol (MCP)** stdio server (`JSON-RPC 2.0`, supporting newline-delimited and `Content-Length` framing) so coding agents can inspect accessibility/layout trees, interact with live UI, and verify screenshots without booting an iOS Simulator or Android Emulator.

## MCP Server Configuration

Add OpenPeach to your MCP client configuration (`mcp.json` or `.mcp.json`):

### Default / Demo Target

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

### Local React Native / Expo Project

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

### Live Studio Auto-Discovery (SwiftUI)

Start `openpeach studio path/to/swiftui-project` and register the MCP server without a target. It automatically discovers the running Studio instance (or pass `--studio <url>`):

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

## Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `openpeach_list_targets` | List simulation targets (`demo`, `rn`, `swift`, `kotlin`) and valid device presets. |
| `openpeach_describe` | Return deterministic accessibility and layout tree (`text` or `json`). |
| `openpeach_do` | Execute `tap`, `type`, or `scroll` by `testID`, visible label, or `"x,y"` coordinates and return an accessibility diff. |
| `openpeach_screenshot` | Render the live frame via Skia/CanvasKit to PNG (inline base64 image + optional `out` path). |
| `openpeach_reset` | Reset the live session to its initial state, or switch `target`, `project`, or `device`. |
| `openpeach_studio_status` | Inspect a running Studio project, files, build state, compiler errors, preview tabs, and recent changes. |
| `openpeach_studio_read` | Read a source file from the Studio project. |
| `openpeach_studio_edit` | Apply edits, rebuild, and reload the running app (reverts automatically if the build fails). |
| `openpeach_studio_screenshot` | Capture the app running in the Studio tab along with visible text. |
| `openpeach_studio_tap` | Tap the running Studio app at normalized `x`, `y` (`0..1`) coordinates. |
| `openpeach_studio_undo` | Revert the latest Studio edit and reload the preview. |

Session state persists across `openpeach_do` calls within a single MCP process.

## Bundled Agent Skill (`SKILL.md`)

Install or inspect the bundled OpenPeach agent skill for Claude Code or Codex:

```bash
bunx @openpeach/cli skill show
bunx @openpeach/cli skill install all
```

## Shell Alternative (`describe` -> `do` -> `screenshot`)

Every agent operation also works directly over the CLI for scripts or non-MCP agents:

```bash
bunx @openpeach/cli describe --target demo --device iphone-17-pro --json
bunx @openpeach/cli do tap btn-inc --target demo --json
bunx @openpeach/cli do type task-input --value "Ship v1" --target demo
bunx @openpeach/cli do scroll task-list --value 240 --target demo
bunx @openpeach/cli screenshot --target demo --out /tmp/screen.png
```

Target a custom React Native/Expo repository by passing `--target rn --project <dir>`.
