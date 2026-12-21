# OpenPeach Platform — Production Deployment Runbook

OpenPeach supports both **Self-Hosted** (single-node, unlimited, MIT-licensed) and **Managed Multi-Tenant SaaS** (Zero-VM PR Preview Hub + metered XenoCI Mac mini M4 real-iPhone/TestFlight builds + Stripe billing + OAuth).

## Plans & Outcome-Based Billing

OpenPeach separates unlimited zero-VM previews (always free to run locally or self-host via `bunx @openpeach/cli`) from outcome-based hosted workflows:

| Plan | Best For | Included Workflows |
| :--- | :--- | :--- |
| **Free / Self-Hosted** | Local dev & OSS repos | Unlimited `bunx @openpeach/cli run` / `build` / `share`, local Mac `worker`, self-hosted PR previews |
| **Pro** | Indie builders & small teams | Hosted **PR Preview Hub** with shareable URLs, persistent build cache, and metered real-iPhone / TestFlight builds (`deviceBuild` + `shipToTestFlight`) |
| **Team** | Product orgs shipping weekly | Shared org **PR Preview Hub**, team RBAC, pooled XenoCI Mac mini M4 build credits, and encrypted per-tenant Apple `.p8` signing for TestFlight |
| **Enterprise** | Regulated / high-volume CI | Dedicated worker pools, custom `PREVIEW_ORIGIN` domain isolation, SLA, and SSO |

## 0. All-Cloudflare Deployment ($0 Free Tier — Recommended)

`@openpeach/platform-cf` runs the entire SaaS stack on **Cloudflare Free Tier** with zero idle VM cost and Korean/global edge delivery:
- **Cloudflare Pages + `_worker.js`** (`https://openpeach.pages.dev`): Landing page (`/`), live WASM playground (`/playground/`), BFF Platform Console (`/console`), Auth/OAuth + Creem.io MoR Billing API (`/api/v1/*`), and CSP-sandboxed Zero-VM Previews (`/p/<id>/*`).
- **Cloudflare D1** (`openpeach-platform-db`, APAC/ICN): Tenants, users, sessions, OAuth states, encrypted Apple `.p8` keys, and idempotent Creem/Stripe billing ledger (`5 GB` free, `5M` reads/day).
- **Cloudflare R2** (`openpeach-previews`): Static preview bundles (`10 GB` free, `$0` egress).

```bash
cd packages/platform-cf

# 1. Apply D1 schema once
bun run db:migrate:remote

# 2. Set encryption master key + Creem.io billing secrets on Pages
openssl rand -hex 32 | wrangler pages secret put OPENPEACH_PLATFORM_MASTER_KEY --project-name openpeach
wrangler pages secret put CREEM_API_KEY --project-name openpeach
wrangler pages secret put CREEM_WEBHOOK_SECRET --project-name openpeach
wrangler pages secret put CREEM_PRODUCT_PACK_30M --project-name openpeach
wrangler pages secret put CREEM_PRODUCT_PRO_1H --project-name openpeach
wrangler pages secret put CREEM_PRODUCT_SCALE_5H --project-name openpeach

# Optional: GitHub / Google OAuth + XenoCI Mac mini M4 native worker
# wrangler pages secret put GITHUB_CLIENT_ID --project-name openpeach
# wrangler pages secret put GITHUB_CLIENT_SECRET --project-name openpeach
# wrangler pages secret put OPENPEACH_WORKER_URL --project-name openpeach
# wrangler pages secret put OPENPEACH_WORKER_TOKEN --project-name openpeach

# 3. Build _worker.js + deploy unified Pages + Worker bundle
bun run deploy:pages
```

Configure your Creem.io webhook endpoint to:
`https://openpeach.pages.dev/api/v1/billing/webhook/creem`
(Subscribe to `checkout.completed`, `subscription.paid`, `subscription.canceled`, `subscription.expired`, `subscription.revoked`).

## 1. Docker Compose + Automatic HTTPS (Caddy)

```bash
cp deploy/.env.production.example deploy/.env.production
# Fill OPENPEACH_PLATFORM_MASTER_KEY, OPENPEACH_WORKER_URL, OPENPEACH_WORKER_TOKEN,
# and optional GITHUB/GOOGLE OAuth + STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET.

docker compose up -d --build
```

Caddy automatically provisions TLS certificates for `PLATFORM_DOMAIN`, sets `Cache-Control: public, max-age=31536000, immutable` on `/_openpeach_shared/*`, and streams unbuffered NDJSON on `/api/v1/native-jobs/*/stream`.

### Preview Origin & Sandbox Isolation

All hosted previews at `/p/<id>/` are isolated by default via:
- `<iframe id="previewFrame" sandbox="allow-scripts allow-forms allow-pointer-lock">` (without `allow-same-origin` or `allow-top-navigation`).
- HTTP `Content-Security-Policy: sandbox allow-scripts allow-forms allow-pointer-lock` on `/p/<id>/` HTML documents (so even opening `/p/<id>/` in a new tab executes in an opaque `null` origin isolated from console `sessionStorage`).
- Optional dedicated origin: set `PREVIEW_ORIGIN=https://preview.example.com` (and uncomment the `{$PREVIEW_DOMAIN}` block in `deploy/Caddyfile`) so previews are served from a completely separate domain.

## 2. Fly.io Deployment

`deploy/fly.toml` and `Dockerfile` run `packages/platform/src/cli.ts` on port `4800` with healthcheck `GET /healthz`, persistent volume `/data` (`OPENPEACH_PLATFORM_DATA_DIR=/data`, `3gb` initial size), and `auto_stop_machines = "stop"` / `min_machines_running = 0` so initial launches stay within Fly.io's Free plan ($5/mo credit, 5GB max volume). Once paid traffic grows, switch to `auto_stop_machines = "off"` and `min_machines_running = 1` (single-node SQLite — do not scale horizontally beyond 1 machine while using local SQLite).

```bash
fly launch --config deploy/fly.toml --no-deploy
fly secrets set \
  OPENPEACH_PLATFORM_MASTER_KEY="$(openssl rand -hex 32)" \
  OPENPEACH_WORKER_URL="https://worker.internal" \
  OPENPEACH_WORKER_TOKEN="..." \
  CREEM_API_KEY="creem_..." \
  CREEM_WEBHOOK_SECRET="whsec_..." \
  CREEM_PRODUCT_PACK_30M="prod_..." \
  CREEM_PRODUCT_PRO_1H="prod_..." \
  CREEM_PRODUCT_SCALE_5H="prod_..." \
  LITESTREAM_REPLICA_URL="s3://your-bucket.<account-id>.r2.cloudflarestorage.com/openpeach-platform" \
  LITESTREAM_ACCESS_KEY_ID="..." \
  LITESTREAM_SECRET_ACCESS_KEY="..."
fly deploy --config deploy/fly.toml
```

### Continuous SQLite Backup & Restore (Litestream)

`PlatformStore` persists state in `/data/platform.sqlite` using `PRAGMA journal_mode = WAL`. `deploy/litestream.yml` continuously replicates `/data/platform.sqlite` to AWS S3 or Cloudflare R2 (1s WAL sync, 24h snapshots, 7-day retention).

Run the replicator alongside the platform process (or in a sidecar/entrypoint wrapper with `litestream` installed):

```bash
litestream replicate -config deploy/litestream.yml
```

To restore `/data/platform.sqlite` onto a fresh `/data` volume after volume loss (stop the platform server first):

```bash
litestream restore -config deploy/litestream.yml -if-db-not-exists /data/platform.sqlite
```

For point-in-time recovery, pass `-timestamp <RFC3339>` to `litestream restore`. Always keep `OPENPEACH_PLATFORM_MASTER_KEY` backed up separately — encrypted tenant Apple `.p8` keys inside `platform.sqlite` cannot be decrypted without it.

## 3. OAuth & Billing Webhook Endpoints

- **GitHub OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/github/callback`
- **Google OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/google/callback`
- **Creem Webhook Endpoint (Recommended MoR)**: `https://<PLATFORM_DOMAIN>/api/v1/webhooks/creem` (subscribe to `checkout.completed` and `subscription.paid`)
- **Stripe Webhook Endpoint (Optional Fallback)**: `https://<PLATFORM_DOMAIN>/api/v1/webhooks/stripe` (subscribe to `checkout.session.completed` and `invoice.paid`)

## 4. CLI Quick Reference & Live XenoCI Real-Device Smoke Verification

Generate a 2-tier GitHub Actions workflow that publishes Zero-VM PR previews and routes native iOS builds to your worker:

```bash
bunx @openpeach/cli init-ci --provider xenoci --publish-preview --release-ipa
```

Start a BYO Mac or XenoCI worker pointing at your platform:

```bash
bunx @openpeach/cli worker --backend xenoci --token "$OPENPEACH_WORKER_TOKEN" --host 0.0.0.0 --port 4789
```

Run against real XenoCI Mac mini M4 infrastructure before launch:

```bash
BOX_API_KEY="box_live_..." bun run smoke:xenoci --mode device-build
```

For TestFlight signed upload (`box ship`) verification:

```bash
BOX_API_KEY="box_live_..." \
ASC_ISSUER_ID="..." \
ASC_KEY_ID="..." \
ASC_PRIVATE_KEY_PATH="/path/to/AuthKey.p8" \
bun run smoke:xenoci --mode testflight
```
