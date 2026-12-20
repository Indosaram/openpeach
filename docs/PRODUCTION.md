# OpenPeach Platform — Production Deployment Runbook

OpenPeach supports both **Self-Hosted** (single-node, unlimited) and **Managed Multi-Tenant SaaS** (Zero-VM previews + metered XenoCI Mac mini M4 builds + Stripe billing + OAuth).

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

```bash
fly launch --config deploy/fly.toml --no-deploy
fly secrets set \
  OPENPEACH_PLATFORM_MASTER_KEY="$(openssl rand -hex 32)" \
  OPENPEACH_WORKER_URL="https://worker.internal" \
  OPENPEACH_WORKER_TOKEN="..." \
  STRIPE_SECRET_KEY="sk_live_..." \
  STRIPE_WEBHOOK_SECRET="whsec_..."
fly deploy --config deploy/fly.toml
```

## 3. OAuth & Stripe Webhook Endpoints

- **GitHub OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/github/callback`
- **Google OAuth Callback**: `https://<PLATFORM_DOMAIN>/api/v1/auth/oauth/google/callback`
- **Stripe Webhook Endpoint**: `https://<PLATFORM_DOMAIN>/api/v1/webhooks/stripe` (subscribe to `checkout.session.completed` and `invoice.paid`)

## 4. Live XenoCI Real-Device Smoke Verification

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
