---
title: Hosting & Self-Hosted Workers
description: Multi-preview shared asset caching, HTTP Cache-Control headers, SwiftWasm SDK pre-warming, and BYO native iOS build workers.
---

OpenPeach static previews work out of the box as self-contained directories, and also support **shared immutable runtime assets**, **pre-warmed SwiftWasm SDK caches**, and **self-hosted native iOS build workers**.

## 1. Multi-Preview Hosting with Shared Immutable Assets

When hosting multiple app previews on the same origin or CDN, pass `--shared-assets-dir` and `--shared-assets-url` so heavy runtime binaries (`canvaskit.wasm`, `openpeach_engine.wasm`, `browser-runtime.*.js`, `compositor-worker.*.js`, bundled fonts, and content-hashed `flutter-canvaskit/<sha256-8>/`) are stored and cached once instead of duplicated per app:

```bash
bunx @openpeach/cli build ./apps/my-rn-app \
  --out ./site/previews/my-rn-app \
  --base-url /previews/my-rn-app/ \
  --shared-assets-dir ./site/_openpeach_shared \
  --shared-assets-url /_openpeach_shared/ \
  --prune-shared-root ./site/previews
```

Typical per-app gzipped payload with shared assets enabled:

| Framework | With Shared Assets | Standalone |
| --- | --- | --- |
| **React Native / Expo** | ~100–230 KB | ~4.5 MB |
| **Flutter (JS target)** | ~2.4 MB | ~7.6 MB pruned (~20 MB unpruned) |
| **SwiftUI (SwiftWasm)** | ~5.3 MB | ~9.4 MB |

Passing `--prune-shared-root <previews-dir>` scans active preview `manifest.json` and `app/flutter_bootstrap.js` files and removes unreferenced shared runtime binaries after older PR previews expire.

## 2. Recommended HTTP Cache Headers

Files under `/_openpeach_shared/` and per-app `/assets/` are content-hashed and can be cached immutably while `index.html` and `manifest.json` remain revalidated.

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

## 3. Pre-Warming the SwiftWasm SDK Cache

SwiftUI cold builds compile `OpenPeachSDK` once per SDK content hash and cache the prebuilt archive under `.openpeach-cache/swiftwasm/sdk-<hash>/` (configurable via `OPENPEACH_SWIFTWASM_CACHE_DIR`).

Mount a persistent cache volume on build runners and pre-warm it during image build or CI setup:

```bash
export OPENPEACH_SWIFTWASM_CACHE_DIR=/var/cache/openpeach/swiftwasm
bun run prewarm:swift
```

With a warm cache volume:

- Subsequent unchanged app builds hit the content-hashed `.wasm` cache in **~100–220 ms**.
- New SwiftUI apps skip SDK recompilation and link directly against the prebuilt SDK archive.

## 4. Self-Hosted Real-iPhone Build Worker

OpenPeach separates instant Zero-VM browser previews from on-demand real-iPhone or native iOS builds using the open-source HTTP + NDJSON worker protocol (`bunx @openpeach/cli worker`).

### Run on Your Own Mac (Local Xcode / `simctl`)

```bash
bunx @openpeach/cli worker \
  --backend local \
  --token "$OPENPEACH_WORKER_TOKEN" \
  --host 0.0.0.0 \
  --port 4789
```

### Run on Linux with a Remote Mac Runner (`--backend xenoci`)

```bash
export BOX_API_KEY="box_..."
bunx @openpeach/cli worker \
  --backend xenoci \
  --token "$OPENPEACH_WORKER_TOKEN" \
  --host 0.0.0.0 \
  --port 4789
```

(`--backend auto` selects `local` on macOS with Xcode and `xenoci` on Linux/cloud hosts.)

Trigger on-demand native verification from CI or local machines:

```bash
bunx @openpeach/cli verify . --native --backend remote --remote http://<worker-host>:4789
```
