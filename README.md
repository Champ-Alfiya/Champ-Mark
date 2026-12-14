# AI Model Hub

Champions Group's internal hub for picking, testing and paying for AI models.

| Folder | What it is |
|---|---|
| `apps/server` | The hub server (TypeScript, Hono): website, API, MCP connector, accounts and admin |
| `apps/bench` | Benchmark runner |
| `apps/api`, `apps/web` | Edge version for Cloudflare (Workers + React) |
| `engine` | Optional job that publishes rankings to the edge version |
| `docs/DOCKER.md` | How to run it with Docker |

The website's screens live in a second repo, **champions-ai-hub**. Clone both side by side:

```
git clone https://github.com/Champ-Alfiya/ai-model-hub.git
git clone https://github.com/Champ-Alfiya/champions-ai-hub.git
cd ai-model-hub
docker compose up -d --build      # http://localhost:8765
```

No keys, passwords, accounts or results are stored in either repo. They live in the data folders
attached to the container (see `docs/DOCKER.md`).
