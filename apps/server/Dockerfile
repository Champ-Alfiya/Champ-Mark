# syntax=docker/dockerfile:1.7
# AI Model Hub: website + API + MCP connector + benchmark runners, in one container.
#
# Build from the repo root; the website files come in as a second build context:
#   docker build -f apps/server/Dockerfile -t ai-model-hub --build-context hub=../champions-ai-hub .
# Or simply:  docker compose up -d --build
#
# Nothing secret is baked in. Accounts, sessions, keys and results live in volumes (/data/hub, /data/bench);
# OpenRouter keys come from the environment or the bench folder's key files.

# ---- deps: install workspace packages once, cached by the lockfile
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/bench/package.json apps/bench/
COPY packages/shared/package.json packages/shared/
RUN npm ci -w @hub/server -w @hub/bench --no-audit --no-fund && npm cache clean --force

# ---- runtime
FROM node:22-bookworm-slim
# python3: a few results readers still use it; procps: pgrep, to see whether a benchmark is running; tini: clean signals
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 procps tini ca-certificates git \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 hub \
 && mkdir -p /data/hub/data /data/hub/cache /data/bench \
 && chown -R hub:hub /data

WORKDIR /app
COPY --from=deps --chown=hub:hub /app/node_modules ./node_modules
COPY --chown=hub:hub package.json tsconfig.base.json ./
COPY --chown=hub:hub apps/server ./apps/server
COPY --chown=hub:hub apps/bench ./apps/bench
COPY --chown=hub:hub packages/shared ./packages/shared
COPY --from=hub --chown=hub:hub static /app/hub/static

ENV NODE_ENV=production \
    HUB_DIR=/app/hub \
    HUB_STATE_DIR=/data/hub \
    BENCH_DIR=/data/bench \
    PY_URL=http://127.0.0.1:9 \
    PORT=8765

USER hub
EXPOSE 8765
VOLUME ["/data/hub", "/data/bench"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/version').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "exec node_modules/.bin/tsx apps/server/src/main.ts --port \"$PORT\" $HUB_ARGS"]
