# AI Model Hub

Champions Group's internal hub for picking, testing and paying for AI models.

| Folder | What it is |
|---|---|
| `apps/server` | The hub server (TypeScript, Hono): website, API, MCP connector, accounts and admin |
| `apps/bench` | Benchmark runner |
| `apps/api`, `apps/web` | Edge version for Cloudflare (Workers + React) |
| `engine` | Optional job that publishes rankings to the edge version |
| `docs/DOCKER.md` | How to run it with Docker |

The website's screens (and the older Python server) are in `champions-ai-hub/`.

```
git clone https://github.com/Champ-Alfiya/Champ-Mark.git
cd Champ-Mark
HUB_SOURCE=./champions-ai-hub HUB_STATE=./champions-ai-hub docker compose up -d --build   # http://localhost:8765
```

The first time, create an admin account (see the top of `docker-compose.yml`).

No keys, passwords, accounts or results are stored in either repo. They live in the data folders
attached to the container (see `docs/DOCKER.md`).
