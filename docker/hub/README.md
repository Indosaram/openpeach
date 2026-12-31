# OpenPeach Hub — Self-Hosted Control Plane (Docker)

Deploy a zero-account, vendor-free OpenPeach Hub control plane in seconds. OpenPeach Hub provides:

- **Multi-Sim Zoomable Canvas** (`GET /canvas` + `GET /canvas-app.js`, 100% offline-ready, zero external CDNs)
- **REST API v1** (`/api/v1/previews`, `/api/v1/builds`, `/api/v1/test-runs`, `/api/v1/sims/:id/tokens`, `/api/v1/sims/:id/verify`)
- **HTTP Streamable MCP** (`POST /connect`)
- **Embeddable `<openpeach-simulator>` Web Component** (`GET /embed.js`)
- **Health Check** (`GET /health`)

## Quickstart (Docker Compose)

1. Generate a signing secret for origin-locked HMAC-SHA256 viewer tokens:

```bash
export OPENPEACH_HUB_SECRET="$(openssl rand -hex 32)"
```

2. Start OpenPeach Hub from this directory:

```bash
cd docker/hub
docker compose up -d --build
```

3. Verify the container is healthy and open the live Multi-Sim Canvas:

```bash
curl -s http://127.0.0.1:4400/health
# Open http://127.0.0.1:4400/canvas in your browser
```

State (`hub-state.json`, sandboxed apps, and simulator bridge metadata) is persisted in the named Docker volume `openpeach-hub-data` mounted at `/data`.

## Standalone Docker Build & Run

From the repository root:

```bash
docker build -f docker/hub/Dockerfile -t openpeach/hub:latest .
docker run -d \
  --name openpeach-hub \
  -p 4400:4400 \
  -e OPENPEACH_HUB_SECRET="$(openssl rand -hex 32)" \
  -v openpeach-hub-data:/data \
  --restart unless-stopped \
  openpeach/hub:latest
```

## Security Notes

- The container runs as the non-root `openpeach` user.
- Always set `OPENPEACH_HUB_SECRET` to a strong random value in production so minted viewer tokens remain valid across restarts and cannot be forged.
- Terminate TLS in front of port `4400` (e.g., Caddy, Nginx, or Traefik) when exposing OpenPeach Hub beyond localhost or a private VPN.
