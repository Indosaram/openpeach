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

`deploy/fly.toml` and `Dockerfile` run `packages/platform/src/cli.ts` on port `4800` with healthcheck `GET /healthz`, persistent volume `/data` (`OPENPEACH_PLATFORM_DATA_DIR=/data`), and `min_machines_running = 1` (single-node SQLite — do not scale horizontally beyond 1 machine while using local SQLite).

```bash
fly launch --config deploy/fly.toml --no-deploy
fly secrets set \
  OPENPEACH_PLATFORM_MASTER_KEY="$(openssl rand -hex 32)" \
  OPENPEACH_WORKER_URL="https://worker.internal" \
  OPENPEACH_WORKER_TOKEN="..." \
  STRIPE_SECRET_KEY="sk_live_..." \
  STRIPE_WEBHOOK_SECRET="whsec_..." \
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

## 3. OAuth & Stripe Webhook Endpoints

- **GitHub OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/github/callback`
- **Google OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/google/callback`
- **Stripe Webhook Endpoint**: `https://<PLATFORM_DOMAIN>/api/v1/webhooks/stripe` (subscribe to `checkout.session.completed` and `invoice.paid`)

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
