#!/usr/bin/env python3
"""Engine -> edge publisher.

The engine owns the calculations (rankings, savings, verdicts, benchmark scoring). They already exist, tested, in the
hub's Python code, so the engine imports them instead of re-implementing them, and publishes the results to the edge
app (Cloudflare Worker + D1 + R2) through the token-protected /ingest API.

  python3 engine/publish.py                 # publish everything once
  python3 engine/publish.py --views-only    # only the page views (fast; run after every refresh)
  python3 engine/publish.py --every 900     # keep publishing every 15 minutes

Config (env vars):
  HUB_DIR        folder with server.py            (default ~/champions-ai-hub)
  EDGE_URL       edge app base URL                (default http://localhost:8788)
  INGEST_TOKEN   engine token (or engine/.ingest_token, never committed)
"""
import argparse, hashlib, importlib.util, json, os, sys, time, urllib.error, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
HUB_DIR = Path(os.environ.get("HUB_DIR", Path.home() / "champions-ai-hub"))
EDGE = os.environ.get("EDGE_URL", "http://localhost:8788").rstrip("/")
STATE = Path(os.environ.get("ENGINE_STATE_DIR") or HERE / ".state")   # upload manifest; a volume in a container
TOKEN = os.environ.get("INGEST_TOKEN") or ((HERE / ".ingest_token").read_text().strip() if (HERE / ".ingest_token").exists() else "")


def load_hub():
    spec = importlib.util.spec_from_file_location("hub", HUB_DIR / "server.py")
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, str(HUB_DIR))
    spec.loader.exec_module(mod)     # import only: the server starts under __main__, not here
    return mod


def call(method, path, body=None, ctype="application/json", raw=False):
    data = body if raw else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(EDGE + path, data=data, method=method,
                                 headers={"Authorization": "Bearer " + TOKEN, "Content-Type": ctype})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            msg = e.read()[:300].decode(errors="ignore")
            if e.code < 500:
                raise SystemExit(f"{method} {path} -> HTTP {e.code}: {msg}")
            err = f"HTTP {e.code}: {msg}"
        except Exception as e:
            err = str(e)
        time.sleep(2 * (attempt + 1))
    raise SystemExit(f"{method} {path} failed: {err}")


VIEW_FUNCS = {
    "overview": "overview_view", "models": "models_view", "market": "market_view", "vision": "vision_view",
    "planning": "planning_view", "bigplan": "bigplan_view", "frontend": "frontend_view", "video": "video_view",
    "hot": "hot_view", "jev": "jev_view", "meta": "meta_view", "usage_models": "usage_models_view", "jev_audit": "jev_audit",
}


def publish_views(hub):
    views, failed = {}, []
    for name, fn in VIEW_FUNCS.items():
        try:
            views[name] = getattr(hub, fn)()
        except Exception as e:      # one broken view must not block the others
            failed.append(f"{name}: {e}")
    r = call("POST", "/ingest/batch", {"views": views})
    print(f"views: {r['views']} published" + (f", {len(failed)} failed: {failed}" if failed else ""), flush=True)


KEEP_TOP = {"suite", "task", "model", "run", "status", "answered", "provider", "cost", "secs", "score", "time"}


def run_row(suite, task, r):
    payload = {k: v for k, v in r.items() if k not in KEEP_TOP}
    fe = payload.get("fe")
    if fe and fe.get("slug"):
        fe["base"] = f"/files/frontend/{fe['slug']}/{task}/"
    status = str(r.get("status") or "?")
    if len(status) > 30 or status.startswith("ERR"):     # e.g. "ERR HTTP 429: ...": keep the short status, the detail goes in the payload
        payload["error_detail"] = status
        status = "error"
    return {"suite": suite, "task": task, "model": r.get("model") or "?", "run": int(r.get("run") or 1), "status": status,
            "answered": r.get("answered"), "provider": r.get("provider"), "cost": r.get("cost"), "secs": r.get("secs"),
            "score": r.get("score") if isinstance(r.get("score"), (int, float)) else None, "at": r.get("time"), "payload": payload}


def publish_tests(hub, only=None):
    idx = hub.tests_index()
    for s in idx["suites"]:
        if only and s["id"] != only:
            continue
        tasks, runs = [], []
        for t in s["tasks"]:
            d = hub.tests_detail(s["id"], t["id"])
            if d.get("error"):
                continue
            body = {k: v for k, v in d["task"].items() if k not in ("id", "title", "group", "tier")}
            tasks.append({"suite": s["id"], "id": t["id"], "title": t["title"][:300], "grp": str(t.get("group") or "")[:80], "tier": str(t.get("tier") or "")[:10], "body": body})
            seen = set()
            for r in d["runs"]:
                row = run_row(s["id"], t["id"], r)
                k = (row["model"], row["run"])
                if k in seen:            # same model+run twice in a log: the later attempt wins
                    runs = [x for x in runs if not (x["task"] == t["id"] and (x["model"], x["run"]) == k)]
                seen.add(k)
                runs.append(row)
        call("POST", "/ingest/batch", {"replaceSuite": s["id"], "tasks": tasks})
        for i in range(0, len(runs), 150):
            call("POST", "/ingest/batch", {"runs": runs[i:i + 150]})
        print(f"tests: {s['id']}: {len(tasks)} cases, {len(runs)} answers", flush=True)


def publish_files(hub):
    """Upload changed artifacts to R2 (screenshots, generated pages, test images). A local manifest skips unchanged files."""
    STATE.mkdir(exist_ok=True)
    man_f = STATE / "uploaded.json"
    man = json.loads(man_f.read_text()) if man_f.exists() else {}
    jobs = []
    fe = hub.FE_DIR / "pages"
    if fe.exists():
        for f in fe.glob("*/*/*"):
            if f.name in ("desk.jpg", "phone.jpg", "after.jpg", "page.html"):
                jobs.append((f, f"frontend/{f.parent.parent.name}/{f.parent.name}/{f.name}"))
    img = hub.BENCH / "vision" / "img"
    if img.exists():
        for f in img.iterdir():
            if f.is_file() and f.suffix in (".png", ".jpg", ".wav", ".mp4", ".pdf", ".csv"):
                jobs.append((f, f"vision-img/{f.name}"))
    types = {".jpg": "image/jpeg", ".png": "image/png", ".html": "text/html; charset=utf-8", ".wav": "audio/wav", ".mp4": "video/mp4", ".pdf": "application/pdf", ".csv": "text/plain; charset=utf-8"}
    sent = 0
    for f, key in jobs:
        sig = f"{f.stat().st_size}:{int(f.stat().st_mtime)}"
        if man.get(key) == sig:
            continue
        call("PUT", "/ingest/files/" + key, f.read_bytes(), ctype=types.get(f.suffix, "application/octet-stream"), raw=True)
        man[key] = sig
        sent += 1
        if sent % 50 == 0:
            man_f.write_text(json.dumps(man))
    man_f.write_text(json.dumps(man))
    print(f"files: {sent} uploaded, {len(jobs) - sent} unchanged", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--views-only", action="store_true")
    ap.add_argument("--suite")
    ap.add_argument("--every", type=int, default=0, help="seconds between publishes (0 = once)")
    a = ap.parse_args()
    if len(TOKEN) < 24:
        raise SystemExit("Set INGEST_TOKEN (24+ chars) or write it to engine/.ingest_token")
    hub = load_hub()
    while True:
        t0 = time.time()
        publish_views(hub)
        if not a.views_only:
            publish_tests(hub, a.suite)
            publish_files(hub)
        print(f"published in {time.time() - t0:.1f}s", flush=True)
        if not a.every:
            break
        time.sleep(a.every)


if __name__ == "__main__":
    main()
