---
title: Static Previews & CI
description: Export self-contained HTML/Wasm previews, share via S3/R2, and scaffold 2-tier GitHub Actions PR preview workflows.
---

OpenPeach builds **100% static browser bundles** that run with zero backend WebSocket servers. You can host them on GitHub Pages, Cloudflare Pages, S3, or Cloudflare R2 and attach preview links directly to pull requests.

## 1. Build a Static Preview

```bash
bunx @openpeach/cli build ./your-mobile-app \
  --out ./dist-preview \
  --base-url /previews/demo/ \
  --device iphone-17-pro
```

Framework-split runtime packaging trims unused framework runtimes automatically (`-66.3%` for SwiftUI static runtimes, `-11.5%` for React Native/Expo).

For SwiftUI apps that qualify for `OpenPeachEmbeddedSDK` (Phase B), pass `--embedded auto`:

```bash
bunx @openpeach/cli build ./your-swiftui-app \
  --out ./dist-preview \
  --embedded auto
```

## 2. Serve Locally or Publish to S3 / Cloudflare R2

### Local Static Server

```bash
bunx @openpeach/cli share ./dist-preview \
  --serve \
  --port 4173 \
  --coop-coep \
  --update-manifest
```

### Direct S3 / R2 Upload (Pure-Bun AWS SigV4)

```bash
bunx @openpeach/cli share ./dist-preview \
  --upload r2 \
  --bucket my-previews \
  --prefix pr-42/ \
  --update-manifest
```

Add `--dry-run` to inspect planned object keys before uploading.

## 3. One-Command 2-Tier GitHub Actions CI (`init-ci`)

Generate a GitHub Actions workflow that posts Zero-VM PR previews on every pull request and escalates to real-iPhone / TestFlight builds only when requested:

```bash
# Zero-VM PR preview publishing
bunx @openpeach/cli init-ci --publish-preview

# Optional: add native iOS / TestFlight release lane via XenoCI or BYO Mac
bunx @openpeach/cli init-ci \
  --provider xenoci \
  --publish-preview \
  --release-ipa
```

Supported `--provider` values: `xenoci`, `byo`, and `github-macos`.

## 4. Headless QA & `.oprec` Session Recording

Run deterministic Maestro YAML, Detox Jest, or built-in headless QA replays in CI:

```bash
# Run headless QA suite
bunx @openpeach/cli test --device iphone-17-pro

# Record a zero-pixel .oprec session and verify Go-Live Resume
bunx @openpeach/cli record --out /tmp/session.oprec
bunx @openpeach/cli replay /tmp/session.oprec

# Render recorded .oprec sessions to video or image frames
bunx @openpeach/cli record render /tmp/session.oprec --out /tmp/demo.mp4 --format mp4
```
