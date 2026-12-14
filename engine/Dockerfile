# syntax=docker/dockerfile:1.7
# AI Model Hub engine: computes rankings, savings and verdicts and publishes them to the edge app.
#
# Build (the hub's Python code comes in as a second build context):
#   docker build -t ai-hub-engine --build-context hub=../../champions-ai-hub engine
# Run (data folders are volumes; secrets are environment variables, never baked into the image):
#   docker run --rm -e INGEST_TOKEN=... -e EDGE_URL=http://host.docker.internal:8788 \
#     -v ~/champions-ai-hub/data:/data/hub/data -v ~/champions-ai-hub/cache:/data/hub/cache \
#     -v ~/llm-benchmark:/data/bench -v ai-hub-engine-state:/data/hub/engine-state ai-hub-engine --views-only
FROM python:3.12-slim

# procps: the engine checks whether a benchmark run is in progress (pgrep)
RUN apt-get update \
 && apt-get install -y --no-install-recommends procps \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 engine \
 && mkdir -p /data/hub/engine-state && chown -R engine:engine /data/hub

WORKDIR /app
COPY --from=hub --chown=engine:engine server.py /app/hub/server.py
COPY --chown=engine:engine publish.py /app/engine/publish.py

ENV HUB_DIR=/app/hub \
    HUB_STATE_DIR=/data/hub \
    BENCH_DIR=/data/bench \
    ENGINE_STATE_DIR=/data/hub/engine-state \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

USER engine
ENTRYPOINT ["python3", "/app/engine/publish.py"]
# default: keep publishing every 15 minutes
CMD ["--every", "900"]
