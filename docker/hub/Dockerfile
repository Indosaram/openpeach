# Official Self-Hosted OpenPeach Hub Control Plane
# Multi-stage build using oven/bun:1-slim, non-root runtime user, persistent /data volume.

FROM oven/bun:1-slim AS builder

WORKDIR /build

COPY package.json bun.lock tsconfig.json ./
COPY packages ./packages
COPY scripts ./scripts
COPY docs ./docs
COPY swift ./swift
COPY kotlin ./kotlin
COPY examples ./examples

RUN bun install --frozen-lockfile
RUN OPENPEACH_SOURCEMAP=0 bun run build:cli

FROM oven/bun:1-slim AS runtime

RUN groupadd -r openpeach \
    && useradd -r -g openpeach -m -d /home/openpeach openpeach \
    && mkdir -p /app /data \
    && chown -R openpeach:openpeach /app /data

WORKDIR /app

COPY --from=builder --chown=openpeach:openpeach /build/package.json ./package.json
COPY --from=builder --chown=openpeach:openpeach /build/dist/cli.js ./dist/cli.js
COPY --from=builder --chown=openpeach:openpeach /build/node_modules ./node_modules
COPY --from=builder --chown=openpeach:openpeach /build/packages/web/public ./packages/web/public
COPY --from=builder --chown=openpeach:openpeach /build/packages/core/assets/fonts ./packages/core/assets/fonts
COPY --from=builder --chown=openpeach:openpeach /build/docs ./docs

USER openpeach

ENV NODE_ENV=production \
    OPENPEACH_HUB_HOST=0.0.0.0 \
    OPENPEACH_HUB_PORT=4400

VOLUME ["/data"]
EXPOSE 4400

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:4400/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]

CMD ["bun", "dist/cli.js", "hub", "--host", "0.0.0.0", "--port", "4400", "--data-dir", "/data"]
