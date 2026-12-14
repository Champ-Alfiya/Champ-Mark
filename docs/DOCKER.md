# Running the AI Model Hub with Docker

The hub runs as one Docker container that holds the website, the API, the MCP connector, accounts and the benchmark runners. Docker Compose starts it and keeps it running.

## The files

| File | What it does |
|---|---|
| `apps/server/Dockerfile` | Recipe for the hub image (`ai-model-hub`). Node 22 + Python 3 (a few results readers), runs as a normal user (uid 10001), health check on `/api/version`. |
| `docker-compose.yml` (repo root) | Starts the hub on port 8765 with your data folders attached; restarts it automatically. Optional `engine` service (profile `edge`) publishes rankings to the Cloudflare edge app. |
| `.dockerignore` (repo root) | Keeps `node_modules`, logs, `.env` files and secrets out of the image. |
| `apps/server/scripts/create-admin.ts` | Creates the first admin inside a container (the sign-in page only allows first setup from the hub's own computer). |
| `engine/Dockerfile` | Separate image for the publisher that feeds the edge app. |

The website files (`~/champions-ai-hub/static`) are copied into the image when it is built, through a second build context named `hub`.

## Where data lives

Nothing secret or personal is inside the image. Everything is in folders on the computer, attached to the container:

| On the computer | In the container | Contents |
|---|---|---|
| `~/champions-ai-hub/data` | `/data/hub/data` | Accounts, sessions, API keys, access requests, email settings, usage, audit log, photos |
| `~/champions-ai-hub/cache` | `/data/hub/cache` | OpenRouter snapshots (usage, rankings) |
| `~/llm-benchmark` | `/data/bench` | Benchmark tasks and results, OpenRouter key files |

Change these with `HUB_STATE`, `BENCH_DIR` and `HUB_SOURCE` in a `.env` file next to `docker-compose.yml`.

## Everyday commands

Run these in `~/ai-model-hub`:

```sh
docker compose up -d --build     # start, or apply code / website changes
docker compose ps                # is it running and healthy?
docker compose logs -f hub       # live log
docker compose restart hub       # restart
docker compose down              # stop (data stays in the folders)
```

Website or server code changes only show after `docker compose up -d --build`, because the files are copied into the image.

## First admin on a brand-new data folder

```sh
docker compose exec -e ADMIN_PASSWORD='choose-a-long-password' hub \
  node_modules/.bin/tsx apps/server/scripts/create-admin.ts you@company.com "Your Name"
```

The password goes in an environment variable so it never appears in the command history of the container or the process list. After this, everyone else uses **Request access** on the sign-in page.

## Settings (`.env` file, never committed)

| Variable | Default | Meaning |
|---|---|---|
| `HUB_PORT` | `8765` | Port on the computer |
| `HUB_STATE` | `../champions-ai-hub` | Folder holding `data/` and `cache/` |
| `BENCH_DIR` | `../llm-benchmark` | Benchmark folder |
| `HUB_SOURCE` | `../champions-ai-hub` | Where the website files are built from |
| `OPENROUTER_API_KEY` | empty | Testing key; empty = use the key file in the bench folder |
| `OPENROUTER_MGMT_KEY` | empty | Management key (usage); empty = use the key file |
| `HUB_ARGS` | empty | Extra start flags, e.g. `--no-refresh` |
| `INGEST_TOKEN`, `EDGE_URL` | empty | Only for the `edge` profile |

## Security built in

- Runs as a normal user, never root; all Linux capabilities dropped; `no-new-privileges`.
- The container's own files are read-only; it can only write to the data folders and `/tmp`.
- Memory capped at 1 GB.
- Keys and passwords are never baked into the image.

## Limits

- **One hub container per data folder.** The hub keeps its state in files, so two copies on the same folder would overwrite each other. For many users across machines, use the edge app (`apps/api` on Cloudflare), which scales out by itself.
- **The frontend design benchmark** needs a Chrome browser for screenshots, which the image doesn't include. Run it outside Docker. All other benchmarks run inside.
- **After a computer restart**, the hub comes back by itself only if Docker Desktop opens at login (Docker Desktop → Settings → General → "Start Docker Desktop when you sign in").

## Going back to running without Docker

```sh
docker compose down
cd apps/server && PY_URL=http://127.0.0.1:9 npx tsx src/main.ts --port 8765
```

It uses the same data folders, so nothing is lost either way.
