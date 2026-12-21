# OpenPeach Production Hosting & CI Caching Guide

OpenPeach static previews (`bunx @openpeach/cli build`) work out of the box as 100% self-contained directories, and also support **shared immutable runtime assets** plus **pre-warmed SwiftWasm SDK caches** for multi-preview hosting and fast CI builds.

## 1. Multi-Preview Hosting with Shared Immutable Assets

When hosting multiple app previews on the same origin or CDN, pass `--shared-assets-dir` and `--shared-assets-url` so heavy runtime binaries (`canvaskit.wasm`, `openpeach_engine.wasm`, `browser-runtime.*.js`, `compositor-worker.*.js`, bundled fonts, and content-hashed `flutter-canvaskit/<sha256-8>/`) are stored and cached **once** instead of duplicated per app:

```bash
bunx @openpeach/cli build ./apps/my-rn-app \
  --out ./site/previews/my-rn-app \
  --base-url /previews/my-rn-app/ \
  --shared-assets-dir ./site/_openpeach_shared \
  --shared-assets-url /_openpeach_shared/ \
  --prune-shared-root ./site/previews
```

Typical per-app gzipped payload with shared assets enabled:
- **React Native / Expo**: ~100–230 KB (down from ~4.5 MB standalone)
- **Flutter (JS target)**: ~2.4 MB (down from ~7.6 MB pruned standalone / ~20 MB unpruned)
- **SwiftUI (SwiftWasm)**: ~5.3 MB (down from ~9.4 MB standalone)

Omitting `--shared-assets-dir` / `--shared-assets-url` produces a completely self-contained static directory. Passing `--prune-shared-root <previews-dir>` (or calling `pruneUnusedSharedAssets()` programmatically) scans all active preview `manifest.json` / `app/flutter_bootstrap.js` files under `<previews-dir>` and removes any unreferenced `flutter-canvaskit/<sha256-8>/` directories or stale content-hashed shared runtime binaries after older PR previews expire or Flutter versions bump.

## 2. Recommended HTTP Cache Headers

All files under `/_openpeach_shared/` (including `flutter-canvaskit/<sha256-8>/`) and per-app `/assets/` are content-hashed. Serve them with long-lived immutable caching while keeping `index.html` and `manifest.json` revalidated.

### Cloudflare Pages / Netlify (`_headers`)

```text
/_openpeach_shared/*
  Cache-Control: public, max-age=31536000, immutable

/previews/*/assets/*
  Cache-Control: public, max-age=31536000, immutable

/previews/*/index.html
  Cache-Control: public, max-age=0, must-revalidate

/previews/*/manifest.json
  Cache-Control: public, max-age=0, must-revalidate
```

### Vercel (`vercel.json`)

```json
{
  "headers": [
    {
      "source": "/_openpeach_shared/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }
      ]
    },
    {
      "source": "/previews/:app/assets/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }
      ]
    },
    {
      "source": "/previews/:app/(index.html|manifest.json)",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=0, must-revalidate" }
      ]
    }
  ]
}
```

### Nginx

```nginx
location ^~ /_openpeach_shared/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
}

location ~* ^/previews/[^/]+/assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
}

location ~* ^/previews/[^/]+/(index\.html|manifest\.json)$ {
    add_header Cache-Control "public, max-age=0, must-revalidate";
    try_files $uri =404;
}
```

## 3. Pre-Warming the SwiftWasm SDK Cache (CI & Build Servers)

SwiftUI cold builds compile `OpenPeachSDK` once per SDK content hash and store the prebuilt archive under `.openpeach-cache/swiftwasm/sdk-<hash>/` (configurable via `OPENPEACH_SWIFTWASM_CACHE_DIR`).

Mount a persistent cache volume on your build runners and pre-warm it during image build or CI setup:

```bash
export OPENPEACH_SWIFTWASM_CACHE_DIR=/var/cache/openpeach/swiftwasm
bun run prewarm:swift
```

With a warm cache volume:
- Subsequent unchanged app builds hit the content-hashed `.wasm` cache in **~100–220 ms**.
- New SwiftUI apps skip SDK recompilation and link directly against the prebuilt SDK archive.

## 4. Self-Hosted & Managed Real-iPhone Build Worker (`bunx @openpeach/cli worker`)

OpenPeach separates **instant Zero-VM browser previews** from **on-demand real-iPhone / native iOS builds** using the same HTTP + NDJSON worker protocol (`bunx @openpeach/cli worker`), so the browser UI behaves identically whether a build runs locally or on a managed cloud host:

### Option A — Self-Hosted (Your Own Mac or Your Own XenoCI Key)

Run on your own Mac (uses local Xcode/simctl):

```bash
bunx @openpeach/cli worker --backend local --token "$OPENPEACH_WORKER_TOKEN" --host 0.0.0.0 --port 4789
```

Or run on any Linux server backed by your XenoCI account:

```bash
export BOX_API_KEY="box_..."
bunx @openpeach/cli worker --backend xenoci --token "$OPENPEACH_WORKER_TOKEN" --host 0.0.0.0 --port 4789
```

(`--backend auto` automatically selects `local` on macOS with Xcode and `xenoci` on Linux/cloud hosts.)

### Option B — Managed Platform Service (Pro / Team Outcome-Based Plans)

For teams that prefer a zero-ops **Hosted PR Preview Hub** and on-demand **real-iPhone / TestFlight builds** without managing Mac hardware or XenoCI credentials (see [PRODUCTION.md](PRODUCTION.md) for plan details):

1. Host the static browser preview via `bunx @openpeach/cli build` (Zero-VM, instant load) or push automatically with `bunx @openpeach/cli init-ci --publish-preview`.
2. Run `bunx @openpeach/cli worker --backend xenoci` inside your private platform network with the platform's `BOX_API_KEY` (never exposed to browsers; redacted from all logs, NDJSON streams, and reports).
3. When a user clicks **"Test on Real iPhone"** in the browser, your platform API forwards the job to `/v1/jobs` with:
   - `{ deviceBuild: true }` -> XenoCI builds a real-device Release archive and the worker serves `/v1/jobs/:id/artifacts/device-build.zip`.
   - `{ shipToTestFlight: true }` -> XenoCI runs `box ship` to archive, sign, and upload to TestFlight for direct iPhone installation.
   - Default (`deviceBuild: false`) -> XenoCI simulator build + `screenshot.png` streamed live over `/v1/jobs/:id/stream`.

