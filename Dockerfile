# OpenPeach Platform Control Plane — Production Multi-Stage Image
FROM oven/bun:1.4-alpine AS base
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/cli/package.json packages/cli/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/qa/package.json packages/qa/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/platform/package.json packages/platform/package.json

RUN bun install --frozen-lockfile --ignore-scripts

COPY . .
RUN bun run build:cli && mkdir -p /data && chown -R bun:bun /data /app

USER bun
ENV NODE_ENV=production \
    OPENPEACH_PLATFORM_MODE=managed \
    OPENPEACH_PLATFORM_DATA_DIR=/data

EXPOSE 4800
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:4800/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "packages/platform/src/cli.ts", "--host", "0.0.0.0", "--port", "4800"]
