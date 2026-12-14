# AI Model Hub: API keys, MCP connector, scaling

## API keys

Programs (scripts, other apps, AI assistants) use an **API key**. People use the website through Cloudflare Access (company sign-in).

| | |
|---|---|
| Format | `hub_` + 40 random letters/digits (≈238 bits) |
| Storage | Only a SHA-256 hash and an 8-character prefix are stored. The key is shown **once**, at creation |
| Scopes | `read` (default) or `read write`. Read keys can't change anything |
| Who can manage keys | People only. A key can never create, list or revoke keys |
| Revoke | Immediate; a revoked key gets `401` |
| Audit | Creation and revocation are written to the audit table with who did it; `last_used_at` is updated (at most every 5 minutes) |
| Rate limit | Per key, on write routes |

```bash
# create (signed in as a person)
curl -X POST https://<hub>/api/keys -H 'content-type: application/json' -d '{"name":"Data team script","scopes":"read"}'
# use
curl https://<hub>/api/views/overview -H "Authorization: Bearer hub_…"
# list (no secrets) / revoke
curl https://<hub>/api/keys
curl -X DELETE https://<hub>/api/keys/<id>
```

## MCP connector

The hub is a **remote MCP server** at `https://<hub>/mcp` (Streamable HTTP, protocol 2025-06-18, also accepts 2025-03-26 and 2024-11-05). It always requires an API key, even in local development.

Tools (all read-only):

| Tool | What it answers |
|---|---|
| `list_use_cases` | The jobs we benchmark, how many models pass, the best-value model for each |
| `rank_models` | Ranking for one use case (passes all 3 levels first, then cheapest); also Planning & architecture |
| `cheapest_model` | Cheapest model that passes a use case, optionally under a cost ceiling |
| `get_model` | Price, use cases passed, our 30-day spend, keep/switch verdict |
| `our_ai_spend` | Spend by model and the recommended switches with monthly saving |
| `world_rankings` | OpenRouter's top models by weekly tokens, and whether we use them |
| `data_team_pick` | Best model per kind of file (documents, screenshots, PDFs, calls, video, photos, spreadsheets) |

Connect:

```bash
# Claude Code
claude mcp add --transport http ai-model-hub https://<hub>/mcp --header "Authorization: Bearer hub_…"
```

Any MCP client that supports Streamable HTTP with a bearer header works the same way. Verified with the official `@modelcontextprotocol/sdk` client (connect, list tools, call tools, structured results).

Note: claude.ai's built-in "custom connector" UI signs in with OAuth rather than a pasted header. Adding an OAuth flow (Cloudflare's OAuth provider library in front of `/mcp`) is the follow-up if the team wants it there.

## Scaling

| Part | How it scales | Limits |
|---|---|---|
| Website + API (`apps/api`, Cloudflare Workers) | Stateless: any instance answers any request; Cloudflare runs as many as traffic needs, in every region | Per-request CPU limits (our handlers are small reads/writes) |
| MCP server (`/mcp`) | Stateless by design (no sessions, no server-sent stream), so it scales exactly like the API | Same as above |
| Database (D1) | Reads served from replicas; pages read precomputed views (one row each) instead of computing per request | Writes go to one primary; our write volume (notes, queue, labels) is tiny |
| Files (R2) | Object storage, no practical limit | — |
| Engine (Python today → TypeScript) | One instance per environment, on a schedule. It computes once and publishes; it is never in the request path, so traffic doesn't reach it | Designed as a single writer; run one replica |
| Benchmarks | Run as jobs with a per-run spending cap and a weekly key limit | Deliberately limited by budget, not by infrastructure |

Rule of thumb: **reads are cheap and global; heavy work happens once, off the request path.** Adding users adds Worker requests and D1 reads, both of which scale automatically.
