#!/usr/bin/env python3
"""Champions AI Model Hub - local prototype server (stdlib only).

  python3 server.py            # serves http://localhost:8765
  python3 server.py --port 9000

What it does
- Pulls the company's OpenRouter usage (management key) + the public model catalog every 6 hours,
  and on demand (POST /api/refresh). New models the team starts using show up automatically.
- Reads the latest benchmark results from ~/llm-benchmark/results/scores.csv.
- Advisor (POST /api/advise): routes a described task to a benchmarked use case with a cheap model
  (or Jev, experimental), then recommends a model. Suggestions only; code-level guardrails run first.
- Keys never leave this process: the web page only ever receives aggregated data.
"""
import argparse, collections, csv, json, os, re, statistics, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
STATE = Path(os.environ.get("HUB_STATE_DIR") or HERE)       # data/ and cache/ live here (a volume in a container)
STATIC, DATA, CACHE = HERE / "static", STATE / "data", STATE / "cache"
BENCH = Path(os.environ.get("BENCH_DIR") or Path.home() / "llm-benchmark")
MGMT_KEY_FILE = BENCH / ".openrouter_key"          # management key: usage only
TEST_KEY_FILE = BENCH / ".openrouter_test_key"     # testing key: advisor calls only
OR_SITE = (os.environ.get("OPENROUTER_SITE") or "https://openrouter.ai").rstrip("/")   # overridable for offline tests (a fake OpenRouter)
OR = OR_SITE + "/api/v1"
REFRESH_SECONDS = 6 * 3600
ADVISOR_MODEL = "anthropic/claude-haiku-5.5"
JEV_MODEL = "typesafe/jev-1.14"
LOCK = threading.Lock()
# Keys whose traffic is benchmark testing, not team work: excluded from "team usage" so tests don't look like adoption.
EXCLUDE_KEYS = [r"Q4 Testing", r"Model Eval", r"bake-?off"]

LANES = {
    "SDR": {"label": "AI SDR", "about": "Sales emails, reply sorting, lead qualification and objection handling.",
            "examples": ["Write a first cold email", "Classify prospect replies", "Qualify a lead against our ICP"]},
    "SCRAPER": {"label": "Scraper", "about": "Pulling structured facts out of messy web pages.",
                "examples": ["Company facts from an About page", "Leadership team from a team page", "Pricing plans to JSON"]},
    "RESEARCH": {"label": "Researcher", "about": "Answering only from given sources, resolving conflicts, no invented facts.",
                 "examples": ["Prospect brief from sources", "Newest headcount when sources disagree"]},
    "REASONING": {"label": "High reasoning", "about": "Multi-step business maths with exact answers.",
                  "examples": ["Pricing with discounts and GST", "LTV:CAC", "Funnel revenue", "Model cost comparison"]},
    "PARSER": {"label": "Efficient parser", "about": "High-volume record cleanup: titles, industries, signatures, specialties, duplicates.",
               "examples": ["Normalise job titles", "Tag industry", "Extract email signatures", "Same person or not"]},
    "DECISION": {"label": "Decision making", "about": "Choosing between options with trade-offs and explaining why: system design, process and tooling (batch vs real-time, hosting, databases).",
                 "examples": ["Batch vs real-time", "Self-host for data residency", "Which database for 120M contacts"]},
    "VIDEO": {"label": "Video creator (storyboard)", "about": "Storyboards and scripts with strict timing rules (tested), plus the video generation models (Wan, Veo, Seedance…) ranked live from OpenRouter.",
              "examples": ["30-second ad storyboard", "15-second vertical social video"]},
    "DESIGN": {"label": "Designer (images)", "about": "Generated images with exact on-image text and brand colours.",
               "examples": ["LinkedIn post image", "Web banner"]},
}
LANE_BY_LABEL = {v["label"]: k for k, v in LANES.items()}
REFERENCES = {"anthropic/claude-opus-5.5", "openai/gpt-6.1-sol"}
# Hard blocks: real sensitive DATA pasted into the box. Nothing is sent to any model.
BLOCK_IF_PRESENT = [
    (r"\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})", "It looks like an API key or token is in the text. Remove it and describe the task instead."),
    (r"(?i)\bpassword\s*[:=]\s*\S+", "It looks like a password is in the text. Remove it and describe the task instead."),
    (r"\b\d{3}-\d{2}-\d{4}\b", "It looks like a social security number is in the text. Remove it and describe the task instead."),
    (r"[\w.+-]+@[\w-]+\.[\w.]+", "It looks like a real email address is in the text. Describe the task without pasting real contact data."),
]
# Cautions: the TOPIC needs care, but describing the work is fine. Shown next to a real recommendation.
CAUTIONS = [
    (r"(?i)\b(patient|phi|diagnos|medical record|health record|clinical note)", "If the real input contains patient health information (not just doctor, hospital or claims business data), get privacy approval before sending it to any model."),
    (r"(?i)\b(delete|merge|overwrite|refund|payment|send (the )?emails?)\b", "Keep a person approving each action. The model should suggest or draft, never delete, merge, spend or send on its own."),
    (r"(?i)\b(client list|customer list|client data|mailbox|personal data|pii)\b", "Real client or personal data needs the data owner's approval before any model sees it. Test with made-up examples first."),
]


# ------------------------------------------------------------------ helpers
def key_from(path, name):
    if os.environ.get(name):          # containers and production get keys as environment variables
        return os.environ[name]
    if not path.exists():
        return None
    m = re.search(rf"{name}=(\S+)", path.read_text())
    return m.group(1) if m else None


def http_json(url, key=None, body=None, timeout=60):
    headers = {"Content-Type": "application/json", "User-Agent": "champions-ai-hub/0.1"}
    if key:
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url, json.dumps(body).encode() if body is not None else None, headers)
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (429, 500, 502, 503) and attempt < 2:
                time.sleep(2 * (attempt + 1)); continue
            raise
        except Exception as e:
            last = e
            if attempt < 2:
                time.sleep(2 * (attempt + 1)); continue
            raise
    raise last


def read_json(path, default):
    try:
        return json.loads(path.read_text())
    except Exception:
        return default


def write_json(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=1))
    tmp.replace(path)


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ------------------------------------------------------------------ data refresh
def refresh(reason="scheduled"):
    """Pull catalog + company usage into cache/. Returns a status dict; never raises."""
    status = {"at": now_iso(), "reason": reason, "catalog": "skipped", "usage": "skipped"}
    try:
        cat = http_json(f"{OR}/models")["data"]
        models = {}
        for m in cat:
            p = m.get("pricing") or {}
            a = m.get("architecture") or {}
            f = lambda v: round(float(v) * 1e6, 4) if v not in (None, "") else None
            models[m["id"]] = {"id": m["id"], "name": m.get("name") or m["id"], "description": (m.get("description") or "")[:900],
                               "in_per_m": f(p.get("prompt")), "out_per_m": f(p.get("completion")),
                               "context": m.get("context_length"), "input": a.get("input_modalities") or [],
                               "output": a.get("output_modalities") or [], "created": m.get("created"),
                               "hugging_face_id": m.get("hugging_face_id") or None}
        write_json(CACHE / "catalog.json", {"at": now_iso(), "models": models})
        status["catalog"] = f"ok ({len(models)} models)"
    except Exception as e:
        status["catalog"] = f"error: {str(e)[:120]}"

    mk = key_from(MGMT_KEY_FILE, "OPENROUTER_MGMT_KEY")
    if not mk:
        status["usage"] = "no management key"
    else:
        try:
            activity = http_json(f"{OR}/activity", mk)["data"]
            keys = http_json(f"{OR}/keys", mk)["data"]
            credits = http_json(f"{OR}/credits", mk).get("data", {})
            prev = read_json(CACHE / "usage.json", {})
            first_seen = prev.get("first_seen", {})
            per_model, daily = {}, {}
            for r in activity:
                m = r["model"]
                x = per_model.setdefault(m, {"usd": 0.0, "requests": 0, "in_tokens": 0, "out_tokens": 0, "days": set(), "keys": set(), "by_day": {}})
                x["usd"] += r.get("usage") or 0
                x["requests"] += r.get("requests") or 0
                x["in_tokens"] += r.get("prompt_tokens") or 0
                x["out_tokens"] += r.get("completion_tokens") or 0
                x["days"].add(r["date"][:10])
                x["by_day"][r["date"][:10]] = x["by_day"].get(r["date"][:10], 0) + (r.get("usage") or 0)
                daily[r["date"][:10]] = daily.get(r["date"][:10], 0) + (r.get("usage") or 0)
            # which team keys use which model (one call per key with recent spend)
            excluded_rows, by_key = [], {}
            for k in keys:
                if not (k.get("usage_monthly") or k.get("usage_weekly") or k.get("usage_daily")) and k.get("usage", 0) <= 0:
                    continue
                try:
                    rows = http_json(f"{OR}/activity?api_key_hash={k['hash']}", mk)["data"]
                except Exception:
                    continue
                if any(re.search(p, k["name"], re.I) for p in EXCLUDE_KEYS):
                    excluded_rows += rows
                else:
                    for r in rows:
                        if r["model"] in per_model:
                            per_model[r["model"]]["keys"].add(k["name"].strip())
                        bk = by_key.setdefault(k["name"].strip(), {}).setdefault(r["model"], {"usd": 0.0, "requests": 0, "last_seen": ""})
                        bk["usd"] = round(bk["usd"] + (r.get("usage") or 0), 4)
                        bk["requests"] += r.get("requests") or 0
                        bk["last_seen"] = max(bk["last_seen"], r["date"][:10])
                time.sleep(0.3)
            excluded_usd = 0.0
            for r in excluded_rows:  # take benchmark/test traffic back out
                x = per_model.get(r["model"])
                if not x:
                    continue
                x["usd"] -= r.get("usage") or 0
                x["requests"] -= r.get("requests") or 0
                x["in_tokens"] -= r.get("prompt_tokens") or 0
                x["out_tokens"] -= r.get("completion_tokens") or 0
                x["by_day"][r["date"][:10]] = x["by_day"].get(r["date"][:10], 0) - (r.get("usage") or 0)
                daily[r["date"][:10]] = daily.get(r["date"][:10], 0) - (r.get("usage") or 0)
                excluded_usd += r.get("usage") or 0
            per_model = {m: x for m, x in per_model.items() if x["requests"] > 0}
            today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            out = {}
            for m, x in per_model.items():
                first_seen.setdefault(m, min(x["days"]) if not prev else today)
                out[m] = {"usd": round(x["usd"], 4), "requests": x["requests"], "in_tokens": x["in_tokens"],
                          "out_tokens": x["out_tokens"], "last_seen": max(x["days"]), "active_days": len(x["days"]),
                          "keys": sorted(x["keys"]), "first_seen": first_seen[m],
                          "avg_in_tokens": round(x["in_tokens"] / x["requests"]) if x["requests"] else 0,
                          "avg_out_tokens": round(x["out_tokens"] / x["requests"]) if x["requests"] else 0,
                          "by_day": {d: round(max(v, 0), 4) for d, v in sorted(x["by_day"].items())}}
            write_json(CACHE / "usage.json", {
                "at": now_iso(), "window": "last 30 days", "models": out, "first_seen": first_seen,
                "daily": [{"date": d, "usd": round(v, 4)} for d, v in sorted(daily.items())],
                "total_usd": round(sum(v["usd"] for v in out.values()), 2),
                "total_requests": sum(v["requests"] for v in out.values()),
                "credits": {"total": credits.get("total_credits"), "used": credits.get("total_usage")},
                "team_keys": len(keys), "excluded_test_usd": round(excluded_usd, 2), "by_key": by_key,
                "key_names": sorted(k["name"].strip() for k in keys)})
            status["usage"] = f"ok ({len(out)} models in use)"
        except Exception as e:
            status["usage"] = f"error: {str(e)[:120]}"
    status["rankings"] = refresh_rankings(); record_world_history()
    try:
        status["endpoints"] = refresh_endpoints()
    except Exception as e:
        status["endpoints"] = {"error": str(e)[:200]}
    try:
        status["changes"] = market_changes()
    except Exception as e:
        status["changes"] = {"error": str(e)[:200]}
    with LOCK:
        hist = read_json(CACHE / "refresh_log.json", [])
        hist = (hist + [status])[-50:]
        write_json(CACHE / "refresh_log.json", hist)
    print("refresh:", status, flush=True)
    return status


RANKINGS_URL = OR_SITE + "/rankings/decisions"


def parse_decision_rankings(html):
    """OpenRouter's decision-model leaderboard: slugs from the page's JSON-LD, request counts from its table."""
    t = html.replace('\\"', '"')
    items = re.findall(r'"position":(\d+),"name":"([^"]+)","item":"https://openrouter.ai/([^"]+)"', t)
    week = re.search(r"week beginning ([A-Z][a-z]{2} \d{1,2}, \d{4})", t)
    start = t.find("Model rankings by")
    text = re.sub(r"<[^>]+>", " ", t[start:] if start >= 0 else t)
    text = re.sub(r"\s+", " ", text)
    rows, seen = [], set()
    for pos, name, slug in items:
        if "/" not in slug or slug.startswith("rankings") or int(pos) in seen:
            continue  # breadcrumbs and the repeated list
        seen.add(int(pos))
        m = re.search(rf"\b{pos} {re.escape(name)} \S+ ([\d.]+[KMBT]?) (?:requests|tokens)(?: processed)? ([+-]?\d+%|new)", text)
        rows.append({"rank": int(pos), "name": name, "model": slug, "requests": m.group(1) if m else None,
                     "change": m.group(2) if m else None})
    return {"at": now_iso(), "week": week.group(1) if week else None, "source": RANKINGS_URL, "models": rows}


def refresh_rankings():
    out = []
    for url, fname, what in ((RANKINGS_URL, "decision_rankings.json", "decision models"),
                             (OR_SITE + "/rankings", "world_rankings.json", "models worldwide")):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (champions-ai-hub)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = parse_decision_rankings(r.read().decode("utf-8", "replace"))
            data["source"] = url
            if data["models"]:
                write_json(CACHE / fname, data)
                out.append(f"ok ({len(data['models'])} {what})")
            else:
                out.append(f"{what}: page layout changed, kept the last copy")
        except Exception as e:
            out.append(f"{what}: error {str(e)[:80]}")
    return "; ".join(out)


# ------------------------------------------------------------------ video generation: live ranking + per-second prices
VIDEO_URL = OR_SITE + "/rankings/video"


def _page(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (champions-ai-hub)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace").replace('\\"', '"')


def _spend_categories(html):
    """Every 'share of spend' category block on the page (visual style AND domain)."""
    out, seen, dec = [], set(), json.JSONDecoder()
    for m in re.finditer(r'"spend":\{"windowDays"', html):
        try:
            obj, _ = dec.raw_decode(html[m.start() + len('"spend":'):])
        except ValueError:
            continue
        for c in obj.get("categories", []):
            if c["value"] in seen:
                continue
            seen.add(c["value"])
            out.append({"value": c["value"], "label": c["label"], "share": c.get("shareOfTotal"),
                        "models": [{"model": re.sub(r"-\d{8}$", "", x["model"]), "share": x["share"], "delta": x.get("deltaPp")} for x in c.get("models", [])]})
    return out


def _video_price(mid):
    """Per-second price by resolution, from the model page's displayPricing (the API reports 0 for video models)."""
    html = _page(f"{OR_SITE}/{mid}")
    i = html.find('"displayPricing":')
    if i < 0:
        return None
    try:
        dp, _ = json.JSONDecoder().raw_decode(html[i + len('"displayPricing":'):])
    except ValueError:
        return None
    for e in dp:
        if e.get("unitLabel") == "/second":
            per = {t["sku_label"]: float(t["price"]) for t in e.get("tiers") or []}
            return per or {"any": float(e["price"])}
    return None


def refresh_video(force_prices=False):
    html = _page(VIDEO_URL)
    data = parse_decision_rankings(html)
    cats = _spend_categories(html)
    old = read_json(CACHE / "video_rankings.json", {})
    prices = old.get("prices", {})
    stale = force_prices or time.time() - (old.get("prices_ts") or 0) > 6 * 3600
    ids = list(dict.fromkeys([x["model"] for x in data.get("models", [])] + [m["model"] for c in cats for m in c["models"]]))
    for mid in ids:
        if stale or mid not in prices:
            try:
                prices[mid] = _video_price(mid)
            except Exception:
                prices.setdefault(mid, None)
    out = {"at": now_iso(), "week": data.get("week"), "models": data.get("models", []), "categories": cats,
           "prices": prices, "prices_ts": time.time() if stale else old.get("prices_ts"), "source": VIDEO_URL}
    if out["models"]:
        write_json(CACHE / "video_rankings.json", out)
    return {"models": len(out["models"]), "categories": len(cats)}


def video_view():
    V = read_json(CACHE / "video_rankings.json", {})
    cats = {c["value"]: c for c in V.get("categories", [])}
    def share(cat, mid):
        c = cats.get(cat) or next((x for x in cats.values() if x["label"].lower().startswith(cat)), None)
        return next((m["share"] for m in (c or {}).get("models", []) if m["model"] == mid), None)
    rows = []
    for x in V.get("models", []):
        pr = (V.get("prices") or {}).get(x["model"]) or {}
        p720 = pr.get("720p") or pr.get("768p") or pr.get("any") or (min(pr.values()) if pr else None)
        rows.append({**x, "price_720p_s": p720, "prices": pr, "clip_10s": round(p720 * 10, 2) if p720 else None,
                     "marketing_share": share("marketing", x["model"]), "photoreal_share": share("photoreal", x["model"])})
    return {"at": V.get("at"), "week": V.get("week"), "rows": rows, "source": V.get("source"),
            "categories": [{"label": c["label"], "share": c["share"]} for c in V.get("categories", [])]}


def refresher():
    while True:
        time.sleep(REFRESH_SECONDS)
        refresh("scheduled")


# ------------------------------------------------------------------ benchmark
def benchmark():
    f = BENCH / "results" / "scores.csv"
    if not f.exists():
        return {"at": None, "lanes": {}}
    rows = list(csv.DictReader(open(f)))
    lanes = {}
    for r in rows:
        if "@" in r["model"]:  # precision variants (model@q4 / @q8) are reported by quant_bench(), not ranked as models
            continue
        lane = r["lane"]
        L = lanes.setdefault(lane, {})
        m = L.setdefault(r["model"], {"model": r["model"], "reference": r["model"] in REFERENCES, "tiers": {},
                                      "failed": [], "runs": int(r["runs"]), "usd_per_task": float(r["usd_per_task"]),
                                      "median_s": float(r["median_s"]), "empty": int(r["empty"])})
        m["tiers"][r["tier"]] = round(float(r["mean"]), 3) if r["mean"] not in ("", "None") else None
        if r["pass_all_runs"] != "True":
            m["failed"].append(r["tier"])
    # Decision making also counts the 30-scenario planning decision pack (results/planning): a chat model that
    # passed the 4 written tasks but failed a tier of the decision pack does NOT pass Decision making.
    plan = {m["model"]: m for m in read_json(BENCH / "results" / "planning" / "scores.json", {}).get("models", []) if m.get("kind") == "chat"}
    for mid, m in lanes.get("DECISION", {}).items():
        pm = plan.get(mid)
        if pm:
            m["planning_pack"] = {k: {"mean": v.get("mean"), "passk": v.get("passk")} for k, v in pm["tiers"].items()}
            for k, v in pm["tiers"].items():
                if not v.get("passk") and k not in m["failed"]:
                    m["failed"].append(k)
                    m.setdefault("failed_why", []).append(f"tier {k} of the planning decision pack (mean {v.get('mean')})")
    out = {}
    for lane, L in lanes.items():
        ms = list(L.values())
        for m in ms:
            m["passed"] = not m["failed"]
            m["lowest"] = min(v for v in m["tiers"].values() if v is not None)
        cands = [m for m in ms if not m["reference"]]
        passers = sorted([m for m in cands if m["passed"]], key=lambda m: (m["usd_per_task"], m["median_s"]))
        opus = next((m for m in ms if m["model"] == "anthropic/claude-opus-5.5"), None)
        out[lane] = {"lane": lane, **LANES.get(lane, {"label": lane, "about": "", "examples": []}),
                     "best": passers[0]["model"] if passers else None,
                     "runner_up": passers[1]["model"] if len(passers) > 1 else None,
                     "passed": len(passers), "tested": len(cands),
                     "best_usd_per_task": passers[0]["usd_per_task"] if passers else None,
                     "opus_usd_per_task": opus["usd_per_task"] if opus else None,
                     "models": sorted(ms, key=lambda m: (m["reference"], not m["passed"], m["usd_per_task"]))}
    return {"at": datetime.fromtimestamp(f.stat().st_mtime, timezone.utc).strftime("%Y-%m-%d"), "lanes": out}


# ------------------------------------------------------------------ our stack vs the market
def family_key(mid):
    """'openai/gpt-4o-mini' -> ('openai', 'gpt-#-mini', 4.0). Date-stamped variants (-0731, -1017) map to their base."""
    prov, name = mid.split("/", 1)
    name = re.sub(r":.*$", "", re.sub(r"-\d{4}$", "", name))
    toks = name.split("-")
    for i, t in enumerate(toks):
        m = re.fullmatch(r"v?(\d+(?:\.\d+)?)(o)?", t)
        if m and (i > 0):
            fam = "-".join(toks[:i] + ["#"] + toks[i + 1:])
            return prov, fam, float(m.group(1))
    return prov, name, None


def frontier_view():
    """Top model per lab on an external quality index, joined with our price, usage and benchmark."""
    f = read_json(DATA / "frontier.json", {})
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    used = read_json(CACHE / "usage.json", {}).get("models", {})
    bench = benchmark()["lanes"]
    rows = []
    for r in f.get("models", []):
        mid = r["model"]
        c = cat.get(mid, {})
        fam = [k for k in used if k.split(":")[0] == mid or re.sub(r"-\d{4}$", "", k) == mid]
        u = {"usd": sum(used[k].get("usd", 0) for k in fam), "requests": sum(used[k].get("requests", 0) for k in fam)}
        passes = [L["lane"] for L in bench.values() for m in L["models"] if m["model"] == mid and m["passed"]]
        tested = any(m["model"] == mid for L in bench.values() for m in L["models"])
        rows.append({**r, "name": c.get("name", mid).split(": ")[-1], "in_per_m": c.get("in_per_m"),
                     "out_per_m": c.get("out_per_m"), "context": c.get("context"), "reference": mid in REFERENCES,
                     "we_use": u["requests"] > 0, "usage": u, "tested": tested, "passes": passes})
    return {k: f.get(k) for k in ("source", "source_url", "as_of", "note")} | {"models": rows}


# ------------------------------------------------------------------ watchlist + quantization
QUANT_BITS = {"fp4": 4, "nvfp4": 4, "mxfp4": 4, "int4": 4, "fp6": 6, "fp8": 8, "int8": 8, "bf16": 16, "fp16": 16, "fp32": 32}


def refresh_endpoints():
    """Per-provider endpoints (price, quantization) for the team's top models and the watchlist. Public API, no key."""
    used = read_json(CACHE / "usage.json", {}).get("models", {})
    ids = [m for m, _ in sorted(used.items(), key=lambda kv: -kv[1].get("usd", 0)) if ":" not in m]   # every model we pay for
    ids += [w["model"] for w in read_json(DATA / "watchlist.json", [])]
    ids += [w.get("compare") for w in read_json(DATA / "watchlist.json", []) if w.get("compare")]
    out = {}
    for mid in dict.fromkeys(ids):
        base = re.sub(r"-\d{4}$", "", mid)
        for cand in dict.fromkeys([mid, base]):
            try:
                d = http_json(f"{OR}/models/{cand}/endpoints", timeout=30).get("data") or {}
            except Exception:
                continue
            eps = [{"provider": e.get("provider_name"), "quant": (e.get("quantization") or "unknown").lower(),
                    "in_per_m": round(float((e.get("pricing") or {}).get("prompt") or 0) * 1e6, 4),
                    "out_per_m": round(float((e.get("pricing") or {}).get("completion") or 0) * 1e6, 4),
                    "cache_in_per_m": round(float((e.get("pricing") or {}).get("input_cache_read")) * 1e6, 4) if (e.get("pricing") or {}).get("input_cache_read") else None,
                    "context": e.get("context_length"), "uptime": e.get("uptime_last_30m")} for e in d.get("endpoints", [])]
            if eps:
                out[mid] = {"modalities": (d.get("architecture") or {}).get("input_modalities") or [], "endpoints": eps}
                break
    write_json(CACHE / "endpoints.json", {"at": now_iso(), "models": out})
    return {"models": len(out)}


def quant_summary(mid):
    e = read_json(CACHE / "endpoints.json", {}).get("models", {}).get(mid)
    if not e:
        return None
    eps = [x for x in e["endpoints"] if x["out_per_m"] > 0]
    groups = {}
    for x in eps:
        b = QUANT_BITS.get(x["quant"])
        g = "4-bit" if b and b <= 4 else "6-8-bit" if b and b <= 8 else "16-bit" if b else "not stated"
        groups.setdefault(g, []).append(x)
    cheapest = {g: min(v, key=lambda x: x["out_per_m"]) for g, v in groups.items()}
    stated = [x for x in eps if x["quant"] != "unknown"]
    return {"providers": len(eps), "modalities": e["modalities"],
            "mix": {g: len(v) for g, v in groups.items()}, "cheapest": cheapest,
            "open_weights": len({x["provider"] for x in eps}) > 2 or bool(stated),
            "median_out": statistics.median([x["out_per_m"] for x in eps]) if eps else None}


def quant_routes(mid, u, bench=None):
    """What last month's real traffic for this model would have cost at each provider (uncached input, cached input, output)."""
    e = read_json(CACHE / "endpoints.json", {}).get("models", {}).get(mid)
    if not e or not u or not u.get("in_tokens"):
        return None
    eps = [x for x in e["endpoints"] if x["out_per_m"] > 0]
    if not eps:
        return None
    tin, tout, paid = u["in_tokens"], u["out_tokens"], u.get("usd", 0)
    withc = [x for x in eps if x.get("cache_in_per_m") is not None]
    c = 0.0
    if withc:   # estimate the cached share of input from what we actually paid, at typical provider prices
        mi = statistics.median(x["in_per_m"] for x in withc); mc = statistics.median(x["cache_in_per_m"] for x in withc)
        mo = statistics.median(x["out_per_m"] for x in withc)
        if tin * (mi - mc) > 0:
            c = (tin * mi + tout * mo - paid * 1e6) / (tin * (mi - mc))
        c = max(0.0, min(0.97, c))
    passed = {}
    for k in ("q4", "q8"):
        b = (bench or {}).get(k)
        if b:
            for prov, _ in b.get("providers", []):
                passed[prov] = {"jobs": len(b["passed"]), "of": b["tested"]}
    routes = []
    for x in eps:
        cache = x.get("cache_in_per_m")
        cc = c if cache is not None else 0.0
        unc = tin * (1 - cc) * x["in_per_m"] / 1e6
        cin = tin * cc * (cache or 0) / 1e6
        out = tout * x["out_per_m"] / 1e6
        b = QUANT_BITS.get(x["quant"])
        routes.append({"provider": x["provider"], "quant": x["quant"], "bits": b, "uncached": round(unc, 2), "cached": round(cin, 2),
                       "output": round(out, 2), "total": round(unc + cin + out, 2), "has_cache": cache is not None,
                       "prices": [x["in_per_m"], cache, x["out_per_m"]], "tested": passed.get(x["provider"])})
    routes.sort(key=lambda r: r["total"])
    return {"paid": round(paid, 2), "in_tokens": tin, "out_tokens": tout, "cached_share": round(c, 2), "routes": routes}


def quant_bench():
    """Same model, different precision: jobs passed, cost and speed for the normal route vs 4-bit vs 8-bit providers."""
    f = BENCH / "results" / "scores.csv"
    if not f.exists():
        return {}
    rows = list(csv.DictReader(open(f)))
    variants = {r["model"].split("@")[0] for r in rows if "@" in r["model"]}
    out = {}
    for base in variants:
        V = {}
        for r in rows:
            mb, _, q = r["model"].partition("@")
            if mb != base:
                continue
            v = V.setdefault(q or "default", {"lanes": {}, "usd": [], "secs": []})
            L = v["lanes"].setdefault(r["lane"], True)
            v["lanes"][r["lane"]] = L and r["pass_all_runs"] == "True"
            v["usd"].append(float(r["usd_per_task"])); v["secs"].append(float(r["median_s"]))
        out[base] = {q: {"passed": sorted(l for l, ok in v["lanes"].items() if ok), "tested": len(v["lanes"]),
                         "cost_per_1k": round(1000 * statistics.mean(v["usd"]), 4), "median_s": round(statistics.median(v["secs"]), 1)}
                     for q, v in V.items()}
    # which providers actually served each precision run
    prov = {}
    try:
        for line in open(BENCH / "results" / "runlog.jsonl"):
            if "@q" in line:
                r = json.loads(line)
                if r.get("provider"):
                    prov.setdefault(r["model"], {}).setdefault(r["provider"], 0)
                    prov[r["model"]][r["provider"]] += 1
    except Exception:
        pass
    for base, V in out.items():
        for q in V:
            if q != "default":
                V[q]["providers"] = sorted(prov.get(f"{base}@{q}", {}).items(), key=lambda kv: -kv[1])
    return out


def market_changes():
    """Compare this refresh with the last one and log what moved: market top 10, team stack, newer releases."""
    st = stack_report()
    snap = {"at": now_iso(),
            "world": {w["model"].split(":")[0]: {"rank": w["rank"], "name": w["name"], "we_use": w["we_use"]} for w in st["world"]},
            "team": {r["model"]: round(r["usd"], 2) for r in st["rows"][:10]},
            "newer": {r["model"]: r["newer"]["model"] for r in st["rows"] if r.get("newer")}}
    prev = read_json(CACHE / "market_snapshot.json", None)
    write_json(CACHE / "market_snapshot.json", snap)
    if not prev:
        return {"events": 0, "note": "first snapshot"}
    ev = []
    for mid, w in snap["world"].items():
        if mid not in prev["world"]:
            ev.append({"type": "market_new", "model": mid, "text": f"{w['name']} entered the world top 10 at #{w['rank']}" + ("" if w["we_use"] else "; we don't use it")})
        elif prev["world"][mid]["rank"] - w["rank"] >= 2:
            ev.append({"type": "market_up", "model": mid, "text": f"{w['name']} climbed to #{w['rank']} worldwide (was #{prev['world'][mid]['rank']})"})
    for mid, w in prev["world"].items():
        if mid not in snap["world"]:
            ev.append({"type": "market_out", "model": mid, "text": f"{w['name']} dropped out of the world top 10" + (" (we still use it)" if w["we_use"] else "")})
    for mid in snap["team"]:
        if mid not in prev["team"]:
            ev.append({"type": "team_new", "model": mid, "text": f"{short_id(mid)} is now one of the team's 10 biggest models (${snap['team'][mid]} in 30 days)"})
    for mid, nid in snap["newer"].items():
        if prev["newer"].get(mid) != nid:
            ev.append({"type": "newer", "model": mid, "text": f"A newer version of {short_id(mid)} is out: {short_id(nid)}"})
    with LOCK, open(DATA / "market_changes.jsonl", "a") as f:
        for e in ev:
            f.write(json.dumps({"at": snap["at"], **e}) + "\n")
    return {"events": len(ev)}


# ------------------------------------------------------------------ hot topics: what is worth testing right now
MAJOR_LABS = {"openai", "anthropic", "google", "deepseek", "x-ai", "z-ai", "qwen", "moonshotai", "xiaomi", "minimax",
              "meta", "meta-llama", "mistralai", "tencent", "liquid", "nvidia", "amazon", "thinkingmachines", "stepfun"}
HOT_CHECK_SECONDS = 30 * 60


def refresh_catalog_only():
    """Cheap, free check for new releases between the 6-hourly full refreshes."""
    try:
        cat = http_json(f"{OR}/models", timeout=60)["data"]
    except Exception as e:
        return {"error": str(e)[:200]}
    old = read_json(CACHE / "catalog.json", {})
    models = old.get("models", {})
    added = 0
    for m in cat:
        if m["id"] in models:
            continue
        p, a = m.get("pricing") or {}, m.get("architecture") or {}
        f = lambda v: round(float(v) * 1e6, 4) if v not in (None, "") else None
        models[m["id"]] = {"id": m["id"], "name": m.get("name") or m["id"], "description": (m.get("description") or "")[:900],
                           "in_per_m": f(p.get("prompt")), "out_per_m": f(p.get("completion")), "context": m.get("context_length"),
                           "input": a.get("input_modalities") or [], "output": a.get("output_modalities") or [], "created": m.get("created"),
                           "hugging_face_id": m.get("hugging_face_id") or None}
        added += 1
    write_json(CACHE / "catalog.json", {**old, "models": models, "hot_checked": now_iso()})
    return {"added": added}


def hot_checker():
    # first check right away if the world data is older than the interval (a restart shouldn't leave it stale)
    lb = read_json(CACHE / "world_rankings.json", {})
    try:
        age = time.time() - (CACHE / "world_rankings.json").stat().st_mtime
    except OSError:
        age = 1e9
    first = 5 if age > HOT_CHECK_SECONDS else HOT_CHECK_SECONDS - age
    time.sleep(first)
    while True:
        refresh_catalog_only()
        try:   # the world ranking is live too: re-read it every 30 minutes and keep the history
            refresh_rankings(); record_world_history()
        except Exception as e:
            print("rankings check failed:", e)
        try:   # video generation ranking + per-second prices
            refresh_video()
        except Exception as e:
            print("video ranking check failed:", e)
        try:   # provider prices for every model we pay for: live, every 30 minutes
            refresh_endpoints()
        except Exception as e:
            print("provider price check failed:", e)
        time.sleep(HOT_CHECK_SECONDS)


def hot_view():
    cat_all = read_json(CACHE / "catalog.json", {})
    cat = cat_all.get("models", {})
    used = read_json(CACHE / "usage.json", {}).get("models", {})
    bench = benchmark()["lanes"]
    tested = {m["model"] for L in bench.values() for m in L["models"]}
    now = time.time()
    H = {}

    def add(mid, score, kind, text):
        mid = mid.split(":")[0]
        if mid in tested or mid not in cat or "text" not in (cat[mid].get("output") or ["text"]):
            return
        h = H.setdefault(mid, {"model": mid, "name": cat[mid]["name"].split(": ")[-1], "score": 0, "reasons": [],
                               "in_per_m": cat[mid].get("in_per_m"), "out_per_m": cat[mid].get("out_per_m"),
                               "created": cat[mid].get("created"), "we_use": mid in used,
                               "input": cat[mid].get("input") or ["text"], "open": bool(cat[mid].get("hugging_face_id"))})
        h["score"] += score
        h["reasons"].append({"kind": kind, "text": text})

    # 1. brand-new releases from major labs
    for mid, c in cat.items():
        if ":" in mid or not c.get("created") or mid.split("/")[0] not in MAJOR_LABS:
            continue
        days = (now - c["created"]) / 86400
        if 0 <= days <= 14 and (c.get("in_per_m") or 0) >= 0:
            add(mid, 60 - 3 * days, "new", f"Released {int(days)} day{'s' if int(days) != 1 else ''} ago by {mid.split('/')[0]}" if days >= 1 else f"Released today by {mid.split('/')[0]}")
    # 2. the world's most-used models, especially rising ones
    for w in read_json(CACHE / "world_rankings.json", {}).get("models", []):
        ch = w.get("change") or ""
        rise = int(ch.strip("%+")) if re.fullmatch(r"\+\d+%", ch) else 0
        add(w["model"], 25 + (11 - w["rank"]) * 2 + min(rise, 100) / 2, "rising" if rise >= 10 or ch == "new" else "market",
            f"World #{w['rank']} on OpenRouter" + (f", up {rise}% this week" if rise else " (new this week)" if ch == "new" else ""))
    # 3. newer versions of models we pay for
    for r in stack_report()["rows"]:
        if r.get("newer"):
            add(r["newer"]["model"], 35 + min(r["usd"], 50) / 2, "newer", f"Newer version of {short_id(r['model'])}, which we spend ${r['usd']:.2f}/month on")
    # 4. leadership watchlist and explicit requests
    for w in read_json(DATA / "watchlist.json", []):
        add(w["model"], 50, "watch", f"On {w['by']}'s watchlist")
    for q in read_json(DATA / "benchmark_queue.json", []):
        if q.get("kind", "model") == "model":
            add(q["model"], 20, "asked", f"Asked for by {q.get('by') or 'someone'}")
    # 5. models the team really uses with no results
    for mid, u in used.items():
        if u.get("usd", 0) >= 0.05 or u.get("requests", 0) >= 50:
            add(mid, 10 + min(u.get("usd", 0) * 20, 30), "team", f"Team uses it: {u['requests']:,} requests, ${u['usd']:.2f} in 30 days")
    hot = sorted(H.values(), key=lambda h: -h["score"])
    return {"checked": cat_all.get("hot_checked") or cat_all.get("at"), "models": hot[:24]}


def bench_stats():
    """Headline counters for the hero: how much testing stands behind the numbers."""
    calls = spent = 0
    models, tasks = set(), set()
    for f in (BENCH / "results" / "runlog.jsonl", BENCH / "results" / "jev" / "runlog.jsonl", BENCH / "results" / "vision" / "runlog.jsonl"):
        try:
            for line in open(f):
                r = json.loads(line)
                if r.get("error") or str(r.get("status", "ok")).startswith("ERR"):
                    continue
                calls += 1
                spent += r.get("cost_usd") or r.get("cost") or 0
                mm = r.get("model") or r.get("method", "")
                models.add(mm.split("@")[0].replace("dm:", "").replace("llm:", ""))
                tasks.add(r.get("task") or r.get("record"))
        except FileNotFoundError:
            pass
    models.discard("rule"); models.discard("jev"); models.discard("")
    return {"calls": calls, "models": len(models), "tasks": len(tasks), "spent": round(spent, 2)}


def vision_view():
    """Vision benchmark for the data team: scores per model and job, plus the test documents."""
    out, log = BENCH / "results" / "vision" / "scores.json", BENCH / "results" / "vision" / "runlog.jsonl"
    if log.exists() and (not out.exists() or log.stat().st_mtime > out.stat().st_mtime):   # live while a run is going
        subprocess.run([sys.executable, str(BENCH / "vision" / "vbench.py"), "report"], cwd=BENCH, capture_output=True, timeout=60)
    sc = read_json(out, {})
    sc["running"] = log.exists() and time.time() - log.stat().st_mtime < 120
    pack = read_json(BENCH / "vision" / "tasks.json", {})
    tasks = [{k: t[k] for k in ("id", "job", "level", "image", "prompt")} for t in pack.get("tasks", [])]
    return {**sc, "tasks": tasks, "jobs": pack.get("jobs", {}), "pick_history": vision_pick(sc)}


def tokens_num(v):
    m = re.match(r"([\d.]+)\s*([KMBT]?)", str(v or ""))
    return float(m.group(1)) * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9, "T": 1e12}[m.group(2)] if m else 0.0


def pct_num(v):
    m = re.match(r"([+-]?\d+)%", str(v or ""))
    return int(m.group(1)) if m else None


def record_world_history():
    """Keep every distinct world top-10 we see, so rank movement can be shown over time."""
    w = read_json(CACHE / "world_rankings.json", {})
    snap = [[r["rank"], r["model"], r.get("requests"), r.get("change")] for r in w.get("models", [])]
    if not snap:
        return
    hist = jsonl_rows("world_history.jsonl")
    if hist and hist[-1].get("top") == snap:
        return
    with open(DATA / "world_history.jsonl", "a") as f:
        f.write(json.dumps({"at": now_iso(), "week": w.get("week"), "top": snap}) + "\n")


def market_actions():
    """Latest state per model: switch requested / done, or on the watchlist."""
    st = {}
    for r in jsonl_rows("market_actions.jsonl"):
        if r["action"] == "cancel":
            st.pop(r["model"], None)
        else:
            st[r["model"]] = r
    return st


def market_view():
    """Us vs the world: our 30-day spend next to the world's weekly usage, with waste and missed trends."""
    S = stack_report()
    rows, world = S.get("rows", []), S.get("world", [])
    wtot = sum(tokens_num(w.get("requests")) for w in world) or 1
    spend = sum(r["usd"] for r in rows) or 1
    hist = jsonl_rows("world_history.jsonl")
    prev = {m: rk for rk, m, *_ in (hist[-2]["top"] if len(hist) >= 2 else [])}
    trail = {}
    for h in hist[-12:]:
        for rk, m, *_ in h["top"]:
            trail.setdefault(m, []).append(rk)
    base = lambda m: re.sub(r"-\d{4}$", "", m.split(":")[0])
    ours = {r["model"]: r for r in rows}
    items = {}
    for w in world:
        r = ours.get(w["model"]) or ours.get(base(w["model"]))
        key = r["model"] if r else w["model"]
        items[key] = {"model": key, "world_name": w["name"], "world_rank": w["rank"], "world_share": tokens_num(w.get("requests")) / wtot,
                      "world_tokens": w.get("requests"), "change": pct_num(w.get("change")), "prev_rank": prev.get(w["model"]),
                      "trail": trail.get(w["model"], []), "tested": w.get("tested"), "passes": len(w.get("passes") or []),
                      "in_per_m": (w.get("catalog") or {}).get("in_per_m"), "out_per_m": (w.get("catalog") or {}).get("out_per_m")}
    for r in [r for r in sorted(rows, key=lambda r: -r["usd"]) ][:6] + [r for r in rows if r["model"] in items]:
        it = items.setdefault(r["model"], {"model": r["model"], "world_rank": None, "world_share": 0, "change": None})
        it.update({"usd": round(r["usd"], 2), "our_share": r["usd"] / spend, "verdict": r.get("verdict"),
                   "save_month": (r.get("cheaper") or {}).get("save_month"), "cheaper": (r.get("cheaper") or {}).get("model"),
                   "fails": len(r.get("fails") or []), "newer": (r.get("newer") or {}).get("model") if isinstance(r.get("newer"), dict) else r.get("newer")})
    for it in items.values():
        it.setdefault("usd", 0); it.setdefault("our_share", 0)
        ch, mine = it.get("change"), it["usd"] > 0
        if mine and ((it.get("save_month") or 0) >= 1 or (ch is not None and ch <= -15)):
            it["flag"] = "waste"
        elif not mine and ((ch is not None and ch >= 5) or (it.get("prev_rank") and it["prev_rank"] > it["world_rank"])):
            it["flag"] = "missing"
        elif mine and it["world_rank"]:
            it["flag"] = "aligned"
        else:
            it["flag"] = "ours" if mine else "world"
    lst = sorted(items.values(), key=lambda x: (x["world_rank"] or 99, -x["usd"]))
    aligned = sum(x["usd"] for x in lst if x["usd"] and x["world_rank"])
    waste = [x for x in lst if x["flag"] == "waste"]
    return {"checked_at": read_json(CACHE / "world_rankings.json", {}).get("at"), "week": S.get("world_week"),
            "source": S.get("world_source"), "spend": round(spend, 2), "rows": lst, "snapshots": len(hist),
            "aligned_share": aligned / spend, "waste_usd": round(sum(x.get("save_month") or 0 for x in waste), 2),
            "waste_spend": round(sum(x["usd"] for x in waste), 2),
            "missing": [x["model"] for x in lst if x["flag"] == "missing"],
            "summary": S.get("summary", {}), "changes": jsonl_rows("market_changes.jsonl")[-12:][::-1], "actions": market_actions(),
            "history": [{"at": h["at"], "week": h.get("week"), "top": h["top"]} for h in hist[-8:]]}


def watch_view():
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    used = read_json(CACHE / "usage.json", {}).get("models", {})
    front = {r["model"]: r for r in read_json(DATA / "frontier.json", {}).get("models", [])}
    bench = benchmark()["lanes"]
    queue = {q["model"] for q in read_json(DATA / "benchmark_queue.json", [])}

    def card(mid):
        c = cat.get(mid, {})
        return {"model": mid, "name": c.get("name", mid).split(": ")[-1], "in_per_m": c.get("in_per_m"), "out_per_m": c.get("out_per_m"),
                "context": c.get("context"), "input": c.get("input", []), "created": c.get("created"), "external": front.get(mid),
                "usage": used.get(mid), "tested": any(m["model"] == mid for L in bench.values() for m in L["models"]),
                "passes": [L["lane"] for L in bench.values() for m in L["models"] if m["model"] == mid and m["passed"]],
                "queued": mid in queue, "quant": quant_summary(mid)}
    watch = [{**w, "a": card(w["model"]), "b": card(w["compare"]) if w.get("compare") else None} for w in read_json(DATA / "watchlist.json", [])]
    # quantized options for the models the team spends most on
    quant, qb = [], quant_bench()
    for mid, u in sorted(used.items(), key=lambda kv: -kv[1].get("usd", 0)):
        q = quant_summary(mid)
        # open-weight models only: closed models (OpenAI, Anthropic, Google) cost the same list price at every host
        if q and q["providers"] >= 2 and any(g in q["mix"] for g in ("4-bit", "6-8-bit", "16-bit")):
            quant.append({"model": mid, "usd": u.get("usd", 0), "requests": u.get("requests", 0), **q, "bench": qb.get(mid),
                          "routes": quant_routes(mid, u, qb.get(mid))})
    return {"watch": watch, "quant": [x for x in quant if x.get("routes")], "endpoints_at": read_json(CACHE / "endpoints.json", {}).get("at")}


def stack_report():
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    world = read_json(CACHE / "world_rankings.json", {})
    models = models_view()
    bench = benchmark()["lanes"]
    text_lanes = [k for k in bench if k != "DESIGN"]
    # mean measured cost per task over a set of lanes, per benchmarked candidate
    cost = {}
    for L in bench.values():
        for m in L["models"]:
            cost.setdefault(m["model"], {})[L["lane"]] = (m["usd_per_task"], m["passed"], m["reference"])
    world_rank = {}
    for r in world.get("models", []):
        world_rank.setdefault(re.sub(r"-\d{4}$", "", r["model"].split(":")[0]), r)
    fam_index = {}
    for cid, c in cat.items():
        if ":" in cid:
            continue  # ":batch", ":free" etc. are billing variants, not newer models
        prov, fam, ver = family_key(cid)
        if ver is not None:
            fam_index.setdefault((prov, fam), []).append((ver, c.get("created") or 0, cid))
    now = time.time()
    rows = []
    used = [m for m in models if m["usage"] and m["usage"]["usd"] >= TRIED_MAX_USD and m["status"] in ("tested", "needs")]
    total = sum(m["usage"]["usd"] for m in models if m["usage"]) or 1
    for m in used:
        mid, usd = m["id"], m["usage"]["usd"]
        c = cat.get(mid) or cat.get(re.sub(r"-\d{4}$", "", mid)) or {}
        created = c.get("created")
        row = {"model": mid, "usd": usd, "share": usd / total, "requests": m["usage"]["requests"],
               "age_days": int((now - created) / 86400) if created else None,
               "best_for": m["best_for"], "passes": m["passes"], "fails": [f["lane"] for f in m["fails"]],
               "benchmarked": m["benchmarked"], "world": world_rank.get(re.sub(r"-\d{4}$", "", mid))}
        # newer version in the same family, released later
        prov, fam, ver = family_key(mid)
        newer = [x for x in fam_index.get((prov, fam), []) if ver is not None and x[0] > ver and x[1] > (created or 0)]
        if newer:
            v, cr, nid = max(newer)
            row["newer"] = {"model": nid, "age_days": int((now - cr) / 86400) if cr else None, "tested": nid in cost,
                            "passes": [l for l, (_, ok, _) in cost.get(nid, {}).items() if ok]}
        # cheapest benchmarked model that passed every job this one passed, for less
        own = cost.get(mid, {})
        need = [l for l in text_lanes if own.get(l, (0, False, False))[1]]
        avg_in = m["usage"].get("avg_in_tokens") or 0
        if need:
            mine = statistics.mean(own[l][0] for l in need)
            best = None
            for cid, cl in cost.items():
                if cid == mid or any(v[2] for v in cl.values()):
                    continue
                ctx = (cat.get(cid) or {}).get("context") or 0
                if ctx and ctx < 2 * avg_in:
                    continue  # can't read the team's real request size with room to spare
                if all(cl.get(l, (0, False))[1] for l in need):
                    theirs = statistics.mean(cl[l][0] for l in need)
                    if theirs < mine and (best is None or theirs < best[1]):
                        best = (cid, theirs)
            row["own_cost_per_1k"] = round(mine * 1000, 4)
            if best and mine / best[1] >= 1.5:
                row["cheaper"] = {"model": best[0], "cost_per_1k": round(best[1] * 1000, 4), "times": round(mine / best[1], 1),
                                  "jobs": need, "save_month": round(usd * (1 - best[1] / mine), 2)}
        # verdict: code decides, from the evidence above
        if not m["benchmarked"]:
            row["verdict"], row["why"] = "test", "The team pays for it but we have no test results."
        elif row.get("cheaper") and not row["best_for"]:
            ch = row["cheaper"]
            row["verdict"] = "switch"
            row["why"] = f"{short_id(ch['model'])} passed every job this one passed, about {ch['times']}× cheaper per task. Try it on real work before switching."
        elif row.get("newer") and not row["best_for"]:
            row["verdict"], row["why"] = "upgrade", f"A newer version, {short_id(row['newer']['model'])}, is out."
        elif row["best_for"]:
            row["verdict"] = "keep"
            row["why"] = "Best value in our tests for " + ", ".join(LANES[l]["label"] for l in row["best_for"]) + "."
        elif row.get("cheaper"):
            row["verdict"], row["why"] = "switch", "A cheaper model passed the same jobs."
        else:
            row["verdict"], row["why"] = "keep", "No cheaper model passed the same jobs in our tests."
        rows.append(row)
    ours = {re.sub(r"-\d{4}$", "", m["id"]) for m in models if m["usage"]} | {m["id"] for m in models if m["usage"]}
    tested_ids = {mm["model"] for L in bench.values() for mm in L["models"]}
    world_rows = []
    for r in world.get("models", []):
        base = r["model"].split(":")[0]
        world_rows.append({**r, "we_use": base in ours or re.sub(r"-\d{4}$", "", base) in ours,
                           "tested": base in tested_ids,
                           "passes": [l for l, (_, ok, _) in cost.get(base, {}).items() if ok],
                           "catalog": {k: (cat.get(base) or cat.get(re.sub(r"-\d{4}$", "", base)) or {}).get(k)
                                       for k in ("description", "in_per_m", "out_per_m", "context", "created", "input")}})
    save = sum(r.get("cheaper", {}).get("save_month", 0) for r in rows if r["verdict"] == "switch")
    return {"rows": rows, "world": world_rows, "world_week": world.get("week"), "world_source": world.get("source"),
            "summary": {"models": len(rows), "spend": round(sum(r["usd"] for r in rows), 2),
                        "switch": sum(r["verdict"] == "switch" for r in rows),
                        "switch_usd": round(sum(r["usd"] for r in rows if r["verdict"] == "switch"), 2),
                        "save_month": round(save, 2),
                        "outdated": sum(bool(r.get("newer")) for r in rows),
                        "outdated_usd": round(sum(r["usd"] for r in rows if r.get("newer")), 2),
                        "untested": sum(r["verdict"] == "test" for r in rows),
                        "world_missing": sum(not w["we_use"] for w in world_rows)}}


def short_id(mid):
    return mid.split("/")[-1]


# ------------------------------------------------------------------ merged views
# A model the team only tried (a quick comparison sweep), not one it relies on.
TRIED_MAX_REQUESTS, TRIED_MAX_USD = 50, 0.05


def bench_status(mid, c, u, benchmarked):
    """Why a model does or doesn't have benchmark results, so the page doesn't call every gap a problem."""
    if benchmarked:
        return "tested"
    if mid.startswith("typesafe/jev"):
        return "na_decision"      # decision model: benchmarked separately on the Jev tab
    if "embedding" in mid:
        return "na_embedding"     # returns vectors, not answers
    out = c.get("output") or []
    if out and "text" not in out:
        return "na_media"         # image / audio output: needs its own test
    if not c:
        return "unlisted"         # no longer in OpenRouter's public catalogue
    if u and (u["requests"] >= TRIED_MAX_REQUESTS or u["usd"] >= TRIED_MAX_USD):
        return "needs"
    return "tried"


def videos_all():
    """{model: [ {url, title, channel, status: suggested|checked, ...} ]}. Older files held one dict per model."""
    v = read_json(DATA / "videos.json", {})
    return {k: (x if isinstance(x, list) else [{**x, "status": "checked"}]) for k, x in v.items()}


def models_view():
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    use = read_json(CACHE / "usage.json", {})
    used = use.get("models", {})
    bench = benchmark()["lanes"]
    videos = videos_all()
    dscores = decision_scores()
    fb = feedback_rows()
    queue = read_json(DATA / "benchmark_queue.json", [])
    ids = set(used) | {m["model"] for L in bench.values() for m in L["models"]}
    today = datetime.now(timezone.utc).date()
    out = []
    for mid in ids:
        c = cat.get(mid) or cat.get(re.sub(r"-\d{4}$", "", mid)) or {}
        lanes_best = [L["lane"] for L in bench.values() if L["best"] == mid]
        lanes_pass = [L["lane"] for L in bench.values() for m in L["models"] if m["model"] == mid and m["passed"]]
        lanes_fail = [{"lane": L["lane"], "tiers": m["failed"]} for L in bench.values() for m in L["models"]
                      if m["model"] == mid and not m["passed"]]
        u = used.get(mid)
        first = (u or {}).get("first_seen")
        is_new = bool(first) and (today - datetime.strptime(first, "%Y-%m-%d").date()).days <= 7
        benchmarked = any(m["model"] == mid for L in bench.values() for m in L["models"])
        mf = [r for r in fb if r["model"] == mid]
        out.append({"id": mid, "name": c.get("name", mid), "provider": mid.split("/")[0],
                    "in_per_m": c.get("in_per_m"), "out_per_m": c.get("out_per_m"), "context": c.get("context"),
                    "input": c.get("input", []), "output": c.get("output", []), "description": c.get("description", ""),
                    "usage": u, "benchmarked": benchmarked, "reference": mid in REFERENCES,
                    "status": "na_media" if mid.startswith("fish-audio/") and not benchmarked else bench_status(mid, c, u, benchmarked),
                    "best_for": lanes_best, "passes": lanes_pass, "fails": lanes_fail, "new": is_new,
                    "videos": videos.get(mid, []), "decision": dscores.get(mid), "queued": mid in [q["model"] for q in queue],
                    "feedback": {"count": len(mf), "avg": round(statistics.mean(r["rating"] for r in mf), 2) if mf else None}})
    out.sort(key=lambda m: (-(m["usage"] or {}).get("usd", 0), m["id"]))
    return out


def jsonl_rows(name):
    f = DATA / name
    if not f.exists():
        return []
    rows = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
    for r in rows:  # older rows had no id
        if "id" not in r:   # only derive an id when it's missing; tolerate null model/at (blocked or empty answers)
            r["id"] = re.sub(r"\W", "", str(r.get("at") or "")) + "-" + re.sub(r"\W", "", str(r.get("model") or ""))[:20]
    return rows


def jsonl_delete(name, ids=None, everything=False):
    with LOCK:
        rows = jsonl_rows(name)
        keep = [] if everything else [r for r in rows if r["id"] not in set(ids or [])]
        (DATA / name).write_text("".join(json.dumps(r) + "\n" for r in keep))
        return len(rows) - len(keep)


def feedback_rows():
    return jsonl_rows("feedback.jsonl")


# ------------------------------------------------------------------ advisor
def all_rounders(bench):
    """Candidates that passed every text job in every run, cheapest first (by mean cost per task)."""
    text = [L for k, L in bench.items() if k != "DESIGN"]
    scores = {}
    for L in text:
        for m in L["models"]:
            if not m["reference"]:
                scores.setdefault(m["model"], []).append((m["passed"], m["usd_per_task"]))
    ok = [(statistics.mean(c for _, c in v), mid) for mid, v in scores.items() if len(v) == len(text) and all(p for p, _ in v)]
    return [mid for _, mid in sorted(ok)]


def watch_outs(bench, model):
    out = []
    for L in bench.values():
        for m in L["models"]:
            if m["model"] == model and not m["passed"]:
                out.append(f"Failed the {L['label']} test (level {', '.join(m['failed'])}).")
            if m["model"] == model and m["empty"]:
                out.append(f"Returned {m['empty']} empty answer(s) in {L['label']}: it spent its whole budget thinking.")
    return out


def advise(task, volume, use_jev):
    task = (task or "").strip()[:2000]
    if len(task) < 8:
        return {"error": "Describe the task in a sentence or two."}
    blocked = [msg for pat, msg in BLOCK_IF_PRESENT if re.search(pat, task)]
    if blocked:  # real sensitive data was pasted: nothing leaves this machine
        return {"blocked": True, "warnings": blocked}
    cautions = [msg for pat, msg in CAUTIONS if re.search(pat, task)]
    bench = benchmark()["lanes"]
    options = "\n".join(f"- {k}: {v['about']}" for k, v in LANES.items())
    prompt = ("You help staff at a B2B data company (business contacts, company data, and healthcare provider data such as "
              "doctors, hospitals, NPI numbers and claims) pick an AI model. Talking about healthcare business data is normal.\n"
              f"Match the task to the closest tested job:\n{options}\n- OTHER: none of these is close.\n\n"
              f'Task: """{task}"""\n\n'
              'Output only JSON: {"choice": "<job id>", "confidence": <0 to 1>, "second": "<job id or null>", '
              '"reason": "<one short sentence>", "starter_prompt": "<a reusable prompt template for this task, under 70 words, '
              'asking for JSON output where that fits>", "tips": "<one practical tip for doing this task with an AI model>"}')
    k = key_from(TEST_KEY_FILE, "OPENROUTER_API_KEY")
    if not k:
        return {"error": "No testing key found, so the advisor can't run."}
    t0 = time.time()
    # Jev makes the decision; the chat model writes the starter prompt. They run at the same time.
    res = {}

    def run_chat():
        try:
            res["chat"] = chat_json(k, prompt)
        except Exception as e:
            res["chat_error"] = str(e)[:150]

    def run_jev():
        try:
            res["jev"] = jev_route(k, task)
        except Exception as e:
            res["jev"] = {"error": str(e)[:160]}

    threads = [threading.Thread(target=run_chat)] + ([threading.Thread(target=run_jev)] if use_jev else [])
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    jev = res.get("jev")
    if "chat" not in res and not (jev and "choice" in jev):
        return {"error": f"The advisor call failed: {res.get('chat_error', 'no answer')}"}
    parsed, used_model, cost = res.get("chat") or ({}, None, 0)
    chat_choice = str(parsed.get("choice") or "").upper() or None
    try:
        chat_conf = max(0.0, min(1.0, float(parsed.get("confidence") or 0)))
    except (TypeError, ValueError):
        chat_conf = 0.0
    d = route_decision(jev, chat_choice, chat_conf)
    vol = max(0, int(volume or 0))
    recs = [r for r in (lane_rec(bench, j, vol) for j in d["jobs"]) if r]
    if d["tier"] == "untested":
        g = general_rec(bench, vol, "Not one of our tested jobs, so this is the cheapest model that passed all 7 text jobs in every run. Try it on a few real examples first.")
        recs = [g] if g else []
    elif d["tier"] == "review":
        g = general_rec(bench, vol, "Only if you need to start now: the cheapest model that passed all 7 text jobs. Better: say more about the task, or pick the job below.")
        recs = [g] if g else []
    if jev and "choice" in jev:
        cost = (cost or 0) + (jev.get("cost") or 0)
        jev["chat_choice"] = chat_choice
    conf = jev["confidence"] if jev and "choice" in jev else chat_conf
    choice = d["jobs"][0] if d["jobs"] else ("OTHER" if d["tier"] == "untested" else "REVIEW")
    label = (" + ".join(LANES[j]["label"] for j in d["jobs"]) if d["jobs"] else
             "Not a tested job" if d["tier"] == "untested" else "Needs a person to decide")
    return {"choice": choice, "jobs": d["jobs"], "tier": d["tier"], "router": d["router"], "decision_why": d["why"],
            "label": label, "confidence": round(conf, 2),
            "second": d["second"], "second_label": LANES.get(d["second"], {}).get("label") if d["second"] else None,
            "reason": str(parsed.get("reason") or "")[:300],
            "recommendation": recs[0] if recs else None, "recommendations": recs,
            "monthly_total_usd": round(sum(r["monthly_usd"] or 0 for r in recs), 2) if recs else None,
            "cautions": cautions, "chat_choice": chat_choice,
            "starter_prompt": str(parsed.get("starter_prompt") or "")[:700], "tips": str(parsed.get("tips") or "")[:300],
            "advisor_model": (f"{JEV_MODEL} (decision) + {used_model} (prompt)" if jev and "choice" in jev else used_model or "none"),
            "advisor_cost_usd": cost, "jev": jev, "seconds": round(time.time() - t0, 1),
            "jobs_all": {k: v["label"] for k, v in LANES.items()}}


def chat_json(key, prompt):
    """Ask the chat advisor for JSON. Thinking tokens share the budget, so allow plenty and retry once if cut off."""
    for max_tokens in (2500, 5000):
        r = http_json(f"{OR}/chat/completions", key, {"model": ADVISOR_MODEL, "temperature": 0, "max_tokens": max_tokens,
                                                      "messages": [{"role": "user", "content": prompt}],
                                                      "usage": {"include": True}}, timeout=120)
        ch = (r.get("choices") or [{}])[0]
        text = (ch.get("message") or {}).get("content") or ""
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            try:
                return json.loads(m.group(0), strict=False), r.get("model") or ADVISOR_MODEL, (r.get("usage") or {}).get("cost")
            except json.JSONDecodeError:
                pass
    raise ValueError("the advisor's answer was cut off or wasn't valid JSON")


def dm_identity(r, asked):
    """Proof of who answered: OpenRouter's reply names the model and provider actually used.
    Anything other than the model we asked for is an error, never shown as that model's answer."""
    got = str(r.get("model") or "")
    base = asked.split(":")[0]
    if not got.startswith(base):
        raise ValueError(f"ID mismatch: asked {asked}, answered by {got or 'unknown'}")
    return {"model": got, "provider": r.get("provider"), "gen_id": r.get("id")}


def jev_route(key, task):
    """Jev answers one bounded decision: which tested job is this task? Fixed options, an explicit REVIEW option,
    and a separate yes/no question for "needs two jobs" so a second intent is never silently dropped."""
    criteria = {k: v["about"] for k, v in LANES.items()}
    criteria["OTHER"] = "A clear task, but none of these jobs is close to it."
    criteria["REVIEW"] = "Too vague to place, or it clearly needs two or more of these jobs."
    t0 = time.time()
    r = http_json(OR_SITE + "/api/alpha/decisions", key, {
        "model": JEV_MODEL,
        "state": {"company": "B2B data company: business contacts, company data, healthcare provider data (doctors, hospitals, NPI, claims)",
                  "task": task},
        "questions": {
            "job": {"type": "choice", "instructions": "Which tested job is closest to this task?", "criteria": criteria},
            "multi": {"type": "noul", "instructions": "Does this task clearly need two or more different jobs from the list "
                                                      "(for example, collecting data and then writing emails)?"}}},
        timeout=60)
    who = dm_identity(r, JEV_MODEL)
    ans = r.get("answers") or {}
    a = ans.get("job") if isinstance(ans, dict) else next((x for x in ans if x.get("key") == "job" or x.get("type") == "choice"), None)
    if not a or a.get("type") == "refusal" or not a.get("choice"):
        raise ValueError("Jev declined to answer")
    mu = ans.get("multi") if isinstance(ans, dict) else None
    multi = float(mu["noul"]) if mu and mu.get("type") == "noul" and mu.get("noul") is not None else None
    return {"choice": a["choice"].upper(), "confidence": float(a.get("confidence") or 0),
            "probabilities": {k.upper(): round(float(v), 3) for k, v in (a.get("probabilities") or {}).items()},
            "multi": multi, "cost": (r.get("usage") or {}).get("cost"), "model": who["model"], "provider": who["provider"],
            "gen_id": who["gen_id"], "asked": JEV_MODEL, "seconds": round(time.time() - t0, 2)}


# Review policy for routing. Tiers are the workshop's illustrative ones, not calibrated for our tasks.
# Code decides what happens; Jev's confidence only says how concentrated its answer was.
ROUTE_POLICY = {"confident": 0.9, "check": 0.6, "multi": 0.5, "split_share": 0.2, "second_share": 0.15}


def route_decision(jev, chat_choice, chat_conf):
    """Turn Jev's answer (or the chat model's, if Jev failed) into a tier + the job(s) to recommend for."""
    P = ROUTE_POLICY
    if jev and "choice" in jev:
        probs = jev["probabilities"]
        lanes = sorted([(k, v) for k, v in probs.items() if k in LANES], key=lambda kv: -kv[1])
        top, conf = jev["choice"], jev["confidence"]
        if (jev.get("multi") or 0) >= P["multi"] and len(lanes) > 1 and lanes[0][1] >= P["split_share"] and lanes[1][1] >= P["split_share"]:
            d = {"tier": "split", "jobs": [lanes[0][0], lanes[1][0]], "why": "Jev says this task needs two tested jobs, so each step gets its own model."}
        elif top == "REVIEW" or conf < P["check"]:
            d = {"tier": "review", "jobs": [], "why": "Jev wasn't sure which job this is, so a person should decide. Add detail and ask again, or pick the job yourself."}
        elif top == "OTHER":
            d = {"tier": "untested", "jobs": [], "why": "Jev is fairly sure this isn't one of the jobs we've tested."}
        elif conf >= P["confident"]:
            d = {"tier": "confident", "jobs": [top], "why": f"Jev is {round(conf * 100)}% sure this is the {LANES[top]['label']} job."}
        else:
            d = {"tier": "check", "jobs": [top], "why": f"Jev leans to {LANES[top]['label']} ({round(conf * 100)}%). Check the job matches before relying on it."}
        second = next((k for k, v in lanes if k not in d["jobs"] and v >= P["second_share"]), None)
        if chat_choice and chat_choice in LANES and d["tier"] == "confident" and chat_choice != top:
            d.update(tier="check", why=d["why"] + f" The second model read it as {LANES[chat_choice]['label']}, so check which fits.")
        d["second"] = second
        d["router"] = "jev"
        return d
    # No Jev answer: fall back to the chat model. Its self-reported confidence isn't calibrated, so never "confident".
    if chat_choice in LANES and chat_conf >= P["check"]:
        return {"tier": "check", "jobs": [chat_choice], "second": None, "router": "chat",
                "why": f"Matched to {LANES[chat_choice]['label']} by an ordinary model (no confidence signal). Check it fits."}
    if chat_choice == "OTHER" and chat_conf >= P["check"]:
        return {"tier": "untested", "jobs": [], "second": None, "router": "chat", "why": "Not close to any job we've tested."}
    return {"tier": "review", "jobs": [], "second": None, "router": "chat", "why": "Not sure which job this is. Add detail or pick the job yourself."}


def lane_rec(bench, lane_id, vol):
    L = bench.get(lane_id)
    if not L or not L["best"]:
        return None
    best = next(x for x in L["models"] if x["model"] == L["best"])
    return {"job": lane_id, "job_label": L["label"], "model": L["best"], "basis": "tested",
            "why": f"Cheapest model that passed every level of our {L['label']} test in all 3 runs.",
            "runner_up": L["runner_up"], "usd_per_task": best["usd_per_task"],
            "monthly_usd": round(best["usd_per_task"] * vol, 2),
            "opus_monthly_usd": round((L["opus_usd_per_task"] or 0) * vol, 2), "volume": vol,
            "watch_outs": watch_outs(bench, L["best"])}


def general_rec(bench, vol, why):
    general = all_rounders(bench)
    pick = general[0] if general else None
    if not pick:
        return None
    costs = [m["usd_per_task"] for L in bench.values() if L["lane"] != "DESIGN" for m in L["models"] if m["model"] == pick]
    opus = [L["opus_usd_per_task"] for L in bench.values() if L["lane"] != "DESIGN" and L["opus_usd_per_task"]]
    return {"job": None, "job_label": None, "model": pick, "basis": "general", "why": why,
            "runner_up": general[1] if len(general) > 1 else None,
            "usd_per_task": statistics.mean(costs) if costs else None,
            "monthly_usd": round(statistics.mean(costs) * vol, 2) if costs else None,
            "opus_monthly_usd": round(statistics.mean(opus) * vol, 2) if opus else None, "volume": vol,
            "watch_outs": watch_outs(bench, pick)}


# ------------------------------------------------------------------ benchmark runs (from the request queue)
RUN_BUDGET_USD = 1.50


RUNNING = {}      # model -> Popen of the benchmark running now
STOPPED = set()   # models a person stopped mid-run


def stop_benchmarks(only=None):
    """Stop the running benchmark and cancel everything waiting behind it (or just one model). Finished tasks stay saved."""
    stopped = []
    with LOCK:
        q = read_json(DATA / "benchmark_queue.json", [])
        for x in q:
            if x.get("status") == "waiting" and (only is None or x["model"] == only):
                x.update(status="requested"); stopped.append(x["model"])
        write_json(DATA / "benchmark_queue.json", q)
    for mid, proc in list(RUNNING.items()):
        if only is not None and mid != only:
            continue
        STOPPED.add(mid); stopped.append(mid)
        try:
            proc.terminate()
        except Exception:
            pass
    return stopped


def set_queue(model, **fields):
    with LOCK:
        q = read_json(DATA / "benchmark_queue.json", [])
        for x in q:
            if x["model"] == model:
                x.update(fields)
        write_json(DATA / "benchmark_queue.json", q)


def bench_progress(item):
    """Live progress of a running benchmark: calls finished, calls planned, money spent so far."""
    total = None
    try:
        m = re.search(r"^(\d+) calls to make", (CACHE / item.get("log", "")).read_text(), re.M)
        total = int(m.group(1)) if m else None
    except Exception:
        pass
    try:  # the run log stamps local time; the queue stamps UTC
        started = datetime.strptime(item.get("started", ""), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        started = ""
    done = spent = 0
    try:
        for line in open(BENCH / "results" / "runlog.jsonl"):
            if item["model"] in line:
                r = json.loads(line)
                if r.get("model") == item["model"] and r.get("time", "") >= started:
                    done += 1; spent += r.get("cost_usd") or 0
    except Exception:
        pass
    return {"done": done, "total": total, "spent": round(spent, 4)}


def reset_stale_runs():
    with LOCK:
        q = read_json(DATA / "benchmark_queue.json", [])
        for x in q:
            if x.get("status") in ("running", "waiting"):
                x.update(status="failed", result="Interrupted: the hub restarted during the run. Press run again; finished tasks are kept.")
        write_json(DATA / "benchmark_queue.json", q)


def run_benchmark(model):
    """Runs the frozen task pack on one model (3 runs, budget cap), then rebuilds the scores the hub reads."""
    log = CACHE / f"bench_{re.sub(r'[^A-Za-z0-9_.-]', '_', model)}.log"
    set_queue(model, status="running", started=now_iso(), log=log.name)
    try:
        with open(log, "w") as f:
            cmd = [sys.executable, str(BENCH / "obench.py"), "run", "--runs", "3", "--models", model,
                   "--budget", str(RUN_BUDGET_USD), "--workers", "6"]
            proc = subprocess.Popen(cmd, cwd=BENCH, stdout=f, stderr=subprocess.STDOUT)
            RUNNING[model] = proc
            try:
                rc = proc.wait(timeout=3600)
            except subprocess.TimeoutExpired:
                proc.kill(); rc = -9
            finally:
                RUNNING.pop(model, None)
            subprocess.run([sys.executable, str(BENCH / "obench.py"), "report"], cwd=BENCH, stdout=subprocess.DEVNULL,
                           stderr=f, timeout=600)
        tail = log.read_text().strip().splitlines()[-3:]
        spent = next((l for l in reversed(tail) if "Spent this session" in l), "")
        lanes = [L["label"] for L in benchmark()["lanes"].values() if any(m["model"] == model for m in L["models"])]
        if model in STOPPED:
            STOPPED.discard(model)
            set_queue(model, status="stopped", finished=now_iso(), partial=True,
                      result=f"Stopped by a person. Finished tasks are kept; press Resume to do the rest. {spent}")
            return
        ok = rc == 0 and lanes
        capped = "BUDGET REACHED" in log.read_text()
        set_queue(model, status="done" if ok else "failed", finished=now_iso(), partial=capped,
                  result=(f"{'Stopped at the spending cap: ' if capped else ''}tested in {len(lanes)} jobs. {spent}" if ok else f"Didn't complete. {' '.join(tail)[:200]}"))
    except Exception as e:
        set_queue(model, status="failed", finished=now_iso(), result=str(e)[:200])


# ------------------------------------------------------------------ Jev: human labels, routing scorecard, failure triage
def jsonl_update(name, row_id, fields):
    with LOCK:
        rows = jsonl_rows(name)
        hit = False
        for r in rows:
            if r["id"] == row_id:
                r.update(fields); hit = True
        (DATA / name).write_text("".join(json.dumps(r) + "\n" for r in rows))
        return hit


def routing_scorecard():
    """Jev's routing judged against the job a person said was right. Metrics are computed here, never by a model."""
    rows = [r for r in jsonl_rows("advice_history.jsonl") if not r.get("blocked") and r.get("result")]
    days = sorted({r["at"][:10] for r in rows})
    labelled = [r for r in rows if r.get("human_jobs")]
    jev_rows = [r for r in labelled if (r["result"].get("jev") or {}).get("choice")]
    out = {"asked": len(rows), "days_active": len(days),
           "per_day": round(len(rows) / len(days), 1) if days else 0,
           "labelled": len(labelled), "jev_labelled": len(jev_rows), "tiers": {}, "high_conf_errors": [],
           "chat": {"correct": 0, "total": 0}, "disagreements": 0}
    secs = []
    for r in jev_rows:
        res, human = r["result"], sorted(r["human_jobs"])
        tier = res.get("tier") or "legacy"
        if tier == "legacy":
            continue
        t = out["tiers"].setdefault(tier, {"correct": 0, "total": 0})
        t["total"] += 1
        given = sorted(res.get("jobs") or (["OTHER"] if tier == "untested" else []))
        ok = tier != "review" and given == human
        t["correct"] += ok
        if tier == "confident" and not ok:
            out["high_conf_errors"].append({"task": r["task"][:140], "said": given, "person": human,
                                            "confidence": res.get("confidence"), "at": r["at"][:10]})
        cc = res.get("chat_choice")
        if cc:
            out["chat"]["total"] += 1
            out["chat"]["correct"] += [cc] == human
            out["disagreements"] += cc != (res["jev"] or {}).get("choice")
        if (res.get("jev") or {}).get("seconds"):
            secs.append(res["jev"]["seconds"])
    auto = out["tiers"].get("confident", {"correct": 0, "total": 0})
    out["auto"] = auto
    out["review"] = out["tiers"].get("review", {}).get("total", 0)
    out["median_s"] = round(statistics.median(secs), 2) if secs else None
    out["p95_s"] = sorted(secs)[min(len(secs) - 1, int(round(0.95 * (len(secs) - 1))))] if secs else None
    return out


JEV_PACK = BENCH / "jev"
TRIAGE_BUCKETS = {
    "semantic_model_error": "The expected label is right under the definitions; the model misread the input.",
    "ambiguous_rubric": "The option definitions overlap here, so more than one answer is reasonable.",
    "questionable_gold_label": "The expected label itself looks wrong under the written definitions.",
    "missing_context": "The input doesn't contain enough information to decide.",
    "review": "None of these clearly fits; a person should look.",
}


def jev_audit():
    """Every Jev call the hub made from Help me choose: who actually answered, through which provider, and failures."""
    rows = [r for r in jsonl_rows("advice_history.jsonl") if (r.get("result") or {}).get("jev")]
    calls = [r["result"]["jev"] for r in rows]
    ok = [j for j in calls if j.get("choice")]
    by_model = collections.Counter(j.get("model") or "not recorded" for j in ok)
    by_provider = collections.Counter(j.get("provider") or "not recorded (calls before 9 Dec)" for j in ok)
    mism = [j for j in calls if "mismatch" in str(j.get("error", "")).lower()]
    not_jev = [j for j in ok if j.get("model") and not str(j["model"]).startswith(JEV_MODEL)]
    last = next((dict(at=r.get("at"), **{k: r["result"]["jev"].get(k) for k in ("model", "provider", "choice", "confidence", "gen_id")})
                 for r in reversed(rows) if r["result"]["jev"].get("choice")), None)
    return {"asked": JEV_MODEL, "calls": len(calls), "answered": len(ok), "failed": len(calls) - len(ok),
            "answered_by": dict(by_model), "providers": dict(by_provider), "id_mismatch": len(mism) + len(not_jev), "last": last}


def jev_view():
    s = read_json(BENCH / "results" / "jev" / "summary.json", {})
    if not s.get("methods"):
        s["rankings"] = read_json(CACHE / "decision_rankings.json", {})
        return s
    pack = read_json(JEV_PACK / "questions.json", {})
    recs = {r["id"]: r for r in pack.get("records", [])}
    gold = {(g["record"], g["question"]): g for g in read_json(JEV_PACK / "goldens.json", [])}
    cases = {}
    for m in s["methods"]:
        for w in m.get("wrong", []):
            c = cases.setdefault(f"{w['record']}|{w['question']}", {
                "record": w["record"], "question": w["question"], "gold": w["gold"],
                "family": (recs.get(w["record"]) or {}).get("family"),
                "input": (recs.get(w["record"]) or {}).get("state"),
                "gold_reason": (gold.get((w["record"], w["question"])) or {}).get("reason") or "",
                "wrong": []})
            c["wrong"].append({"method": m["method"], "pred": w["pred"], "conf": w["conf"], "order": w["order"]})
    n_methods = len([m for m in s["methods"] if m["method"] != "rule"])
    for c in cases.values():
        c["methods_wrong"] = len({w["method"] for w in c["wrong"]})
        c["n_methods"] = n_methods
        c["shared"] = c["methods_wrong"] >= max(2, (n_methods + 1) // 2)  # most methods missed it: check the answer key
    tri = {}
    for t in jsonl_rows("triage.jsonl"):
        tri[f"{t['record']}|{t['question']}"] = t
    for key, c in cases.items():
        c["triage"] = tri.get(key)
    s["cases"] = sorted(cases.values(), key=lambda c: (-c["methods_wrong"], c["record"]))
    s["buckets"] = TRIAGE_BUCKETS
    s["rankings"] = read_json(CACHE / "decision_rankings.json", {})
    s["routing"] = routing_scorecard()
    return s


def decision_scores():
    """Our own test result per decision model, keyed by OpenRouter model id (for the overview ranking)."""
    s = read_json(BENCH / "results" / "jev" / "summary.json", {})
    out = {}
    for m in s.get("methods", []):
        mid = "typesafe/jev-1.14" if m["method"] == "jev" else m["method"][3:] if m["method"].startswith("dm:") else None
        if mid:
            p = m.get("policy") or {}
            out[mid] = {"correct": m["correct"], "decisions": m["decisions"],
                        "confident_mistakes": len(p.get("high_conf_errors", [])) if p else None}
    return out


def jev_triage(record, question):
    """Retrospective triage of one failed case. A suggestion for a person; it never changes a label or a score."""
    pack = read_json(JEV_PACK / "questions.json", {})
    rec = next((r for r in pack.get("records", []) if r["id"] == record), None)
    qdef = (pack.get("questions") or {}).get(question)
    g = next((x for x in read_json(JEV_PACK / "goldens.json", []) if x["record"] == record and x["question"] == question), None)
    case = next((c for c in (jev_view().get("cases") or []) if c["record"] == record and c["question"] == question), None)
    if not (rec and qdef and g and case):
        return {"error": "That case isn't in the current Jev results."}
    k = key_from(TEST_KEY_FILE, "OPENROUTER_API_KEY")
    if not k:
        return {"error": "No testing key found."}
    answers = sorted({json.dumps(w["pred"]) for w in case["wrong"]})  # which model said it is left out on purpose
    state = {"input": rec["state"], "question": qdef["instructions"],
             "options": qdef.get("criteria") or {"true": "yes", "false": "no"},
             "expected_label": g["label"], "expected_label_reason": g.get("reason") or "(no reason written)",
             "wrong_answers_given": [json.loads(a) for a in answers]}
    t0 = time.time()
    r = http_json(OR_SITE + "/api/alpha/decisions", k, {"model": JEV_MODEL, "state": state, "questions": {
        "bucket": {"type": "choice", "instructions": "A model's answer did not match the expected label. Which investigation bucket best describes this mismatch?",
                   "criteria": TRIAGE_BUCKETS}}}, timeout=60)
    try:
        who = dm_identity(r, JEV_MODEL)
    except ValueError as e:
        return {"error": f"{e}. Not shown as Jev's answer; this goes to a person."}
    a = (r.get("answers") or {}).get("bucket") or {}
    if a.get("type") != "choice":
        return {"error": "Jev didn't answer, so this goes to a person."}
    row = {"id": uuid.uuid4().hex[:12], "at": now_iso(), "record": record, "question": question,
           "suggestion": a["choice"], "confidence": round(float(a.get("confidence") or 0), 3),
           "probabilities": {kk: round(float(v), 3) for kk, v in (a.get("probabilities") or {}).items()},
           "seconds": round(time.time() - t0, 2), "cost": (r.get("usage") or {}).get("cost"), "model": r.get("model"),
           "human": None}
    with LOCK, open(DATA / "triage.jsonl", "a") as f:
        f.write(json.dumps(row) + "\n")
    return row


# ------------------------------------------------------------------ Champ: the ask-anything bot
def champ_context():
    """A compact, numbers-only brief of everything on the site, so Champ answers from our data, not from memory."""
    L = []
    st = stack_report()
    sm = st.get("summary") or {}
    L.append(f"AI SPEND LAST 30 DAYS: ${sm.get('spend', 0):.2f} across {sm.get('models')} models. "
             f"Possible saving ${sm.get('save_month', 0):.2f}/month by switching {sm.get('switch')} models.")
    L.append("MODELS WE PAY FOR (model | 30-day $ | share | verdict | cheaper passing option | saving/mo | text jobs passed | price in/out per 1M):")
    _cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    for r in st["rows"][:20]:
        c = r.get("cheaper") or {}
        L.append(f"- {r['model']} | ${r['usd']:.2f} | {r['share']*100:.0f}% | {r.get('verdict')} | {c.get('model', '-')} | "
                 f"${c.get('save_month', 0):.2f} | {','.join(r.get('passes') or []) or 'not tested'} | "
                 f"${(_cat.get(r['model']) or {}).get('in_per_m')}/${(_cat.get(r['model']) or {}).get('out_per_m')}")
    L.append("\nTEXT BENCHMARK (7 jobs, 3 runs each, a model passes a job only if it passes every run):")
    for k, v in benchmark()["lanes"].items():
        ok = [m for m in v["models"] if m.get("passed") and not m.get("reference")]
        ok.sort(key=lambda m: m.get("usd_per_task") or 9)
        L.append(f"- {k} ({LANES.get(k, {}).get('about', '')}): {len(ok)}/{len(v['models'])} pass. Cheapest passing: "
                 + ", ".join(f"{m['model']} (${(m.get('usd_per_task') or 0)*1000:.3f}/1k tasks)" for m in ok[:4]))
    vv = vision_view()
    if vv.get("models"):
        L.append("\nMULTIMODAL BENCHMARK FOR THE DATA TEAM (data kinds: docs, screens, pdf, audio, video, photos, sheets; "
                 "pass = basic and major tiers pass in every run; $ per 1k files):")
        for k in ("docs", "screens", "pdf", "audio", "video", "photos", "sheets"):
            rows = []
            for m in vv["models"]:
                t = (m.get("tracks") or {}).get(k)
                if not t or m.get("reference") or ":free" in m["model"]:
                    continue
                rows.append((bool(t.get("basic_passk") and t.get("major_passk")), t.get("usd_major_1k") or 0, m["model"]))
            ok = sorted([r for r in rows if r[0]], key=lambda r: r[1])
            fail = [r[2] for r in rows if not r[0]]
            L.append(f"- {k}: {len(ok)}/{len(rows)} pass. Cheapest: " + ", ".join(f"{m} (${u:.2f})" for _, u, m in ok[:3])
                     + (f". Failed: {', '.join(fail[:6])}" if fail else ""))
    try:
        mk = market_view()
        L.append("\nWORLD MARKET (OpenRouter weekly top models: rank | model | change | our 30-day $ | action):")
        for r in mk.get("rows", [])[:16]:
            L.append(f"- #{r.get('world_rank') or '-'} {r['model']} | {r.get('change') or ''} | ${r.get('usd') or 0:.2f} | {r.get('flag')}")
    except Exception:
        pass
    try:
        hv = hot_view()
        L.append("\nHOT NEW MODELS NOT YET TESTED: " + "; ".join(f"{h['model']} (${h['in_per_m']}/${h['out_per_m']} per 1M; "
                 + ", ".join(r["text"] for r in h["reasons"]) + ")" for h in hv.get("models", [])[:8]))
    except Exception:
        pass
    return "\n".join(L)[:24000]


# ---- Champ's tools: it looks things up instead of guessing ----
VIS_KINDS = ("docs", "screens", "pdf", "audio", "video", "photos", "sheets")
SECTIONS = {"board": "Benchmark board", "use_cases": "Use cases", "multimodal": "Multimodal benchmark (data team)",
            "market": "AI model market", "hot": "Hot right now", "spend": "AI spend", "choose": "Help me choose",
            "cost": "Cost calculator", "decision": "Decision models"}


def _all_ids():
    ids = set(read_json(CACHE / "catalog.json", {}).get("models", {})) | set(read_json(CACHE / "usage.json", {}).get("models", {}))
    ids |= {m["model"] for L in benchmark()["lanes"].values() for m in L["models"]}
    ids |= {m["model"] for m in vision_view().get("models", [])}
    return ids


def find_model(q):
    """Fuzzy match 'gpt 4o mini' / 'gpt-4o-mini' / 'openai/gpt-4o-mini' to one id. Models we use or tested win ties."""
    q = (q or "").lower().strip()
    if not q:
        return None
    ids = _all_ids()
    if q in ids:
        return q
    key = lambda x: re.sub(r"[^a-z0-9.]", "", x.lower())
    qk = key(q)
    used = set(read_json(CACHE / "usage.json", {}).get("models", {}))
    tested = {m["model"] for L in benchmark()["lanes"].values() for m in L["models"]}
    hits = [i for i in ids if key(i.split("/")[-1].split(":")[0]) == qk or key(i) == qk]
    if not hits:
        hits = [i for i in ids if qk and qk in key(i)]
    hits.sort(key=lambda i: (i not in used, i not in tested, ":" in i, len(i)))
    return hits[0] if hits else None


def t_get_model(model):
    mid = find_model(model)
    if not mid:
        return {"error": f"No model matching '{model}'. Try the vendor name too, e.g. 'openai/gpt-4o-mini'."}
    cat = read_json(CACHE / "catalog.json", {}).get("models", {}).get(mid, {})
    u = read_json(CACHE / "usage.json", {}).get("models", {}).get(mid)
    out = {"model": mid, "price_per_1M_tokens": {"input": cat.get("in_per_m"), "output": cat.get("out_per_m")},
           "can_read": cat.get("input") or ["text"], "context_tokens": cat.get("context"),
           "open_weights": bool(cat.get("hugging_face_id")), "reference_model": mid in REFERENCES}
    if u:
        out["our_usage_30_days"] = {"usd": round(u["usd"], 2), "requests": u["requests"], "avg_input_tokens": u.get("avg_in_tokens"),
                                    "avg_output_tokens": u.get("avg_out_tokens"), "active_days": u.get("active_days"), "used_by_keys": u.get("keys")}
    else:
        out["our_usage_30_days"] = "we don't use it"
    jobs = {}
    for k, L in benchmark()["lanes"].items():
        m = next((x for x in L["models"] if x["model"] == mid), None)
        if m:
            jobs[k] = {"job": L["label"], "passed_every_run": m["passed"], "failed_levels": m["failed"], "score_by_level": m["tiers"],
                       "runs": m["runs"], "usd_per_1k_tasks": round(m["usd_per_task"] * 1000, 3), "median_seconds": m["median_s"],
                       "is_cheapest_passing": L["best"] == mid}
    out["text_benchmark"] = jobs or "not tested on the 7 text jobs"
    vm = next((m for m in vision_view().get("models", []) if m["model"] == mid), None)
    if vm:
        vk = {}
        for k in VIS_KINDS:
            t = (vm.get("tracks") or {}).get(k)
            if not t:
                vk[k] = "cannot read this kind of data (N/A)"
                continue
            vk[k] = {"passed_basic_every_run": t.get("basic_passk"), "passed_major_every_run": t.get("major_passk"),
                     "mean_by_tier": {tt: v.get("mean") for tt, v in (t.get("tiers") or {}).items()},
                     "usd_per_1k_files": t.get("usd_major_1k"), "median_seconds": t.get("median_s"), "errors": t.get("errors")}
        out["multimodal_benchmark"] = vk
    row = next((r for r in stack_report()["rows"] if r["model"] == mid), None)
    if row:
        out["verdict"] = {"verdict": row.get("verdict"), "why": row.get("why"), "cheaper_option": row.get("cheaper")}
    w = next((r for r in market_view().get("rows", []) if r["model"].split(":")[0] == mid), None)
    if w and w.get("world_rank"):
        out["world"] = {"openrouter_rank": w["world_rank"], "weekly_change": w.get("change"), "market_action": w.get("flag")}
    return out


def t_compare(models):
    return {"models": [t_get_model(m) for m in (models or [])[:4]]}


def _task_cost(mid, job=None, data_kind=None):
    if job:
        L = benchmark()["lanes"].get(job.upper())
        m = L and next((x for x in L["models"] if x["model"] == mid), None)
        if m:
            return m["usd_per_task"], f"measured in our {L['label']} test"
    if data_kind:
        vm = next((m for m in vision_view().get("models", []) if m["model"] == mid), None)
        t = vm and (vm.get("tracks") or {}).get(data_kind)
        if t and t.get("usd_major_1k") is not None:
            return t["usd_major_1k"] / 1000, f"measured in our {data_kind} multimodal test"
    cat = read_json(CACHE / "catalog.json", {}).get("models", {}).get(mid, {})
    u = read_json(CACHE / "usage.json", {}).get("models", {}).get(mid) or {}
    if cat.get("in_per_m") is None:
        return None, None
    tin, tout = u.get("avg_in_tokens") or 1500, u.get("avg_out_tokens") or 300
    return (tin * cat["in_per_m"] + tout * cat["out_per_m"]) / 1e6, f"list price x {tin} input + {tout} output tokens per task" + (" (our real average)" if u else " (typical)")


def t_cost_calc(model, tasks_per_month, job=None, data_kind=None, compare_to=None):
    out = []
    for m in [model] + ([compare_to] if compare_to else []):
        mid = find_model(m)
        if not mid:
            out.append({"model": m, "error": "not found"}); continue
        per, basis = _task_cost(mid, job, data_kind)
        if per is None:
            out.append({"model": mid, "error": "no price known"}); continue
        n = max(0, int(tasks_per_month or 0))
        out.append({"model": mid, "usd_per_task": round(per, 6), "usd_per_1k_tasks": round(per * 1000, 3),
                    "tasks_per_month": n, "usd_per_month": round(per * n, 2), "usd_per_year": round(per * n * 12, 2), "basis": basis})
    if len(out) == 2 and "usd_per_month" in out[0] and "usd_per_month" in out[1]:
        a, b = out
        out.append({"difference_usd_per_month": round(b["usd_per_month"] - a["usd_per_month"], 2),
                    "difference_usd_per_year": round((b["usd_per_month"] - a["usd_per_month"]) * 12, 2),
                    "cheaper_model": a["model"] if a["usd_per_task"] < b["usd_per_task"] else b["model"],
                    "times_cheaper": round(max(a["usd_per_task"], b["usd_per_task"]) / max(1e-12, min(a["usd_per_task"], b["usd_per_task"])), 1)})
    return {"results": out}


def t_best_for(need, max_usd_per_1k=None, open_weights_only=False, limit=6):
    need = (need or "").lower()
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    lanes = benchmark()["lanes"]
    lane = next((k for k, L in lanes.items() if need in (k.lower(), L["label"].lower()) or need in L["about"].lower()), None)
    rows = []
    if need in VIS_KINDS:
        for m in vision_view().get("models", []):
            t = (m.get("tracks") or {}).get(need)
            if not t or m.get("reference") or ":free" in m["model"]:
                continue
            ok = bool(t.get("basic_passk") and t.get("major_passk"))
            rows.append({"model": m["model"], "passed": ok, "usd_per_1k": t.get("usd_major_1k"), "median_seconds": t.get("median_s"),
                         "open_weights": bool(m.get("open_weights"))})
        unit = "files"
    elif lane:
        for m in lanes[lane]["models"]:
            if m["reference"]:
                continue
            rows.append({"model": m["model"], "passed": m["passed"], "usd_per_1k": round(m["usd_per_task"] * 1000, 3),
                         "median_seconds": m["median_s"], "open_weights": bool(cat.get(m["model"], {}).get("hugging_face_id"))})
        unit = "tasks"
    else:
        return {"error": "Unknown need. Use a text job (" + ", ".join(f"{k}={L['label']}" for k, L in lanes.items())
                + ") or a data kind (" + ", ".join(VIS_KINDS) + ")."}
    passed = [r for r in rows if r["passed"] and (max_usd_per_1k is None or (r["usd_per_1k"] or 0) <= max_usd_per_1k)
              and (not open_weights_only or r["open_weights"])]
    passed.sort(key=lambda r: (r["usd_per_1k"] or 9e9, r["median_seconds"] or 99))
    used = read_json(CACHE / "usage.json", {}).get("models", {})
    for r in passed:
        r["we_use_it"] = r["model"] in used
    return {"need": lane or need, "unit": f"USD per 1,000 {unit}", "tested": len(rows), "passed_count": sum(r["passed"] for r in rows),
            "cheapest_passing": passed[:limit], "failed": [r["model"] for r in rows if not r["passed"]][:12],
            "rule": "pass = every level passes in every one of 3 runs; reference and :free models excluded"}


def t_test_details(model, need):
    mid = find_model(model)
    if not mid:
        return {"error": f"No model matching '{model}'."}
    need = (need or "").lower()
    if need in VIS_KINDS:
        sys.path.insert(0, str(BENCH / "vision"))
        import importlib
        vb = importlib.import_module("vbench")
        pack = read_json(BENCH / "vision" / "tasks.json", {})
        jobs = [j for j, k in (pack.get("modality") or {}).items() if k == need] or [need]
        tasks = {t["id"]: t for t in pack.get("tasks", []) if t["job"] in jobs}
        per = {}
        for line in open(BENCH / "results" / "vision" / "runlog.jsonl"):
            r = json.loads(line)
            if r.get("model") != mid or r.get("task") not in tasks or r.get("status") != "ok":
                continue
            sc = vb.score(tasks[r["task"]], r.get("answer") or "")
            d = per.setdefault(r["task"], {"task": r["task"], "level": tasks[r["task"]]["level"], "scores": [], "worst_answer": None, "_w": 2})
            d["scores"].append(round(sc, 3))
            if sc < d["_w"]:
                d["_w"], d["worst_answer"] = sc, (r.get("answer") or "")[:400]
        out = []
        for tid, d in sorted(per.items()):
            d.pop("_w")
            t = tasks[tid]
            d["question"] = t["prompt"][:300]
            d["expected"] = str(t["answer"])[:400]
            if min(d["scores"]) >= 1:
                d.pop("worst_answer")
            out.append(d)
        return {"model": mid, "data_kind": need, "tasks": out or "not tested on this kind of data",
                "note": "score 1.0 = exact match with the answer key; a level passes at mean >= 0.80 with no task below 0.50"}
    lane = next((k for k, L in benchmark()["lanes"].items() if need in (k.lower(), L["label"].lower())), None)
    if lane:
        m = next((x for x in benchmark()["lanes"][lane]["models"] if x["model"] == mid), None)
        return {"model": mid, "job": lane, "result": m or "not tested on this job",
                "note": "per-task answers for text jobs aren't stored; this is the per-level score (1 = basic, 2 = medium, 3 = hard)"}
    return {"error": "Use a data kind (" + ", ".join(VIS_KINDS) + ") or a text job id."}


def t_spend(days=30, model=None):
    use = read_json(CACHE / "usage.json", {})
    days = max(1, min(30, int(days or 30)))
    cut = (datetime.now(timezone.utc).date().toordinal() - days)
    rows = []
    for mid, u in use.get("models", {}).items():
        if model and mid != find_model(model):
            continue
        s = sum(v for d, v in (u.get("by_day") or {}).items() if datetime.strptime(d, "%Y-%m-%d").date().toordinal() > cut)
        if s > 0:
            rows.append({"model": mid, "usd": round(s, 2), "keys": u.get("keys")})
    rows.sort(key=lambda r: -r["usd"])
    tot = sum(r["usd"] for r in rows)
    return {"days": days, "total_usd": round(tot, 2), "models": rows[:15], "models_with_spend": len(rows),
            "note": "spend by API key name isn't split per key, only which keys used each model"}


def t_overview():
    return {"brief": champ_context()}


def t_hot():
    return {"hot_untested": [{k: h[k] for k in ("model", "in_per_m", "out_per_m", "input", "we_use")} | {"why": [r["text"] for r in h["reasons"]]}
                             for h in hot_view().get("models", [])[:10]]}


CHAMP_TOOLS = [
    ("get_model", "Full detail for ONE model: price, what it can read, our 30-day usage, every text-benchmark job result, every multimodal data-kind result, verdict and cheaper option, world rank.",
     {"model": {"type": "string", "description": "model id or name, e.g. 'gpt-4o-mini'"}}, ["model"]),
    ("compare", "Side-by-side detail for 2-4 models.", {"models": {"type": "array", "items": {"type": "string"}}}, ["models"]),
    ("cost_calc", "Exact monthly/yearly cost for a volume of tasks, optionally vs another model. Use this for ANY cost maths; never calculate yourself.",
     {"model": {"type": "string"}, "tasks_per_month": {"type": "integer"},
      "job": {"type": "string", "description": "text job id: SDR, SCRAPER, RESEARCH, REASONING, PARSER, DECISION, VIDEO, DESIGN"},
      "data_kind": {"type": "string", "enum": list(VIS_KINDS)}, "compare_to": {"type": "string"}}, ["model", "tasks_per_month"]),
    ("best_for", "Ranked cheapest models that PASSED a text job or a data kind, with filters.",
     {"need": {"type": "string", "description": "text job id/label (e.g. SDR, PARSER) or data kind (docs, screens, pdf, audio, video, photos, sheets)"},
      "max_usd_per_1k": {"type": "number"}, "open_weights_only": {"type": "boolean"}}, ["need"]),
    ("test_details", "Why a model passed or failed: per-task scores, the question, expected answer and the model's worst answer (multimodal), or per-level scores (text jobs).",
     {"model": {"type": "string"}, "need": {"type": "string"}}, ["model", "need"]),
    ("spend", "Our AI spend for the last N days (1-30), total and per model, optionally one model.",
     {"days": {"type": "integer"}, "model": {"type": "string"}}, []),
    ("hot_models", "New and trending models we haven't tested yet, with prices and reasons.", {}, []),
    ("market", "This week's world ranking of models on OpenRouter vs what we use: rank, change, our spend, action.", {}, []),
    ("overview", "Summary of everything: spend, verdicts, all benchmark winners, world market, hot models.", {}, []),
    ("show_on_page", "Add a button that takes the user to a page section or opens a model's detail panel.",
     {"section": {"type": "string", "enum": list(SECTIONS)}, "model": {"type": "string"}}, ["section"]),
    ("propose_benchmark", "Add a button to benchmark an untested model (the user confirms and sees the cost first).",
     {"model": {"type": "string"}, "why": {"type": "string"}}, ["model"]),
    ("propose_switch", "Add a button to log a switch request on the market board (user confirms). Only when the target passed the same jobs.",
     {"model": {"type": "string", "description": "model we use now"}, "to": {"type": "string"}}, ["model", "to"]),
]



# ---- decision model in front of Champ: picks the intent and whether fresh data is needed ----
CHAMP_ROUTER = "google/gemini-decision-1"   # 314/316 in our decision-model benchmark (results/jev/dm2_run.log)
CHAMP_INTENTS = {
    "new_models": "Asks about new, latest, trending or upcoming models, or what to test next.",
    "pick_model": "Asks which model to use for a task, job or kind of data.",
    "why_result": "Asks why a model passed or failed, or how good a model is.",
    "compare": "Compares two or more specific models.",
    "spend_saving": "Asks about our AI spend, waste, savings or which model to switch.",
    "cost_estimate": "Asks what something would cost at a volume, per month or year.",
    "data_team": "Asks about audio, video, PDFs, images, screenshots, spreadsheets or the data team's multimodal needs.",
    "market": "Asks what the world or other companies use, popularity, rankings.",
    "how_it_works": "Asks how the benchmark, the site or the rules work.",
    "other": "Anything else.",
}
INTENT_PREFETCH = {"new_models": ["hot_models"], "spend_saving": ["spend"], "market": ["market"], "data_team": [], "pick_model": [],
                   "why_result": [], "compare": [], "cost_estimate": [], "how_it_works": [], "other": []}


def champ_route(key, q):
    t0 = time.time()
    r = http_json(OR_SITE + "/api/alpha/decisions", key, {
        "model": CHAMP_ROUTER,
        "state": {"site": "Internal AI Model Hub of a B2B data company: model benchmarks, AI spend, model market", "question": q},
        "questions": {
            "intent": {"type": "choice", "instructions": "What is this question mainly about?", "criteria": CHAMP_INTENTS},
            "fresh": {"type": "noul", "instructions": "Does a good answer depend on the very latest data (this week's releases, "
                                                      "current world rankings, today's prices)?"}}}, timeout=25)
    ans = r.get("answers") or {}
    a, f = ans.get("intent") or {}, ans.get("fresh") or {}
    if a.get("type") != "choice" or a.get("choice") not in CHAMP_INTENTS:
        raise ValueError("router declined")
    return {"intent": a["choice"], "confidence": round(float(a.get("confidence") or 0), 2),
            "fresh": float(f["noul"]) if f.get("type") == "noul" and f.get("noul") is not None else None,
            "cost": float((r.get("usage") or {}).get("cost") or 0), "seconds": round(time.time() - t0, 2), "model": CHAMP_ROUTER}


def ensure_fresh(max_age_min=30):
    """Re-pull the OpenRouter catalog (new releases, prices) and world rankings if they're older than max_age_min."""
    done = []
    cat = read_json(CACHE / "catalog.json", {})
    ts = cat.get("hot_checked") or cat.get("at")
    try:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(ts.replace("Z", "+00:00"))).total_seconds() / 60 if ts else 1e9
    except Exception:
        age = 1e9
    if age > max_age_min:
        try:
            refresh_catalog_only(); done.append("catalog")
        except Exception:
            pass
        try:
            refresh_rankings(); record_world_history(); done.append("world rankings")
        except Exception:
            pass
    cat = read_json(CACHE / "catalog.json", {})
    return {"refreshed": done, "catalog_checked": cat.get("hot_checked") or cat.get("at")}


def t_market():
    mk = market_view()
    return {"world_week_rows": [{k: r.get(k) for k in ("model", "world_rank", "world_share", "change", "usd", "flag", "save_month", "cheaper")}
                                for r in mk.get("rows", [])[:16]],
            "aligned_share": mk.get("aligned_share"), "waste_usd": mk.get("waste_usd"),
            "flags": "waste=we pay for it but a cheaper passing model exists (SWITCH); missing=world top 10 we haven't benchmarked (BENCHMARK); aligned/ours=OPEN; world=WATCH"}

def champ_tool(name, args, actions):
    if name == "get_model": return t_get_model(args.get("model"))
    if name == "compare": return t_compare(args.get("models"))
    if name == "cost_calc": return t_cost_calc(args.get("model"), args.get("tasks_per_month"), args.get("job"), args.get("data_kind"), args.get("compare_to"))
    if name == "best_for": return t_best_for(args.get("need"), args.get("max_usd_per_1k"), bool(args.get("open_weights_only")))
    if name == "test_details": return t_test_details(args.get("model"), args.get("need"))
    if name == "spend": return t_spend(args.get("days") or 30, args.get("model"))
    if name == "hot_models": return t_hot()
    if name == "overview": return t_overview()
    if name == "market": return t_market()
    if name == "show_on_page":
        sec = args.get("section") if args.get("section") in SECTIONS else "board"
        mid = find_model(args.get("model")) if args.get("model") else None
        actions.append({"type": "show", "section": sec, "model": mid,
                        "label": f"Open {short_id(mid)}" if mid else f"Go to {SECTIONS[sec]}"})
        return {"ok": True, "button_added": True}
    if name == "propose_benchmark":
        mid = find_model(args.get("model"))
        if not mid:
            return {"error": "model not found"}
        actions.append({"type": "benchmark", "model": mid, "why": (args.get("why") or "Asked via Champ")[:200], "label": f"Benchmark {short_id(mid)}"})
        return {"ok": True, "button_added": True, "note": "the user sees the estimated cost and confirms before it runs"}
    if name == "propose_switch":
        a, b = find_model(args.get("model")), find_model(args.get("to"))
        if not (a and b):
            return {"error": "model not found"}
        row = next((r for r in stack_report()["rows"] if r["model"] == a), {})
        save = (row.get("cheaper") or {}).get("save_month") if (row.get("cheaper") or {}).get("model") == b else None
        actions.append({"type": "switch", "model": a, "to": b, "save_month": save, "label": f"Request switch {short_id(a)} → {short_id(b)}"})
        return {"ok": True, "button_added": True, "save_month_if_known": save}
    return {"error": "unknown tool"}


# ---- number check: every figure in an answer must come from the data Champ was given ----
NUM_RE = re.compile(r"(?<![\w.])\$?\d[\d,]*(?:\.\d+)?%?")


def _nums(text):
    out = []
    for m in NUM_RE.finditer(text):
        t = m.group(0)
        try:
            out.append((t, float(t.strip("$%").replace(",", ""))))
        except ValueError:
            pass
    return out


def unverified_figures(answer, sources):
    src = [v for _, v in _nums(sources)]
    srcset = set(src)
    bad = []
    for tok, v in _nums(answer):
        is_money, is_pct = tok.startswith("$"), tok.endswith("%")
        if not (is_money or is_pct or "." in tok or v >= 100):
            continue                         # small counts like "3 runs", "7 jobs" are not checked
        if re.fullmatch(r"20\d\d", tok):     # years
            continue
        cands = [v] + ([v / 100] if is_pct else [])
        def close(c):
            if c in srcset:
                return True
            for s in src:
                if s == 0:
                    continue
                if abs(c - s) / abs(s) <= 0.02 or round(s) == c or round(s, 1) == c or round(s, 2) == c:
                    return True
                if is_pct and abs(c * 100 - s * 100) <= 1.0 and s <= 1:
                    return True
            return False
        if not any(close(c) for c in cands):
            bad.append(tok)
    return list(dict.fromkeys(bad))


PSEUDO_RE = re.compile(r"\[?\b(propose_benchmark|propose_switch|show_on_page)\b[:(\s]*([^\]\n)]*)[\])]?")


def clean_pseudo_calls(text, actions):
    for m in PSEUDO_RE.finditer(text or ""):
        name, arg = m.group(1), m.group(2)
        ids = re.findall(r"[a-z0-9-]+/[a-z0-9.\-:]+", arg)
        try:
            if name == "propose_benchmark" and ids and not any(a.get("model") == find_model(ids[0]) for a in actions):
                champ_tool(name, {"model": ids[0]}, actions)
            elif name == "propose_switch" and len(ids) >= 2:
                champ_tool(name, {"model": ids[0], "to": ids[1]}, actions)
        except Exception:
            pass
    text = PSEUDO_RE.sub("", text or "")
    text = re.sub(r"`([^`]+)`", r"**\1**", text)          # inline code -> bold, the chat shows no code style
    return re.sub(r"\n{3,}", "\n\n", text).strip(), actions


def champ_focus(pg):
    """One sentence saying what 'this' most likely means, from what the user did last on the hub."""
    if not pg:
        return ""
    bits = [f"tab: {pg.get('tab')}"]
    if pg.get("selected_text"):
        return f"I highlighted this text: \"{pg['selected_text'][:300]}\" (on the {pg.get('tab')} tab)"
    a = pg.get("last_help_me_choose")
    if a and pg.get("tab") == "Help me choose":
        j = a.get("jev") or {}
        jv = (f"the decision model {a.get('decided_by') or 'Jev'} picked job {j.get('choice')} with confidence {j.get('confidence')}, "
              f"chance it needs two jobs {j.get('two_jobs_chance')}, top options {j.get('top')}; ") if j else ""
        return (f"the Help-me-choose answer for my task \"{a.get('task')}\": {jv}the second model ({a.get('written_by') or 'chat model'}) read it as "
                f"{a.get('second_model_read')}; outcome '{a.get('outcome')}'; hub's reason: {a.get('why')}; recommended: {a.get('recommended')}. "
                "Explain this decision (which models made it and why) unless I clearly ask about something else.")
    if pg.get("model_open"):
        return f"the details panel for model {pg['model_open']} (on the {pg.get('tab')} tab)"
    if pg.get("board_ranked_by") and pg.get("tab") == "Overview":
        bits.append(f"benchmark board ranked by {pg['board_ranked_by']}")
    if pg.get("section_in_view"):
        bits.append(f"section in view: {pg['section_in_view']}")
    last = (pg.get("recent_actions") or [])[-1:]
    if last:
        bits.append(f"last action: {last[0].get('what')}")
    return "; ".join(bits)


def champ_ask(question, history, page=None):
    q = (question or "").strip()[:1500]
    if len(q) < 2:
        return {"error": "Ask me something about our AI models."}
    page_obj = page if isinstance(page, dict) else {}
    page = json.dumps(page, ensure_ascii=False)[:3500] if page else ""
    if page and any(re.search(pat, page) for pat, _ in BLOCK_IF_PRESENT):
        page, page_obj = "", {}                                    # never forward sensitive text the user typed elsewhere on the page
    if any(re.search(pat, q) for pat, _ in BLOCK_IF_PRESENT):
        return {"answer": "That message looks like it contains sensitive data, so I didn't send it anywhere. Ask without the personal details.", "blocked": True}
    k = key_from(TEST_KEY_FILE, "OPENROUTER_API_KEY")
    if not k:
        return {"error": "No testing key found, so Champ can't answer right now."}
    route = None
    try:
        route = champ_route(k, q + (f"\n(User is looking at: {page[:600]})" if page else ""))
    except Exception as e:
        route = {"intent": "other", "confidence": 0, "error": str(e)[:80]}
    fresh = ensure_fresh() if (route.get("fresh") or 0) >= 0.5 or route["intent"] in ("new_models", "market") else None
    brief = champ_context()
    sys_prompt = (
        "You are Champ, the assistant on Champions Group's internal AI Model Hub. Staff ask which AI model to use, what we spend, "
        "where we waste money, and what our benchmarks show.\n"
        "RULES:\n- Every fact and number must come from the BRIEF below or a tool result. Never use outside knowledge about models or prices.\n"
        "- Use tools for detail: get_model for one model, compare for several, best_for for 'which model for X', test_details for 'why did X fail', "
        "spend for money questions, cost_calc for ANY cost maths (never do arithmetic yourself).\n"
        "- When useful, add buttons: show_on_page (point to where it's shown), propose_benchmark (for untested models), propose_switch "
        "(only when the target passed the same jobs). Don't describe the buttons in text beyond one short mention.\n"
        "- Your final message must be the complete answer to the latest question. Never write tool names or brackets in the text; call the tool instead.\n"
        "- The user may say 'this', 'that', 'here', 'why?' without details: resolve it from WHAT THE USER IS DOING below "
        "(the last item they opened, selected or clicked). Don't ask them to explain what they're looking at.\n"
        "- If the data doesn't cover it, say so plainly.\n- Be short: 2-5 sentences or a few bullets. Name exact models and figures. Plain words, no jargon.\n"
        "- Text jobs: SDR (sales emails), SCRAPER, RESEARCH, REASONING, PARSER, DECISION, VIDEO, DESIGN. Data kinds for the data team: "
        + ", ".join(VIS_KINDS) + ".\n\n"
        + ("WHAT THE USER IS DOING ON THE HUB RIGHT NOW (most recent last):\n" + page + "\n\n" if page else "")
        + "BRIEF (live, " + now_iso()[:16] + "):\n" + brief)
    msgs = [{"role": "system", "content": sys_prompt}]
    for h in (history or [])[-6:]:
        if h.get("role") in ("user", "assistant") and isinstance(h.get("content"), str):
            msgs.append({"role": h["role"], "content": h["content"][:1500]})
    focus = champ_focus(page_obj)
    msgs.append({"role": "user", "content": (f"[What I'm looking at on the hub: {focus}]\n\n" if focus else "") + q})
    pre_actions = []
    pre = {n: champ_tool(n, {}, pre_actions) for n in INTENT_PREFETCH.get(route["intent"], [])}
    if pre or fresh:
        msgs[0]["content"] += ("\n\nROUTER (" + CHAMP_ROUTER + "): this question is about '" + route["intent"] + "'."
                               + (f" Data refreshed just now: {', '.join(fresh['refreshed'])}." if fresh and fresh["refreshed"] else
                                  f" Catalog last checked {fresh['catalog_checked']}." if fresh else "")
                               + "".join(f"\nPRE-FETCHED {n}: " + json.dumps(v, default=str)[:9000] for n, v in pre.items()))
    tools = [{"type": "function", "function": {"name": n, "description": d, "parameters": {"type": "object", "properties": p, "required": r}}}
             for n, d, p, r in CHAMP_TOOLS]
    t0, cost, used, actions, sources = time.time(), float(route.get("cost") or 0), list(pre), [], [brief, q, msgs[0]["content"]]
    text, checked, partial = "", None, []

    def call(messages, with_tools=True):
        nonlocal cost
        body = {"model": ADVISOR_MODEL, "temperature": 0.1, "max_tokens": 3000, "messages": messages, "usage": {"include": True}}
        if with_tools:
            body["tools"] = tools
        r = http_json(f"{OR}/chat/completions", k, body, timeout=90)
        cost += float((r.get("usage") or {}).get("cost") or 0)
        return ((r.get("choices") or [{}])[0].get("message") or {})

    for _ in range(6):                      # tool rounds
        m = call(msgs)
        calls = m.get("tool_calls") or []
        if not calls:
            text = (m.get("content") or "").strip()
            break
        if (m.get("content") or "").strip():
            partial.append(m["content"].strip())
        msgs.append({"role": "assistant", "content": m.get("content") or "", "tool_calls": calls})
        for c in calls:
            fn = c.get("function") or {}
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            try:
                res = champ_tool(fn.get("name"), args, actions)
            except Exception as e:
                res = {"error": f"tool failed: {str(e)[:120]}"}
            used.append(fn.get("name"))
            out = json.dumps(res, default=str)[:14000]
            sources.append(out)
            msgs.append({"role": "tool", "tool_call_id": c.get("id"), "content": out})
    else:
        text = (call(msgs + [{"role": "user", "content": "Answer now with what you have."}], with_tools=False).get("content") or "").strip()

    if partial and (not text or len(text) < 0.6 * len(partial[-1])):
        text = (call(msgs + [{"role": "assistant", "content": text or ""}, {"role": "user", "content":
                "Write ONE complete final answer to my last question, using everything you found. Answer only."}], with_tools=False).get("content") or "").strip() or "\n\n".join(partial + [text])
    if not text:   # some rounds end with an empty message: ask once more without tools
        text = (call(msgs + [{"role": "user", "content": "Give your answer to my question now, from the data above."}], with_tools=False).get("content") or "").strip()
    text, actions = clean_pseudo_calls(text, actions)
    # number check: one retry if any figure isn't in the data, then flag whatever is left
    bad = unverified_figures(text, "\n".join(sources))
    if bad and text:
        msgs.append({"role": "assistant", "content": text})
        msgs.append({"role": "user", "content": "CHECK FAILED: these figures are not in the data or tool results: " + ", ".join(bad)
                     + ". Rewrite the answer using only figures that appear in the data (use cost_calc for maths), or drop them. Reply with the answer only."})
        fixed = (call(msgs, with_tools=False).get("content") or "").strip()
        if fixed:
            text = fixed
        bad = unverified_figures(text, "\n".join(sources))
        text, actions = clean_pseudo_calls(text, actions)
    checked = {"figures": len([1 for tok, v in _nums(text) if tok.startswith("$") or tok.endswith("%") or "." in tok or v >= 100]), "unverified": bad}
    with LOCK, open(DATA / "champ_log.jsonl", "a") as f:   # cost tracking only; questions are not stored
        f.write(json.dumps({"at": now_iso(), "cost": round(cost, 6), "secs": round(time.time() - t0, 1), "tools": used,
                            "unverified": len(bad), "intent": route.get("intent"), "fresh": bool(fresh and fresh["refreshed"])}) + "\n")
    return {"answer": text or "I couldn't get an answer just now. Try again.", "cost": round(cost, 6), "tools": used,
            "actions": actions[:4], "check": checked, "model": ADVISOR_MODEL,
            "route": {k2: route.get(k2) for k2 in ("intent", "confidence", "fresh", "model")}, "focus": focus,
            "fresh": fresh}
# ------------------------------------------------------------------ Decision models leaderboard (planning pack): lineup, new models, runs
PLAN_DIR = BENCH / "planning"
PLAN_RUN = {"running": False}
PLAN_EST = {"decision": 0.006, "chat": 0.02}      # measured: one model x 30 scenarios x 3 runs (decision ~$0.004, chat ~$0.005-0.02)
PLAN_CAP = 0.50                                     # hard spending cap per click


def plan_lineup():
    return read_json(PLAN_DIR / "models.json", {"decision": [], "chat": [], "reference": "anthropic/claude-opus-5.5"})


def planning_view():
    sc = read_json(BENCH / "results" / "planning" / "scores.json", {})
    L = plan_lineup()
    active = set(L.get("decision", [])) | set(L.get("chat", [])) | {L.get("reference")}
    log = BENCH / "results" / "planning" / "runlog.jsonl"
    last = {}
    if log.exists():
        for line in open(log):
            r = json.loads(line)
            last[r["model"]] = max(last.get(r["model"], ""), r.get("time", ""))
    for m in sc.get("models", []):
        m["in_lineup"] = m["model"] in active
        m["last_tested"] = last.get(m["model"], "")[:10]
    tested = {m["model"] for m in sc.get("models", [])}
    lb = read_json(CACHE / "decision_rankings.json", {})
    new = [{"model": x["model"], "name": x.get("name"), "rank": x.get("rank"), "requests": x.get("requests"), "change": x.get("change")}
           for x in lb.get("models", []) if x["model"] not in tested]
    waiting = [m for m in L.get("decision", []) + L.get("chat", []) if m not in tested]
    def _n(r):
        mm = re.match(r"([\d.]+)\s*([KMBT]?)", str(r or ""))
        return float(mm.group(1)) * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9, "T": 1e12}[mm.group(2)] if mm else 0
    top = [{"rank": x.get("rank"), "model": x["model"], "name": x.get("name"), "requests": x.get("requests"),
            "requests_n": _n(x.get("requests")), "change": x.get("change"), "tested": x["model"] in tested} for x in lb.get("models", [])]
    return {**sc, "lineup": L, "leaderboard_week": lb.get("week"), "leaderboard_checked": lb.get("at"), "leaderboard_top": top,
            "new_on_leaderboard": new, "in_lineup_untested": waiting, "estimate": PLAN_EST, "cap": PLAN_CAP,
            "run": {k: v for k, v in PLAN_RUN.items() if k != "proc"}}


def plan_models(action, model, kind="decision"):
    model = (model or "").strip()
    if not re.fullmatch(r"[a-z0-9][\w.-]*/[\w.:-]+", model):
        return {"error": "Use an OpenRouter model id like liquid/d1-ultra."}
    kind = "chat" if kind == "chat" else "decision"
    with LOCK:
        L = plan_lineup()
        for k in ("decision", "chat"):
            L[k] = [m for m in L.get(k, []) if m != model]
        if action == "add":
            L[kind].append(model)
        write_json(PLAN_DIR / "models.json", L)
    return {"ok": True, "lineup": L}


def plan_run(models, rerun=False, by="hub"):
    if PLAN_RUN.get("running"):
        return {"error": "A planning benchmark is already running."}
    L = plan_lineup()
    allm = L.get("decision", []) + L.get("chat", [])
    models = [m for m in (models or []) if m in allm or m == L.get("reference")]
    if not models:
        return {"error": "Add the model to the lineup first."}
    est = sum(PLAN_EST["chat" if m in L.get("chat", []) else "decision"] for m in models)
    groups = {"decision": [m for m in models if m not in L.get("chat", [])], "chat": [m for m in models if m in L.get("chat", [])]}
    log = BENCH / "results" / "planning" / "runlog.jsonl"
    start_lines = sum(1 for _ in open(log)) if log.exists() else 0
    PLAN_RUN.update(running=True, models=models, started=now_iso(), by=by, estimate=round(est, 3), total_calls=len(models) * 90,
                    start_lines=start_lines, done_calls=0, spent=0.0, error=None, finished=None)

    def work():
        try:
            for kind, ms in groups.items():
                if not ms:
                    continue
                cmd = [sys.executable, str(PLAN_DIR / "pbench.py"), "run", "--models", ",".join(ms), "--kind", kind,
                       "--budget", str(PLAN_CAP + sum(r.get("cost") or 0 for r in jsonl_plan())), "--workers", "10"] + (["--rerun"] if rerun else [])
                subprocess.run(cmd, cwd=BENCH, capture_output=True, timeout=1800)
            subprocess.run([sys.executable, str(PLAN_DIR / "pbench.py"), "report"], cwd=BENCH, capture_output=True, timeout=120)
        except Exception as e:
            PLAN_RUN["error"] = str(e)[:160]
        finally:
            PLAN_RUN.update(running=False, finished=now_iso())
            plan_progress()

    threading.Thread(target=work, daemon=True).start()
    return {"ok": True, "estimate": round(est, 3), "models": models}


def jsonl_plan():
    log = BENCH / "results" / "planning" / "runlog.jsonl"
    return [json.loads(l) for l in open(log)] if log.exists() else []


def plan_progress():
    if not PLAN_RUN.get("models"):
        return
    rows = jsonl_plan()[PLAN_RUN.get("start_lines", 0):]
    mine = [r for r in rows if r["model"] in PLAN_RUN["models"]]
    PLAN_RUN.update(done_calls=len(mine), spent=round(sum(r.get("cost") or 0 for r in mine), 4),
                    errors=sum(r.get("status") != "ok" for r in mine))




# ------------------------------------------------------------------ Planning & architecture (big models): long written plans
BP_DIR = BENCH / "results" / "bigplan"
BP_RUN = {"running": False}
BP_CAP = 20.0


def bigplan_view():
    sc = read_json(BP_DIR / "scores.json", {})
    log = BP_DIR / "runlog.jsonl"
    jl = BP_DIR / "judgments.jsonl"
    plans = [json.loads(l) for l in open(log)] if log.exists() else []
    grades = [json.loads(l) for l in open(jl)] if jl.exists() else []
    try:
        tasks = json.loads((BENCH / "bigplan" / "tasks.json").read_text())["tasks"]
    except Exception:
        tasks = []
    alive = False
    try:
        alive = subprocess.run(["pgrep", "-f", "bigplan/bpbench.py run"], capture_output=True).returncode == 0
    except Exception:
        pass
    models = []
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location("bp", BENCH / "bigplan" / "bpbench.py")
        src = (BENCH / "bigplan" / "bpbench.py").read_text()
        models = re.search(r"MODELS = (\[.*?\])", src, re.S)
        models = json.loads(models.group(1).replace("'", '"')) if models else []
    except Exception:
        models = []
    cat = read_json(CACHE / "catalog.json", {}).get("models", {})
    return {**sc, "running": alive or BP_RUN.get("running", False), "cap": BP_CAP,
            "task_areas": {t["id"]: t.get("area", "") for t in tasks}, "task_titles": sc.get("task_titles") or {t["id"]: t["title"] for t in tasks},
            "progress": {"plans_done": sum(r["status"] == "ok" for r in plans), "plans_total": len(models) * len(tasks),
                         "graded": sum(1 for g in grades if g.get("ok")), "graded_total": len(models) * len(tasks) * 2,
                         "spent": round(sum(r.get("cost") or 0 for r in plans) + sum(g.get("cost") or 0 for g in grades), 4)},
            "lineup": [{"model": m, "in_per_m": (cat.get(m) or {}).get("in_per_m"), "out_per_m": (cat.get(m) or {}).get("out_per_m")} for m in models]}


def bigplan_run(by="hub"):
    if BP_RUN.get("running"):
        return {"error": "Already running."}
    BP_RUN.update(running=True, by=by, started=now_iso())

    def work():
        try:
            with open(BP_DIR / "run.log", "a") as f:
                subprocess.run([sys.executable, str(BENCH / "bigplan" / "bpbench.py"), "run", "--budget", str(BP_CAP)], cwd=BENCH,
                               stdout=f, stderr=subprocess.STDOUT, timeout=7200)
        finally:
            BP_RUN.update(running=False, finished=now_iso())
    threading.Thread(target=work, daemon=True).start()
    return {"ok": True, "cap": BP_CAP}



# ------------------------------------------------------------------ Tests: every test case, every model's actual output
_TCACHE = {}


def _cached(key, paths, build):
    sig = tuple((str(x), x.stat().st_mtime if x.exists() else 0) for x in paths)
    hit = _TCACHE.get(key)
    if hit and hit[0] == sig:
        return hit[1]
    val = build()
    _TCACHE[key] = (sig, val)
    return val


def _jsonl(path):
    out = []
    if path.exists():
        for line in open(path):
            try:
                out.append(json.loads(line))
            except ValueError:
                pass
    return out


def _obench():
    import importlib.util
    spec = importlib.util.spec_from_file_location("obench_ro", BENCH / "obench.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)   # import only: defines functions; never runs or reads a key
    return mod


def _decision_tasks():
    import importlib.util
    spec = importlib.util.spec_from_file_location("dtasks_ro", BENCH / "planning" / "tasks.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.T


def _first(text, n=90):
    t = re.split(r"(?<=[.!?])\s", str(text).strip(), 1)[0]
    return t if len(t) <= n else t[:n - 1] + "…"


def _check_txt(c):
    c = dict(c)
    t = c.pop("t", "check")
    return f"{t}: " + ", ".join(f"{k}={v}" for k, v in c.items())


LANE_NAME = {"SDR": "AI SDR", "SCRAPER": "Scraper", "RESEARCH": "Researcher", "REASONING": "High reasoning", "PARSER": "Efficient parser",
             "DECISION": "Decision making", "VIDEO": "Video creator", "DESIGN": "Designer"}


def tests_index():
    def build():
        suites = []
        # 1) use cases (text pack)
        pack = json.loads((BENCH / "pack" / "tasks.json").read_text())
        runs = _jsonl(BENCH / "results" / "runlog.jsonl")
        n = collections.Counter(r["task"] for r in runs if r.get("status") == "ok")
        suites.append({"id": "usecases", "name": "Use cases", "about": "The 7 everyday jobs (sales replies, scraping, research, maths, parsing, decisions, storyboards). Exact answer keys, scored by code.",
                       "tasks": [{"id": t["id"], "title": _first(t["prompt"]), "group": LANE_NAME.get(t["lane"], t["lane"]), "tier": str(t.get("tier", "")), "outputs": n.get(t["id"], 0)}
                                 for t in pack if t.get("kind") != "image"]})
        # 2) decision models
        dr = _jsonl(BENCH / "results" / "planning" / "runlog.jsonl")
        n = collections.Counter(r["task"] for r in dr)
        suites.append({"id": "decision", "name": "Decision models", "about": "One choice with a known right answer: pick the design, name the main risk, check a hard limit. Options are shuffled each run.",
                       "tasks": [{"id": t["id"], "title": _first(t["state"]), "group": f"Tier {t['tier']}", "tier": str(t["tier"]), "outputs": n.get(t["id"], 0)} for t in _decision_tasks()]})
        # 3) planning & architecture
        bp = json.loads((BENCH / "bigplan" / "tasks.json").read_text())
        br = _jsonl(BENCH / "results" / "bigplan" / "runlog.jsonl")
        n = collections.Counter(r["task"] for r in br if r.get("status") == "ok")
        suites.append({"id": "planning", "name": "Planning & architecture", "about": "Long written plans and system designs. Two judges from different labs check an 8-point checklist and hard limits.",
                       "tasks": [{"id": t["id"], "title": t["title"], "group": t["area"], "tier": "", "outputs": n.get(t["id"], 0)} for t in bp["tasks"]]})
        # 4) data team (multimodal)
        vt = json.loads((BENCH / "vision" / "tasks.json").read_text())
        vr = _jsonl(BENCH / "results" / "vision" / "runlog.jsonl")
        n = collections.Counter(r["task"] for r in vr if r.get("status") == "ok")
        suites.append({"id": "datateam", "name": "Data team (files)", "about": "Scans, screenshots, PDFs, calls, video, photos and spreadsheets. Answers checked field by field against exact keys.",
                       "tasks": [{"id": t["id"], "title": _first(t["prompt"]), "group": t.get("job", ""), "tier": str(t.get("level", "")), "outputs": n.get(t["id"], 0)} for t in vt["tasks"]]})
        # 5) frontend design
        ft = json.loads((BENCH / "frontend" / "tasks.json").read_text())
        fr = _jsonl(FE_DIR / "runlog.jsonl")
        n = collections.Counter(r["task"] for r in fr if r.get("status") == "ok")
        suites.append({"id": "frontend", "name": "Frontend design", "about": "Pages built from our frontend-design and brand skills (LakeB2B, Lakestream, ESS portal). Rendered on desktop and phone, checked by code, graded by two judges from screenshots.",
                       "tasks": [{"id": t["id"], "title": t["title"], "group": t["site"], "tier": "", "outputs": n.get(t["id"], 0)} for t in ft["tasks"]]})
        return {"suites": suites}
    paths = [BENCH / "frontend" / "tasks.json", FE_DIR / "runlog.jsonl", BENCH / "pack" / "tasks.json", BENCH / "results" / "runlog.jsonl", BENCH / "results" / "planning" / "runlog.jsonl",
             BENCH / "bigplan" / "tasks.json", BENCH / "results" / "bigplan" / "runlog.jsonl", BENCH / "vision" / "tasks.json",
             BENCH / "results" / "vision" / "runlog.jsonl"]
    return _cached("index", paths, build)


def _run_row(r, **extra):
    return {"model": r.get("model"), "run": r.get("run", 1), "answered": r.get("answered"), "provider": r.get("provider"),
            "status": r.get("status"), "cost": r.get("cost_usd", r.get("cost")), "secs": r.get("seconds", r.get("secs")),
            "time": r.get("time"), **extra}


def tests_detail(suite, tid):
    tid = str(tid)[:40]
    if suite == "usecases":
        pack = {t["id"]: t for t in json.loads((BENCH / "pack" / "tasks.json").read_text())}
        t = pack.get(tid)
        if not t:
            return {"error": "No such test."}
        ob = _cached("obench", [BENCH / "obench.py"], _obench)
        out = []
        for r in _jsonl(BENCH / "results" / "runlog.jsonl"):
            if r.get("task") != tid or r.get("kind", "text") != "text":
                continue
            f = ob.outfile(tid, r["model"], r.get("run", 1))
            text = f.read_text() if f.exists() else ""
            sc, res = ob.score_text(t, text) if r.get("status") == "ok" else (None, [])
            out.append(_run_row(r, score=sc, checks=res, output=text[:20000], id_ok=(r.get("answered") or "").startswith(r["model"].split(":")[0].split("@")[0])))
        return {"suite": suite, "task": {"id": tid, "title": _first(t["prompt"]), "group": LANE_NAME.get(t["lane"], t["lane"]), "tier": t.get("tier"),
                                          "prompt": t["prompt"] + ("\n\n" + t["input"] if isinstance(t.get("input"), str) else ""),
                                          "expected": [_check_txt(c) for c in t.get("checks", [])]}, "runs": out}
    if suite == "decision":
        T = {t["id"]: t for t in _decision_tasks()}
        t = T.get(tid)
        if not t:
            return {"error": "No such test."}
        out = [_run_row(r, score=r.get("score"), answers=r.get("answers"), key=r.get("key"), error=r.get("error"),
                        id_ok=(r.get("answered") or "").startswith(r["model"].split(":")[0]))
               for r in _jsonl(BENCH / "results" / "planning" / "runlog.jsonl") if r.get("task") == tid]
        return {"suite": suite, "task": {"id": tid, "title": _first(t["state"]), "group": f"Tier {t['tier']}", "tier": t["tier"],
                                          "prompt": t["state"], "options": {"design": t["design"], "risk": t["risk"], "guard": t["guard"]},
                                          "expected": [f"design: {t['answer']}  ({t['design'][t['answer']]})", f"risk: {t['risk_answer']}  ({t['risk'][t['risk_answer']]})",
                                                       f"guard: {'yes' if t['guard_answer'] else 'no'}  ({t['guard']})"],
                                          "note": "Each run shuffles and relabels the options, so the letter that is right moves; each run row shows its own key."}, "runs": out}
    if suite == "planning":
        bp = {t["id"]: t for t in json.loads((BENCH / "bigplan" / "tasks.json").read_text())["tasks"]}
        t = bp.get(tid)
        if not t:
            return {"error": "No such test."}
        grades = {}
        for g in _jsonl(BENCH / "results" / "bigplan" / "judgments.jsonl"):
            if g.get("task") == tid and g.get("ok"):
                grades.setdefault(g["model"], {})[g["judge"]] = g
        out = []
        for r in _jsonl(BENCH / "results" / "bigplan" / "runlog.jsonl"):
            if r.get("task") != tid:
                continue
            f = BENCH / "results" / "bigplan" / "plans" / re.sub(r"[^\w.-]", "_", r["model"]) / f"{tid}.md"
            g = grades.get(r["model"], {})
            items = [sum(j["items"][i] for j in g.values()) / len(g) for i in range(len(t["checklist"]))] if g else []
            out.append(_run_row(r, score=round(sum(items) / len(items), 3) if items else None, output=f.read_text()[:30000] if f.exists() and r.get("status") == "ok" else "",
                                checks=items, judges=[{"judge": k, "note": v.get("note"), "broken": v.get("broken")} for k, v in g.items()],
                                id_ok=None))
        return {"suite": suite, "task": {"id": tid, "title": t["title"], "group": t["area"], "prompt": t["brief"], "expected": t["checklist"],
                                          "constraints": t["constraints"]}, "runs": out}
    if suite == "datateam":
        vt = {t["id"]: t for t in json.loads((BENCH / "vision" / "tasks.json").read_text())["tasks"]}
        t = vt.get(tid)
        if not t:
            return {"error": "No such test."}
        out = [_run_row(r, score=r.get("score"), output=str(r.get("answer") or "")[:20000], id_ok=None)
               for r in _jsonl(BENCH / "results" / "vision" / "runlog.jsonl") if r.get("task") == tid]
        return {"suite": suite, "task": {"id": tid, "title": _first(t["prompt"]), "group": t.get("job"), "tier": t.get("level"), "prompt": t["prompt"],
                                          "file": t.get("image") or t.get("file"), "expected": [json.dumps(t.get("answer"), ensure_ascii=False)[:4000]]}, "runs": out}
    if suite == "frontend":
        ft = {t["id"]: t for t in json.loads((BENCH / "frontend" / "tasks.json").read_text())["tasks"]}
        t = ft.get(tid)
        if not t:
            return {"error": "No such test."}
        sc = {m["model"]: next((x for x in m["per_task"] if x["task"] == tid), {}) for m in read_json(FE_DIR / "scores.json", {}).get("models", [])}
        last = {}
        for r in _jsonl(FE_DIR / "runlog.jsonl"):
            if r.get("task") == tid:
                last[r["model"]] = r
        out = []
        for m, r in last.items():
            slug = re.sub(r"[^\w.-]", "_", m)
            x = sc.get(m, {})
            d = FE_DIR / "pages" / slug / tid
            out.append(_run_row(r, score=x.get("score"), id_ok=None, fe={"slug": slug, "has_after": (d / "after.jpg").exists(), "has_shots": (d / "desk.jpg").exists(),
                        "parts": x.get("parts"), "missed": x.get("missed"), "notes": x.get("notes"), "probe": x.get("probe"), "axe": x.get("axe_serious"),
                        "overflow": x.get("overflow"), "errors": x.get("page_errors"), "checklist": x.get("checklist"), "auto": x.get("auto"), "passed": x.get("passed")},
                        output="" if r.get("status") == "ok" else f"(no page: {r.get('status')})"))
        return {"suite": suite, "task": {"id": tid, "title": t["title"], "group": t["site"], "prompt": t["brief"], "expected": t["checklist"],
                                          "note": "The same system prompt for every model: our frontend-design skill + the site's brand skill."}, "runs": out}
    return {"error": "Unknown test suite."}



# ------------------------------------------------------------------ Frontend design benchmark
FE_DIR = BENCH / "results" / "frontend"


def frontend_view():
    s = read_json(FE_DIR / "scores.json", {})
    runs = _jsonl(FE_DIR / "runlog.jsonl")
    running = subprocess.run(["pgrep", "-f", "frontend/febench.py run"], capture_output=True).returncode == 0
    tasks = json.loads((BENCH / "frontend" / "tasks.json").read_text())
    s["running"] = running
    m = re.search(r"MODELS = \[(.*?)\]", (BENCH / "frontend" / "febench.py").read_text(), re.S)
    lineup = re.findall(r'"([^"]+)"', m.group(1)) if m else []
    built = {(r["model"], r["task"]) for r in runs if r.get("status") == "ok"}
    s["lineup"] = lineup
    s["progress"] = {"pages_done": len(built), "pages_total": len(lineup) * len(tasks["tasks"]), "models_built": len({b[0] for b in built}),
                     "graded": len(_jsonl(FE_DIR / "judgments.jsonl")), "spent": round(sum(r.get("cost") or 0 for r in runs) + sum(g.get("cost") or 0 for g in _jsonl(FE_DIR / "judgments.jsonl")), 2)}
    s.setdefault("tasks", [{"id": t["id"], "title": t["title"], "site": t["site"], "stack": t["stack"]} for t in tasks["tasks"]])
    return s


def fe_file(model_slug, tid, name):
    if name not in ("desk.jpg", "phone.jpg", "after.jpg", "page.html") or not re.fullmatch(r"[\w.-]+", model_slug) or not re.fullmatch(r"F\d+", tid):
        return None
    f = (FE_DIR / "pages" / model_slug / tid / name).resolve()
    return f if f.is_file() and (FE_DIR / "pages") in f.parents else None



# ------------------------------------------------------------------ Data team: what they really use today
DT_FILE = DATA / "data_team.json"
DT_SEED = {"keys": [], "manual": [{"model": "openai/gpt-4o-mini", "via": "ChatGPT", "note": "Used in ChatGPT for documents and screenshots",
                                   "confirmed": "2026-12-08", "by": "set up in the hub"}]}


def data_team_view():
    cfg = read_json(DT_FILE, None) or DT_SEED
    use = read_json(CACHE / "usage.json", {})
    by_key = use.get("by_key") or {}
    names = sorted(set(use.get("key_names") or []) | set(by_key) | {kk for m in (use.get("models") or {}).values() for kk in m.get("keys", [])})
    live = {}
    for k in cfg.get("keys", []):
        for m, x in (by_key.get(k) or {}).items():
            y = live.setdefault(m, {"model": m, "usd": 0.0, "requests": 0, "last_seen": "", "keys": []})
            y["usd"] = round(y["usd"] + x["usd"], 4); y["requests"] += x["requests"]; y["last_seen"] = max(y["last_seen"], x["last_seen"]); y["keys"].append(k)
    if cfg.get("keys") and not by_key:   # usage cached before per-key tracking: fall back to which keys touched which model
        for m, x in (use.get("models") or {}).items():
            ks = [k for k in cfg["keys"] if k in x.get("keys", [])]
            if ks:
                live[m] = {"model": m, "usd": None, "requests": None, "last_seen": x.get("last_seen"), "keys": ks, "approx": True}
    return {"keys": cfg.get("keys", []), "manual": cfg.get("manual", []), "live": sorted(live.values(), key=lambda x: -(x["usd"] or 0)),
            "key_names": names, "usage_at": use.get("at"), "per_key_tracked": bool(by_key),
            "history": jsonl_rows("data_team_log.jsonl")[-10:][::-1]}


def data_team_save(d):
    keys = [str(k)[:120] for k in (d.get("keys") or [])][:20]
    manual = []
    for m in (d.get("manual") or [])[:10]:
        mid = str(m.get("model") or "").strip()[:120]
        if re.fullmatch(r"[\w.\-]+/[\w.\-:]+", mid):
            manual.append({"model": mid, "via": str(m.get("via") or "")[:60], "note": str(m.get("note") or "")[:200],
                           "confirmed": m.get("confirmed") or datetime.now(timezone.utc).strftime("%Y-%m-%d"), "by": str(m.get("by") or "")[:60]})
    write_json(DT_FILE, {"keys": keys, "manual": manual})
    with open(DATA / "data_team_log.jsonl", "a") as f:
        f.write(json.dumps({"at": now_iso(), "by": str(d.get("by") or "")[:60], "keys": keys, "manual": [m["model"] for m in manual]}) + "\n")
    return data_team_view()


VIS_KINDS = ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"]


def vision_pick(sc):
    """The cheapest model that passes every kind of data (same rule as the page). Logged whenever it changes."""
    best = None
    for m in sc.get("models", []):
        if m.get("reference") or str(m.get("model", "")).endswith(":free"):
            continue
        T = m.get("tracks") or {}
        if all((T.get(k) or {}).get("basic_passk") and (T.get(k) or {}).get("major_passk") and not (T.get(k) or {}).get("na") for k in VIS_KINDS):
            if best is None or (m.get("usd_per_1k") or 9e9) < (best.get("usd_per_1k") or 9e9):
                best = m
    pick = best["model"] if best else None
    hist = jsonl_rows("vision_picks.jsonl")
    if not hist or hist[-1].get("model") != pick:
        with open(DATA / "vision_picks.jsonl", "a") as f:
            f.write(json.dumps({"at": now_iso(), "model": pick, "usd_per_1k": best.get("usd_per_1k") if best else None,
                                "was": hist[-1].get("model") if hist else None}) + "\n")
        hist = jsonl_rows("vision_picks.jsonl")
    return hist[-5:][::-1]


def overview_view():
    use = read_json(CACHE / "usage.json", {})
    b = benchmark()
    models = models_view()
    return ({"benchmark_at": b["at"], "lanes": list(b["lanes"].values()),
                      "usage": {k: use.get(k) for k in ("at", "window", "total_usd", "total_requests", "credits", "daily", "team_keys", "excluded_test_usd")},
                      "new_models": [m for m in models if m["status"] == "needs"],
                      "decision_rankings": read_json(CACHE / "decision_rankings.json", {}),
                      "decision_scores": decision_scores(),
                      "stack": stack_report(), "frontier": frontier_view(), "watch": watch_view(), "bench_stats": bench_stats(), "changes": jsonl_rows("market_changes.jsonl")[-15:][::-1], "last_refresh": read_json(CACHE / "market_snapshot.json", {}).get("at"),
                      "refresh": (read_json(CACHE / "refresh_log.json", []) or [None])[-1]})


def meta_view():
    last = next((r["result"]["jev"].get("model") for r in reversed(jsonl_rows("advice_history.jsonl"))
                 if (r.get("result") or {}).get("jev", {}).get("model")), None)
    return {"jev_model": JEV_MODEL, "jev_build": last, "advisor_model": ADVISOR_MODEL, "champ_router": CHAMP_ROUTER}


def usage_models_view():
    return {k: {"usd": v.get("usd"), "requests": v.get("requests"), "by_day": v.get("by_day") or {}}
            for k, v in (read_json(CACHE / "usage.json", {}).get("models") or {}).items()}



# ------------------------------------------------------------------ Test budget (the OpenRouter testing key's spending limit)
_BUDGET = {"at": 0, "val": None}


def test_budget(force=False):
    """Limit and what's left on the testing key, checked at most every 2 minutes (a free, read-only call)."""
    if not force and _BUDGET["val"] is not None and time.time() - _BUDGET["at"] < 120:
        return _BUDGET["val"]
    k = key_from(TEST_KEY_FILE, "OPENROUTER_API_KEY")
    val = {"known": False}
    if k:
        try:
            d = http_json(f"{OR}/key", k, timeout=15).get("data") or {}
            now = datetime.now(timezone.utc)
            nxt = (now + __import__("datetime").timedelta(days=7 - now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
            lim, left = d.get("limit"), d.get("limit_remaining")
            val = {"known": True, "limit": lim, "left": None if left is None else round(max(0.0, float(left)), 2),
                   "used_week": round(float(d.get("usage_weekly") or 0), 2), "reset": d.get("limit_reset"),
                   "resets_at": nxt.strftime("%Y-%m-%dT%H:%M:%SZ") if d.get("limit_reset") == "weekly" else None,
                   "blocked": lim is not None and left is not None and float(left) < 0.05}
        except Exception as e:
            val = {"known": False, "error": str(e)[:120]}
    _BUDGET.update(at=time.time(), val=val)
    return val


def budget_block():
    """An error reply when a paid test can't run because the testing key has no budget left this week."""
    b = test_budget()
    if b.get("blocked"):
        when = b.get("resets_at") or "the next reset"
        return {"error": f"The test budget is used up for this week (${b['used_week']:.2f} spent of the ${b['limit']:g} weekly limit on the testing key). "
                         f"Nothing was started. It resets {when[:10]}; or raise the key's weekly limit on OpenRouter to test now.", "budget": b}
    return None


# ------------------------------------------------------------------ http
class H(BaseHTTPRequestHandler):
    def log_message(self, fmt, *a):
        pass

    def send(self, obj, code=200, ctype="application/json", headers=None):
        body = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return {}

    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/api/overview":
            return self.send(overview_view())
        if p == "/api/models":
            return self.send(models_view())
        if p == "/api/feedback":
            return self.send(feedback_rows()[-200:])
        if p == "/api/history":
            return self.send(jsonl_rows("advice_history.jsonl")[-200:])
        if p == "/api/jev":
            return self.send(jev_view())
        if p == "/api/hot":
            return self.send(hot_view())
        if p == "/api/market":
            return self.send(market_view())
        if p == "/api/vision":
            return self.send(vision_view())
        if p == "/api/video":
            return self.send(video_view())
        if p == "/api/meta":
            return self.send(meta_view())
        if p == "/api/tests":
            return self.send(tests_index())
        if p.startswith("/api/tests/"):
            parts = p.split("/")
            if len(parts) == 5:
                return self.send(tests_detail(parts[3], urllib.parse.unquote(parts[4])))
        if p == "/api/usage/models":
            return self.send(usage_models_view())
        if p == "/api/jev/audit":
            return self.send(jev_audit())
        if p == "/api/version":   # changes whenever the page code changes, so open tabs can offer a reload
            return self.send({"v": "-".join(str(int((STATIC / f).stat().st_mtime)) for f in ("app.js", "app.css", "index.html"))})
        if p == "/api/datateam":
            return self.send(data_team_view())
        if p == "/api/testbudget":
            return self.send(test_budget())
        if p == "/api/frontend":
            return self.send(frontend_view())
        if p.startswith("/fe/"):
            parts = p.split("/")
            f = fe_file(*parts[2:5]) if len(parts) == 5 else None
            if not f:
                return self.send({"error": "not found"}, 404)
            if f.suffix == ".html":   # model-written page: sandboxed, so it can never touch the hub or its API
                return self.send(f.read_bytes(), ctype="text/html; charset=utf-8",
                                 headers={"Content-Security-Policy": "sandbox allow-scripts allow-forms", "X-Content-Type-Options": "nosniff"})
            return self.send(f.read_bytes(), ctype="image/jpeg")
        if p == "/api/bigplan":
            return self.send(bigplan_view())
        if p == "/api/planning":
            plan_progress()
            return self.send(planning_view())
        if p.startswith("/vision-img/"):
            f = (BENCH / "vision" / "img" / p.rsplit("/", 1)[1]).resolve()
            if f.is_file() and (BENCH / "vision" / "img") in f.parents:
                return self.send(f.read_bytes(), ctype={".jpg": "image/jpeg", ".wav": "audio/wav", ".pdf": "application/pdf", ".mp4": "video/mp4", ".csv": "text/plain; charset=utf-8"}.get(f.suffix, "image/png"))
        if p == "/api/queue":
            q = read_json(DATA / "benchmark_queue.json", [])
            tested = {m["model"] for L in benchmark()["lanes"].values() for m in L["models"]}
            for x in q:  # older entries: infer the kind
                x.setdefault("kind", "job" if str(x.get("why", "")).startswith("Requested from advisor") else "model")
                x["already_tested"] = x["kind"] == "model" and x["model"] in tested and x.get("status") != "done"
                if x.get("status") == "running":
                    x["progress"] = bench_progress(x)
            return self.send(q)
        f = STATIC / ("index.html" if p in ("/", "") else p.lstrip("/"))
        if f.is_file() and STATIC in f.resolve().parents:
            ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
                     ".svg": "image/svg+xml", ".png": "image/png"}.get(f.suffix, "application/octet-stream")
            return self.send(f.read_bytes(), ctype=ctype)
        self.send({"error": "not found"}, 404)

    def do_POST(self):
        p, d = self.path, self.body()
        if p == "/api/datateam":
            return self.send(data_team_save(d))
        if p == "/api/market/action":   # switch requests and watchlist adds from the live market board
            act = d.get("action")
            if act not in ("switch", "watch", "done", "cancel") or not d.get("model"):
                return self.send({"error": "bad action"}, 400)
            row = {"at": now_iso(), "model": str(d["model"])[:120], "action": act, "to": str(d.get("to") or "")[:120] or None,
                   "save_month": d.get("save_month"), "by": str(d.get("by") or "")[:60] or None}
            with LOCK, open(DATA / "market_actions.jsonl", "a") as f:
                f.write(json.dumps(row) + "\n")
            return self.send({"ok": True, "actions": market_actions()})
        if p == "/api/planning/models":
            return self.send(plan_models(d.get("action"), d.get("model"), d.get("kind")))
        if p == "/api/planning/run":
            if budget_block():
                return self.send(budget_block(), 402)
            return self.send(plan_run(d.get("models"), bool(d.get("rerun")), str(d.get("by") or "hub")[:40]))
        if p == "/api/champ":
            try:
                return self.send(champ_ask(d.get("q"), d.get("history"), d.get("page")))
            except Exception as e:
                return self.send({"error": f"Champ couldn't reach the model: {str(e)[:120]}"}, 502)
        if p == "/api/refresh":
            return self.send(refresh("manual"))
        if p == "/api/advise":
            r = advise(d.get("task"), d.get("volume"), bool(d.get("jev")))
            if not r.get("error"):
                rec = r.get("recommendation") or {}
                row = {"id": uuid.uuid4().hex[:12], "at": now_iso(), "task": str(d.get("task") or "")[:500] if not r.get("blocked") else "(not saved: it contained sensitive data)",
                       "volume": d.get("volume"), "jev": bool(d.get("jev")), "blocked": bool(r.get("blocked")),
                       "job": r.get("label"), "confidence": r.get("confidence"), "model": rec.get("model"),
                       "monthly_usd": rec.get("monthly_usd"), "result": r}
                with LOCK, open(DATA / "advice_history.jsonl", "a") as f:
                    f.write(json.dumps(row) + "\n")
                r["history_id"] = row["id"]
            return self.send(r)
        if p == "/api/history/label":
            jobs = [j for j in (d.get("jobs") or []) if j in LANES or j == "OTHER"]
            if not jobs:
                return self.send({"error": "Pick the right job (or 'Not a tested job')."}, 400)
            ok = jsonl_update("advice_history.jsonl", str(d.get("id")), {"human_jobs": sorted(set(jobs)),
                              "labelled_by": str(d.get("by") or "anonymous")[:60], "labelled_at": now_iso()})
            if not ok:
                return self.send({"error": "That question isn't in the history any more."}, 404)
            return self.send({"ok": True})
        if p == "/api/jev/triage":
            return self.send(jev_triage(str(d.get("record")), str(d.get("question"))))
        if p == "/api/jev/triage/review":
            b = str(d.get("bucket") or "")
            if b not in TRIAGE_BUCKETS:
                return self.send({"error": "Pick a bucket."}, 400)
            ok = jsonl_update("triage.jsonl", str(d.get("id")), {"human": b, "human_by": str(d.get("by") or "anonymous")[:60],
                                                               "human_at": now_iso()})
            return self.send({"ok": ok})
        if p == "/api/history/delete":
            return self.send({"deleted": jsonl_delete("advice_history.jsonl", d.get("ids"), bool(d.get("all")))})
        if p == "/api/feedback/delete":
            return self.send({"deleted": jsonl_delete("feedback.jsonl", d.get("ids"))})
        if p == "/api/queue/delete":
            with LOCK:
                q = read_json(DATA / "benchmark_queue.json", [])
                keep = [x for x in q if not (x["model"] == d.get("model") and x.get("at") == d.get("at"))]
                if any(x.get("status") == "running" for x in q if x not in keep):
                    return self.send({"error": "That benchmark is running; delete it when it finishes."}, 409)
                write_json(DATA / "benchmark_queue.json", keep)
            return self.send({"deleted": len(q) - len(keep)})
        if p == "/api/feedback":
            try:
                row = {"id": uuid.uuid4().hex[:12], "at": now_iso(), "model": str(d["model"])[:120], "lane": str(d.get("lane") or "")[:40],
                       "rating": max(1, min(5, int(d["rating"]))), "note": str(d.get("note") or "")[:600],
                       "by": str(d.get("by") or "anonymous")[:60]}
            except (KeyError, ValueError):
                return self.send({"error": "Pick a model and a rating from 1 to 5."}, 400)
            with LOCK, open(DATA / "feedback.jsonl", "a") as f:
                f.write(json.dumps(row) + "\n")
            return self.send({"ok": True, "row": row})
        if p == "/api/queue":
            mid = str(d.get("model") or "")[:120]
            kind = "job" if d.get("kind") == "job" else "model"
            if not mid:
                return self.send({"error": "Which model?"}, 400)
            with LOCK:
                q = read_json(DATA / "benchmark_queue.json", [])
                if kind == "job" or mid not in [x["model"] for x in q if x.get("kind", "model") == "model"]:
                    q.append({"model": mid, "at": now_iso(), "by": str(d.get("by") or "anonymous")[:60],
                              "why": str(d.get("why") or "Requested from the model page")[:300], "status": "requested", "kind": kind})
                    write_json(DATA / "benchmark_queue.json", q)
            return self.send({"ok": True})
        if p == "/api/queue/run_all":
            if budget_block():
                return self.send(budget_block(), 402)
            # run several models one after another (each has its own spending cap)
            items = [x for x in (d.get("items") or []) if isinstance(x, dict) and x.get("model")][:10]
            if not items:
                return self.send({"error": "Nothing to run."}, 400)
            q = read_json(DATA / "benchmark_queue.json", [])
            if any(x.get("status") == "running" for x in q):
                return self.send({"error": "A benchmark is already running. Wait for it to finish."}, 409)
            cat = read_json(CACHE / "catalog.json", {}).get("models", {})
            todo = []
            with LOCK:
                q = read_json(DATA / "benchmark_queue.json", [])
                for it in items:
                    mid = str(it["model"])[:120]
                    if mid not in cat or "text" not in (cat[mid].get("output") or ["text"]):
                        continue
                    hit = next((x for x in q if x["model"] == mid and x.get("kind", "model") == "model"), None)
                    if not hit:
                        q.append({"model": mid, "at": now_iso(), "by": str(d.get("by") or "anonymous")[:60],
                                  "why": str(it.get("why") or "Test queue")[:300], "status": "waiting", "kind": "model"})
                    elif hit.get("status") in ("requested", "failed", "stopped", None):
                        hit["status"] = "waiting"
                    todo.append(mid)
                write_json(DATA / "benchmark_queue.json", q)

            def run_all():
                for mid in todo:
                    cur = next((x for x in read_json(DATA / "benchmark_queue.json", []) if x["model"] == mid and x.get("kind", "model") == "model"), {})
                    if cur.get("status") != "waiting":
                        continue  # stopped while waiting
                    run_benchmark(mid)
            threading.Thread(target=run_all, daemon=True).start()
            return self.send({"ok": True, "models": todo, "budget_each_usd": RUN_BUDGET_USD})
        if p == "/api/bigplan/run":
            if budget_block():
                return self.send(budget_block(), 402)
            return self.send(bigplan_run(str(d.get("by") or "hub")[:60]))
        if p == "/api/queue/stop":
            return self.send({"ok": True, "stopped": stop_benchmarks(str(d["model"])[:120] if d.get("model") else None)})
        if p == "/api/queue/run":
            if budget_block():
                return self.send(budget_block(), 402)
            mid = str(d.get("model") or "")
            q = read_json(DATA / "benchmark_queue.json", [])
            item = next((x for x in q if x["model"] == mid and x.get("kind", "model") == "model"), None)
            if not item:
                return self.send({"error": "Only model requests can run automatically. A new job needs test tasks first."}, 400)
            if item.get("status") == "running":
                return self.send({"error": "Already running."}, 409)
            if any(x.get("status") == "running" for x in q):
                return self.send({"error": "Another benchmark is running. Try again when it finishes."}, 409)
            cat = read_json(CACHE / "catalog.json", {}).get("models", {})
            if "text" not in (cat.get(mid, {}).get("output") or ["text"]):
                return self.send({"error": "Only text models can run the task pack. Image models need the Designer test."}, 400)
            threading.Thread(target=run_benchmark, args=(mid,), daemon=True).start()
            return self.send({"ok": True, "budget_usd": RUN_BUDGET_USD})
        if p == "/api/video":
            # actions: add (a person pasted it, so it counts as checked), check (approve a suggested one), remove
            mid, url, act = str(d.get("model") or ""), str(d.get("url") or "").strip(), str(d.get("action") or "add")
            if not re.match(r"^https://(www\.)?(youtube\.com/watch\?v=|youtu\.be/)[\w-]{6,}", url):
                return self.send({"error": "Paste a YouTube link (youtube.com/watch?v=… or youtu.be/…)."}, 400)
            with LOCK:
                v = videos_all()
                lst = v.setdefault(mid, [])
                hit = next((x for x in lst if x["url"] == url), None)
                by = str(d.get("by") or "anonymous")[:60]
                if act == "remove":
                    v[mid] = [x for x in lst if x["url"] != url]
                elif act == "check" and hit:
                    hit.update(status="checked", checked_by=by, checked_at=now_iso())
                elif act == "add" and not hit:
                    lst.insert(0, {"url": url, "title": str(d.get("title") or "")[:160], "channel": "", "status": "checked",
                                   "by": by, "at": now_iso()})
                write_json(DATA / "videos.json", {k: x for k, x in v.items() if x})
            return self.send({"ok": True})
        self.send({"error": "not found"}, 404)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-refresh", action="store_true")
    a = ap.parse_args()
    for d in (DATA, CACHE):
        d.mkdir(exist_ok=True)
    reset_stale_runs(); record_world_history()
    # --no-refresh only skips the startup pull; the 6-hourly refresh always runs so usage never goes stale.
    if not a.no_refresh:
        threading.Thread(target=refresh, args=("startup",), daemon=True).start()
    threading.Thread(target=refresher, daemon=True).start()
    threading.Thread(target=hot_checker, daemon=True).start()
    print(f"Champions AI Model Hub on http://localhost:{a.port}  (local only)", flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
