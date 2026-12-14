"use strict";
// ---------- tiny helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const fill = (node, ...kids) => { node.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== "")); return node; };
const api = async (path, body) => {
  const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  return r.json();
};
const money = (v, d) => v == null || isNaN(v) ? "—" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: d ?? (v < 1 ? 3 : 2), maximumFractionDigits: d ?? (v < 1 ? 3 : 2) });
const per1k = (perTask) => perTask == null ? "—" : money(perTask * 1000) + " / 1k tasks";
const int = (v) => v == null ? "—" : Number(v).toLocaleString("en-US");
const short = (id) => id ? id.split("/").pop() : "";
const ago = (iso) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const LANE_ORDER = ["SDR", "SCRAPER", "RESEARCH", "REASONING", "PARSER", "DECISION", "VIDEO", "DESIGN"];
let booted = false;
const state = { overview: null, models: [], filter: "all", search: "" };

// ---------- header shadow on scroll; section bar ----------
addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 8), { passive: true });
(function chapters() {
  const ids = ["market", "vision", "board", "quant-card", "spend"];
  const links = () => [...document.querySelectorAll("#chapters a")];
  document.addEventListener("click", (e) => {
    const a = e.target.closest("#chapters a, #hx-market"); if (!a) return;
    e.preventDefault();
    document.getElementById(a.dataset.ch)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  });
  const seen = new Map();
  const io = new IntersectionObserver((es) => {
    es.forEach((e) => { seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0); });
    const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > 0) links().forEach((l) => {
      const on = l.dataset.ch === best[0], was = l.classList.contains("on");
      l.classList.toggle("on", on);
      if (on && !was) { const bar = l.parentElement; bar.scrollTo({ left: l.offsetLeft - (bar.clientWidth - l.offsetWidth) / 2, behavior: "smooth" }); }
    });
  }, { threshold: [0, .15, .3, .5], rootMargin: "-120px 0px -35% 0px" });
  // the bar lives inside the hero; once scrolled past, pin it under the header for the rest of the Overview
  const pin = () => {
    const bar = document.getElementById("chapters"); if (!bar) return;
    let ph = document.getElementById("chapters-ph");
    if (!ph) { ph = document.createElement("div"); ph.id = "chapters-ph"; bar.before(ph); }
    const head = document.querySelector(".top")?.offsetHeight || 64;
    const ov = document.getElementById("tab-overview");
    const onOverview = ov && !ov.hidden;
    const past = onOverview;   // always floating: it never takes space in the page, it only appears while scrolling
    const end = onOverview && ov.getBoundingClientRect().bottom < head + 140;
    bar.classList.toggle("stuck", past && !end);
    bar.style.top = past ? `${head + 8}px` : "";
    ph.style.height = "0px";
  };
  // pinned bar pops in while you scroll and tucks away when you stop (stays while hovered or focused)
  let peekT = null;
  const peek = () => {
    const bar = document.getElementById("chapters"); if (!bar?.classList.contains("stuck")) return;
    bar.classList.add("peek"); clearTimeout(peekT);
    peekT = setTimeout(function hide() { if (bar.matches(":hover, :focus-within")) { peekT = setTimeout(hide, 800); return; } bar.classList.remove("peek"); }, 2200);
  };
  addEventListener("scroll", () => { pin(); peek(); }, { passive: true }); addEventListener("resize", pin); addEventListener("hashchange", () => setTimeout(pin, 50));
  // the board rows play their animation when the rows themselves come on screen
  const rowsIO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("rows-in"); rowsIO.unobserve(e.target); } }), { threshold: 0.08 });
  // sections fade in as soon as their top edge enters the screen
  const revealIO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in-view"); revealIO.unobserve(e.target); } }), { threshold: 0, rootMargin: "0px 0px -6% 0px" });
  const start = () => { const r = document.getElementById("bb-rows"); if (r) rowsIO.observe(r);
    ids.forEach((id) => { const n = document.getElementById(id); if (n) { n.classList.add("chapter"); io.observe(n); revealIO.observe(n); } }); pin(); };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();


// ---------- tabs ----------
var TS = { idx: null, suite: "usecases", task: null, model: "", q: "", cache: new Map() };
var NAV = { cur: null, tab: null, i: history.state?.navI ?? 0, hist: JSON.parse(sessionStorage.getItem("navHist") || "{}"), scroll: {} };
// clicking the top menu is a fresh start, not a detour: forget the Back trail
document.addEventListener("click", (e) => { if (e.target.closest(".tabs a")) NAV.topNav = true; }, true);
function show() {
  const tab = (location.hash || "#overview").slice(1);
  if (location.hash === "#planning") { location.replace("#overview/sheet/BIGPLAN"); return; }
  if (location.hash === "#settings") { location.replace("#account/profile"); return; }
  const known = ["overview", "models", "choose", "jev", "cirro", "small", "tests", "cost", "notes", "settings"];
  const t0 = tab.split("/")[0] === "multimodal" ? "small" : tab.split("/")[0] === "cirrologix" ? "cirro" : tab.split("/")[0], t = t0 === "account" || t0 === "admin" ? "settings" : known.includes(t0) ? t0 : "overview";
  // history: remember where the person came from (in-app only), and the scroll position of the page they left
  // every history entry gets a number, so we can tell a new visit from Back/Forward
  const prevTab = NAV.tab;
  if (prevTab) NAV.scroll[prevTab] = scrollY;
  let viaPop = false;
  const sI = history.state?.navI;
  if (sI == null) {
    if (NAV.cur !== null && NAV.cur !== tab) NAV.i += 1;
    for (const k of Object.keys(NAV.hist)) if (+k > NAV.i) delete NAV.hist[k];
    history.replaceState({ ...(history.state || {}), navI: NAV.i }, "");
  } else { viaPop = sI !== NAV.i; NAV.i = sI; }
  if (NAV.topNav) { NAV.topNav = false; NAV.hist = {}; }   // top menu: no Back pill on the page you land on
  NAV.hist[NAV.i] = tab; sessionStorage.setItem("navHist", JSON.stringify(NAV.hist));
  NAV.cur = tab; NAV.tab = t;
  // popups that live in the URL: #overview/sheet/<LANE>
  const parts = tab.split("/"), sheetLane = t === "overview" && parts[1] === "sheet" ? parts[2] : null;
  const openLane = document.querySelector(".ucs-back")?.dataset.lane;
  if (openLane && openLane !== sheetLane) ucSheet.closeCurrent?.(t !== "overview");
  if (sheetLane && openLane !== sheetLane) openSheetWhenReady(sheetLane);
  drawNavBack();
  for (const k of known) $(`#tab-${k}`).hidden = k !== t;
  $$(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === t));
  if (t === "jev" && booted) loadJev();  // labels and triage change it, so always show the latest
  if (t === "tests") openTests(tab.split("/").slice(1));
  if (t === "small" && prevTab !== "small") window.drawSmall?.();
  if (t === "cirro") window.drawCirro?.();
  if (t0 === "approve") { sessionStorage.setItem("hub.focusReq", String(parts[1] || "").split("?")[0]); location.replace("#admin/requests"); return; }   // link from the approval email
  // My account / Admin console: redraw when the section changes (not on background refreshes, so typing is never interrupted)
  if (t === "settings" && (prevTab !== "settings" || NAV.consoleSec !== tab)) { NAV.consoleSec = tab; setTimeout(() => window.drawConsole?.(t0, parts[1])); }
  if (prevTab !== t) {   // a different page: back/forward restores where they were, a new visit starts at the top
    const y = viaPop && NAV.scroll[t] != null ? NAV.scroll[t] : 0;
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "instant" }));
  }
}
function openSheetWhenReady(lane, tries = 0) {
  const tile = lane === "BIGPLAN" ? $(".uc-big:not(.uc-fe)") : lane === "FRONTEND" ? $(".uc-fe") : $(`.uc[data-lane="${lane}"]`);
  if (!state.overview || !tile) { if (tries < 40) setTimeout(() => openSheetWhenReady(lane, tries + 1), 250); return; }
  if (document.querySelector(`.ucs-back[data-lane="${lane}"]`)) return;
  ucSheet(lane, tile);
}
function openSheet(lane) { const h = `#overview/sheet/${lane}`; if (location.hash !== h) location.hash = h; }
function leaveSheet() {   // ✕, Esc, backdrop: step back if we added the entry, else just drop the popup from the URL
  const prev = NAV.hist[NAV.i - 1];
  if (prev != null && prev.split("/")[0] === "overview" && !prev.includes("/sheet/")) history.back();
  else location.replace("#overview");
}
function navLabel(h) {
  const [t, a, b, c] = (h || "overview").split("/");
  if (t === "overview" && a === "sheet") return (b === "BIGPLAN" ? "Planning & architecture" : b === "FRONTEND" ? "Frontend design" : (state.overview?.lanes || []).find((l) => l.lane === b)?.label || "use case") + " ranking";
  if (t === "tests" && b) return `Tests · ${c || b}`;
  return $(`.tabs a[data-tab="${t}"]`)?.textContent || "Overview";
}
function drawNavBack() {
  let pill = $("#navback");
  const prev = NAV.hist[NAV.i - 1], here = (NAV.cur || "overview").split("/")[0];
  const showIt = prev && (here !== "overview" || prev.split("/")[0] !== "overview");
  if (!showIt) { pill?.remove(); $("#navrow")?.remove(); document.body.classList.remove("has-navrow"); return; }
  if (!pill) pill = el("button", { type: "button", id: "navback", class: "navback", onclick: () => history.back() });
  // a slim second row of the sticky header: always visible, pushes the page down instead of covering it
  let row = $("#navrow");
  if (!row) { row = el("div", { id: "navrow", class: "navrow" }); $(".top")?.append(row); }
  if (pill.parentElement !== row) row.append(pill);
  document.body.classList.add("has-navrow");
  fill(pill, el("span", { "aria-hidden": "true" }, "←"), ` Back to ${navLabel(prev)}`);
}
addEventListener("hashchange", show);

// ---------- drawer ----------
function openDrawer(...content) {
  fill($("#drawer-body"), ...content);
  $("#drawer").hidden = false;
  $(".drawer-close").focus();
}
function closeDrawer() { $("#drawer").hidden = true; }
$$("#drawer [data-close]").forEach((b) => b.addEventListener("click", closeDrawer));
addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

// ---------- overview ----------
async function loadOverview(o) {
  o = o || await api("/api/overview");
  state.overview = o;
  const u = o.usage || {};
  $("#sync-text").textContent = u.at ? `Usage updated ${ago(u.at)}` : "Usage not loaded yet";

  drawRankings(o);
  drawStack(o);
  drawBenchBoard(o);
  drawWatch(o);
  drawQueuePanel();
}

// ---------- use case cards: one per job we benchmark; new jobs appear automatically ----------
const LANE_ICON = { SDR: "✉", SCRAPER: "⌗", RESEARCH: "⌕", REASONING: "∑", PARSER: "{ }", DECISION: "⎇", VIDEO: "▶", DESIGN: "✎" };
function useCaseCard(L, i, used) {
  const ms = (L.models || []).filter((m) => m.usd_per_task > 0);
  const opus = ms.find((m) => m.model === "anthropic/claude-opus-5.5");
  const x = L.best_usd_per_task && L.opus_usd_per_task ? Math.round(L.opus_usd_per_task / L.best_usd_per_task) : null;
  // our most-used model that was tested on this job
  const ours = used.find((u) => ms.some((m) => m.model === u.id));
  const oursRow = ours && ms.find((m) => m.model === ours.id);
  let oursLine = null;
  if (oursRow) {
    const isBest = ours.id === L.best, times = L.best_usd_per_task ? oursRow.usd_per_task / L.best_usd_per_task : 0;
    oursLine = el("div", { class: "uc-ours " + (isBest ? "good" : oursRow.passed ? "ok" : "bad") },
      el("span", { class: "small muted" }, "Our most-used model here"),
      el("strong", {}, short(ours.id)),
      el("span", { class: "small" }, isBest ? "✓ Already the best choice" : oursRow.passed ? `✓ Passed, but ${times >= 10 ? Math.round(times) : times.toFixed(1)}× the winner's cost` : "✗ Failed this job: switch"));
  }
  // pass-rate ring
  const pct = L.tested ? L.passed / L.tested : 0, R = 22, C = 2 * Math.PI * R;
  const ring = el("div", { class: "uc-ring", title: `${L.passed} of ${L.tested} models passed` });
  ring.innerHTML = `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="${R}" class="bg"/><circle cx="28" cy="28" r="${R}" class="fg" style="--c:${C};--o:${C * (1 - pct)}"/></svg><span>${L.passed}<small>/${L.tested}</small></span>`;
  // three plain bars: best model, the model we use most, Opus 5.5 (log widths so small costs stay visible)
  const trio = [["Best", L.best, L.best_usd_per_task, "win"], ours && oursRow && ours.id !== L.best ? ["Ours", ours.id, oursRow.usd_per_task, "ours"] : null,
    opus ? ["Opus 5.5", opus.model, opus.usd_per_task, "opus"] : null].filter((t) => t && t[2] > 0);
  let strip = null;
  if (trio.length > 1) {
    const vals = trio.map((t) => t[2]), lo = Math.log10(Math.min(...vals)) - 0.5, hi = Math.log10(Math.max(...vals));
    strip = el("div", { class: "uc-bars" }, el("span", { class: "small muted" }, "Cost per 1,000 tasks"),
      trio.map(([lab, id, v, c]) => el("div", { class: "uc-bar " + c, title: id },
        el("span", {}, lab), el("i", { style: `--w:${Math.max(6, 100 * (Math.log10(v) - lo) / (hi - lo))}%` }), el("b", {}, money(v * 1000, v * 1000 < 1 ? 3 : 2)))));
  }
  return el("button", { class: "lane uc", type: "button", style: `--i:${i}`, onclick: () => openLane(L), "aria-label": `${L.label}: best model ${L.best || "none"}` },
    el("div", { class: "uc-top" },
      el("span", { class: "uc-icon", "aria-hidden": "true" }, LANE_ICON[L.lane] || "◆"),
      el("div", { class: "uc-title" }, el("h3", {}, L.label), el("span", { class: "small muted" }, L.about)),
      ring),
    el("div", { class: "uc-win" },
      el("span", { class: "small muted" }, "Best value"),
      el("strong", {}, L.best ? short(L.best) : "No model passed every run"),
      el("div", { class: "uc-tags" },
        L.best ? el("span", { class: "tag" }, per1k(L.best_usd_per_task)) : null,
        x ? el("span", { class: "save" }, `${x}× cheaper than Opus 5.5`) : null)),
    strip,
    oursLine);
}

// ---------- ranking charts: one series, sorted, value at the bar end, hover tooltip, table view ----------
const parseCount = (v) => { const m = /^([\d.]+)([KMBT]?)$/.exec(v || ""); return m ? Number(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2]] || 1) : null; };
function hbars(box, rows, onPick) {
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  const tip = el("div", { class: "tip", hidden: true });
  fill(box, rows.map((r, i) => {
    const row = el("button", { type: "button", class: "hbar" + (r.mark ? " mark" : ""), style: `--i:${i}`, role: "listitem",
      "aria-label": `${i + 1}. ${r.label}: ${r.valueText}${r.sub ? ", " + r.sub : ""}`, onclick: () => onPick && onPick(r) },
      el("span", { class: "hbar-rank" }, String(i + 1)),
      el("span", { class: "hbar-label" }, el("span", { class: "hbar-name", title: r.label }, r.label), r.badge ? el("span", { class: "tag " + (r.badgeCls || "") }, r.badge) : null),
      el("span", { class: "hbar-track" }, el("i", { style: `width:${Math.max(1.5, (100 * r.value) / max)}%` })),
      el("span", { class: "hbar-val" }, r.valueText));
    row.addEventListener("pointerenter", (e) => { fill(tip, r.tip); tip.hidden = false; place(e); });
    row.addEventListener("pointermove", place);
    row.addEventListener("pointerleave", () => { tip.hidden = true; });
    return row;
  }), tip);
  function place(e) { const b = box.getBoundingClientRect(); tip.style.left = `${Math.min(e.clientX - b.left + 12, b.width - 230)}px`; tip.style.top = `${e.clientY - b.top + 14}px`; }
}
function rankTable(box, head, rows) {
  fill(box, el("table", { class: "table" }, el("thead", {}, el("tr", {}, head.map((h, i) => el("th", { class: i ? "num" : "" }, h)))),
    el("tbody", {}, rows.map((r) => el("tr", {}, r.map((c, i) => el("td", { class: i ? "num" : "" }, c)))))));
}
// ---------- watchlist (head-to-head) and quantized options ----------
const MODAL_ICON = { text: "Aa", image: "🖼", audio: "🎧", video: "🎬", file: "📄" };
function quantResult(q) {
  const B = q.bench, order = [["default", "Normal route", "qn"], ["q4", "4-bit only", "q4"], ["q8", "8-bit only", "q8"]].filter(([k]) => B[k]);
  const base = B.default;
  const cell = ([k, label, c]) => { const v = B[k], worse = base && v.passed.length < base.passed.length;
    return el("div", { class: "qres-cell" + (worse ? " worse" : "") },
      el("span", { class: "small" }, el("i", { class: "q " + c }), label),
      el("b", {}, `${v.passed.length}/${v.tested} jobs`),
      el("span", { class: "small muted" }, `${money(v.cost_per_1k, 3)} / 1k tasks · ${v.median_s}s`),
      v.providers?.length ? el("span", { class: "small muted" }, "served by " + v.providers.slice(0, 2).map(([p]) => p).join(", ")) : null); };
  let verdict = "";
  if (base && B.q4 && B.q8) {
    const lost4 = base.passed.filter((l) => !B.q4.passed.includes(l)), lost8 = base.passed.filter((l) => !B.q8.passed.includes(l));
    const cheap = [["q4", B.q4], ["q8", B.q8]].filter(([, v]) => v.passed.length >= base.passed.length).sort((a, b) => a[1].cost_per_1k - b[1].cost_per_1k)[0];
    const save = cheap ? Math.round(100 * (1 - cheap[1].cost_per_1k / base.cost_per_1k)) : 0;
    const lost = [lost4.length ? `4-bit failed ${lost4.map(laneLabel).join(", ")}` : "", lost8.length ? `8-bit failed ${lost8.map(laneLabel).join(", ")}` : ""].filter(Boolean).join("; ");
    verdict = (save >= 10 ? `Pin it to ${cheap[0] === "q4" ? "4-bit" : "8-bit"}: passed ${cheap[1].passed.length} jobs for ${save}% less than the normal route.`
      : "Not worth pinning a precision: the saving is under 10%, which is within normal price noise.")
      + (lost ? ` Careful: ${lost}, so keep the normal route for that.` : "");
  }
  return el("div", { class: "qres" }, el("div", { class: "qres-grid" }, order.map(cell)), verdict ? el("p", { class: "small qres-verdict" }, el("strong", {}, "Our test: "), verdict) : null);
}
function drawChanges(o) {
  const box = $("#changes"); if (!box) return;
  const C = o.changes || [];
  const ICON = { market_new: ["★", "new"], market_up: ["↑", "ok"], market_out: ["↓", ""], team_new: ["＋", "best"], newer: ["⟳", "new"] };
  $("#changes-at").textContent = o.last_refresh ? `Last checked ${o.last_refresh.slice(0, 16).replace("T", " ")} UTC · checks every 6 hours` : "";
  fill(box, C.length ? C.map((e, i) => el("div", { class: "chg", style: `--i:${i}` },
    el("span", { class: "chg-ic tag " + (ICON[e.type] || ["•", ""])[1], "aria-hidden": "true" }, (ICON[e.type] || ["•"])[0]),
    el("span", {}, e.text), el("span", { class: "small muted" }, e.at.slice(0, 10))))
    : el("p", { class: "small muted", style: "margin:0" }, "Watching started today. Each refresh compares the market's top 10, the team's top models and new releases with the last check, and anything that moves shows up here."));
}

function drawWatch(o) {
  const W = o.watch || {};
  $("#watch-at").textContent = W.endpoints_at ? `Provider prices checked ${W.endpoints_at.slice(0, 10)}` : "";
  fill($("#watch-cards"), (W.watch || []).map((w) => {
    const A = w.a, B = w.b;
    const row = (label, va, vb, fmt, better, note) => {
      const win = better && va != null && vb != null && va !== vb ? (better === "high" ? (va > vb ? "a" : "b") : (va < vb ? "a" : "b")) : null;
      const max = Math.max(va || 0, vb || 0) || 1;
      const cell = (v, side) => el("div", { class: "h2h-cell" + (win === side ? " win" : "") },
        el("b", {}, v == null ? "—" : fmt(v)), better && v != null ? el("span", { class: "h2h-bar" }, el("i", { style: `--w:${100 * v / max}%` })) : null);
      return el("div", { class: "h2h-row" }, el("span", { class: "h2h-label" }, label, note ? el("small", {}, note) : null), cell(va, "a"), cell(vb, "b"));
    };
    const mods = (m, other) => el("div", { class: "mods" }, ["text", "image", "file", "audio", "video"].map((k) =>
      el("span", { class: "mod" + ((m.quant?.modalities || m.input || []).includes(k) ? " on" : "") + (other && (m.quant?.modalities || m.input || []).includes(k) && !(other.quant?.modalities || other.input || []).includes(k) ? " only" : ""), title: k },
        el("span", { "aria-hidden": "true" }, MODAL_ICON[k]), k)));
    const ext = (m, k) => m.external?.[k] ?? null;
    const status = (m) => m.tested ? `Passed ${m.passes.length} of 7 of our jobs` : m.queued ? "Benchmark requested" : "Not in our benchmark yet";
    const blended = (m) => m.in_per_m != null ? (3 * m.in_per_m + m.out_per_m) / 4 : null;
    const cheaperPct = B && blended(A) && blended(B) ? Math.round(100 * (1 - blended(A) / blended(B))) : null;
    const btn = benchControl(A.model, `Watchlist (${w.by}): ${w.why}`);
    return el("div", { class: "card h2h" },
      el("div", { class: "h2h-top" },
        el("p", { class: "small", style: "margin:0" }, w.why)),
      el("div", { class: "h2h-row h2h-head" }, el("span"),
        el("div", { class: "h2h-name a" }, el("strong", {}, A.name), el("span", { class: "small muted" }, A.model.split("/")[0] + (A.usage ? " · we use it" : " · we don't use it yet"))),
        B ? el("div", { class: "h2h-name b" }, el("strong", {}, B.name), el("span", { class: "small muted" }, B.model.split("/")[0] + (B.usage ? ` · we use it (${money(B.usage.usd, 2)}/30d)` : " · not used"))) : null),
      row("Intelligence index", ext(A, "index"), ext(B, "index"), String, "high", "Artificial Analysis, outside score"),
      row("Input price", A.in_per_m, B?.in_per_m, (v) => `$${v}`, "low", "per 1M tokens"),
      row("Output price", A.out_per_m, B?.out_per_m, (v) => `$${v}`, "low", "per 1M tokens"),
      row("Context", A.context, B?.context, (v) => `${(v / 1e6).toFixed(2)}M`, "high", "tokens it can read at once"),
      ext(A, "latency_p50_s") ? row("Speed", ext(A, "tok_per_s"), ext(B, "tok_per_s"), (v) => `${v} tok/s`, "high", `p50 latency ${ext(A, "latency_p50_s")}s`) : null,
      el("div", { class: "h2h-row" }, el("span", { class: "h2h-label" }, "Reads", el("small", {}, "highlighted = only this one")), mods(A, B), B ? mods(B, A) : null),
      el("div", { class: "h2h-row" }, el("span", { class: "h2h-label" }, "Our test"), el("div", { class: "h2h-cell" }, status(A)), B ? el("div", { class: "h2h-cell" }, status(B)) : null),
      el("div", { class: "h2h-verdict" },
        el("p", { style: "margin:0" }, el("strong", {}, "So what: "),
          `${A.name} scores ${ext(A, "index") ?? "?"} vs ${ext(B, "index") ?? "?"} on the outside index`,
          cheaperPct != null ? ` and costs about ${Math.abs(cheaperPct)}% ${cheaperPct >= 0 ? "less" : "more"} per token` : "",
          `. It also reads audio and video, which ${B?.name || "the other model"} can't. `,
          A.quant && !A.quant.open_weights ? "It's a closed Google model, so there is no quantized version to buy; the cheaper route is Google's own lower-price tier or batch. " : "",
          A.tested ? "" : "The outside score isn't our work: run it on our 8 jobs before switching anything."),
        btn, el("div", { class: "links" },
          el("a", { class: "btn btn-ghost btn-small", href: w.source_url, target: "_blank", rel: "noopener" }, "Compare on OpenRouter"))));
  }));
  // quantized options
  const Q = W.quant || [];
  const G = [["4-bit", "q4"], ["6-8-bit", "q8"], ["16-bit", "q16"], ["not stated", "qn"]];
  drawQuantTable(Q.filter((q) => q.routes?.routes?.length), W.endpoints_at);
  $("#quant-take").textContent = Q.length ? "How to read: each bar is what last month's real traffic for that model would have cost at one provider, split into new input, cached input (repeated prompt text the provider has already seen, billed far cheaper) and output. "
    + "The dashed line is what we actually paid. The cached share is estimated from our bill, so treat totals as ±20%. A provider only discounts input it cached itself, so pinning one provider keeps the cache warm. "
    + "✓ = that provider was re-tested on our 7 jobs and passed them. Precision (4-bit / 8-bit) is shown per provider; it matters less than the provider's price." : "No provider data yet: press Update now.";
}
// compact table: one row per model we pay for, click a row to see every provider
let qAllRows = false, qExpanded = null;
function quantPlan(q) {
  const R = q.routes, seen = new Set();
  const routes = R.routes.filter((r) => { const k = r.provider + r.quant; if (seen.has(k)) return false; seen.add(k); return true; });
  const cheapest = routes[0], tested = routes.find((r) => r.tested && r.tested.jobs === r.tested.of && r.total <= R.paid * 0.9);
  const pick = tested || cheapest, save = Math.max(0, R.paid - pick.total);
  const kind = save >= 1 && save / R.paid >= 0.1 ? (pick.tested ? "pin" : "test") : save / R.paid >= 0.1 ? "small" : "ok";
  return { R, routes, pick, save, kind };
}
function drawQuantTable(Q, at) {
  const rows = Q.map((q) => ({ q, ...quantPlan(q) })).sort((a, b) => b.save - a.save);
  const total = rows.filter((r) => r.kind === "pin" || r.kind === "test").reduce((a, r) => a + r.save, 0);
  const shown = qAllRows ? rows : rows.slice(0, 6);
  const maxPaid = Math.max(...rows.map((r) => r.R.paid), 1e-9);
  const VERD = { pin: ["Pin it", "qv-pin"], test: ["Test, then pin", "qv-test"], small: ["Not worth it", "qv-none"], ok: ["Already cheap", "qv-none"] };
  const prec = (r) => r.bits ? `${r.bits}-bit` : "?";
  fill($("#quant-rows"),
    el("div", { class: "qt-sum" },
      el("span", { class: "live-dot", "aria-hidden": "true" }),
      el("b", {}, `~${money(total, 0)}/mo`), " possible by choosing the provider for ", el("b", {}, `${rows.filter((r) => r.kind === "pin" || r.kind === "test").length}`), ` of the ${rows.length} open-weight models we pay for (closed models cost the same everywhere)`,
      el("span", { class: "small muted" }, ` · provider prices checked ${agoTxt(at)} · live every 30 min`)),
    el("div", { class: "qt", role: "table", "aria-label": "Cheapest provider per model" },
      el("div", { class: "qt-r qt-h small", role: "row" }, ["Model", "Paid, 30 days", "Paid vs cheapest route", "Cheapest route", "Saving / mo", "Verdict"].map((h) => el("span", { role: "columnheader" }, h))),
      shown.map((r) => {
        const open = qExpanded === r.q.model, v = VERD[r.kind];
        return [el("button", { type: "button", class: "qt-r" + (open ? " open" : ""), role: "row", "aria-expanded": String(open),
            onclick: () => { qExpanded = open ? null : r.q.model; drawWatch(state.overview); } },
          el("span", { class: "qt-m" }, el("b", {}, short(r.q.model)), el("small", { class: "muted" }, `${r.routes.length} providers`)),
          el("span", { class: "num" }, money(r.R.paid, 2)),
          el("span", { class: "qt-bars", title: `paid ${money(r.R.paid, 2)} · ${r.pick.provider} ${money(r.pick.total, 2)}` },
            el("i", { class: "p", style: `--w:${100 * r.R.paid / maxPaid}%` }), el("i", { class: "c", style: `--w:${100 * r.pick.total / maxPaid}%` })),
          el("span", { class: "qt-route" }, el("b", {}, r.pick.provider), el("span", { class: "qc-prec" }, prec(r.pick)),
            r.pick.tested ? el("span", { class: "qc-tested", title: "passed our 7 jobs on this provider" }, "✓") : null, el("small", { class: "muted" }, ` ${money(r.pick.total, 2)}`)),
          el("span", { class: "num qt-save" + (r.save >= 1 ? " qt-big" : "") }, r.save >= 0.01 ? money(r.save, r.save < 10 ? 2 : 0) : "—"),
          el("span", { class: "qt-v " + v[1] }, v[0], el("span", { class: "qt-chev", "aria-hidden": "true" }, open ? "▴" : "▾"))),
          open ? quantCard(r.q, 0) : null];
      }).flat()),
    rows.length > 6 ? el("button", { type: "button", class: "tb-more", onclick: () => { qAllRows = !qAllRows; drawWatch(state.overview); } }, qAllRows ? "Show top 6" : `Show all ${rows.length} models`) : null);
}
let qOpen = new Set();
function quantCard(q, i) {
  const R = q.routes, seen = new Set();
  const routes = R.routes.filter((r) => { const k = r.provider + r.quant; if (seen.has(k)) return false; seen.add(k); return true; });
  const cheapest = routes[0], tested = routes.find((r) => r.tested && r.tested.jobs === r.tested.of);
  const save = R.paid - cheapest.total, savePct = save / Math.max(R.paid, 1e-9);
  const prec = (r) => r.bits ? `${r.bits}-bit` : "precision not stated";
  let tone = "ok", head;
  if (save >= 1 && savePct >= 0.1) {
    const pick = tested && tested.total <= R.paid * 0.9 ? tested : cheapest;
    tone = "act";
    head = [el("b", {}, `Pin to ${pick.provider} (${prec(pick)}): `), `about ${money(pick.total, 2)} a month instead of ${money(R.paid, 2)}, saving ~${money(R.paid - pick.total, 0)}/mo. `,
      pick.tested ? el("span", { class: "qv-ok" }, `✓ passed ${pick.tested.jobs}/${pick.tested.of} of our jobs on this provider`) : el("span", { class: "qv-warn" }, "Not tested on our jobs yet: test before pinning.")];
  } else {
    head = savePct < 0.1 ? [el("b", {}, "No action: "), `we already pay close to the cheapest provider (${cheapest.provider}, ~${money(cheapest.total, 2)}).`]
      : [el("b", {}, "Not worth it: "), `pinning to ${cheapest.provider} would save only ~${money(save, 2)}/mo at this volume.`];
  }
  const shown = qOpen.has(q.model) ? routes : routes.slice(0, 6);
  const max = Math.max(R.paid, ...shown.map((r) => r.total)) * 1.04;
  const tok = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : `${Math.round(n / 1e3)}K`;
  const seg = (v, cls, label, price) => v > 0 ? el("i", { class: "qs " + cls, style: `flex:${v}`, title: `${label}: ${money(v, 2)}${price != null ? ` (at $${price}/1M)` : ""}` }) : null;
  return el("div", { class: "qcard", style: `--i:${i}` },
    el("div", { class: "qc-head" },
      el("div", {}, el("strong", { class: "qc-name" }, short(q.model)),
        el("div", { class: "small muted" }, `${money(R.paid, 2)} paid in 30 days · ${tok(R.in_tokens)} input + ${tok(R.out_tokens)} output tokens · ~${Math.round(100 * R.cached_share)}% of input cached · ${routes.length} providers`)),
      el("div", { class: "qc-verdict " + tone }, head)),
    el("div", { class: "qc-chart", role: "list", "aria-label": `Cost of our traffic at each provider for ${short(q.model)}` },
      el("div", { class: "qc-paid", style: `left:calc(var(--qlab) + (100% - var(--qlab) - 64px) * ${R.paid / max})` }, el("span", {}, `we paid ${money(R.paid, 2)}`)),
      shown.map((r) => el("div", { class: "qc-row" + (r === cheapest ? " best" : ""), role: "listitem",
          "aria-label": `${r.provider}, ${prec(r)}: ${money(r.total, 2)} a month${r.tested ? ", tested on our jobs" : ""}` },
        el("span", { class: "qc-lab" }, el("b", {}, r.provider), el("span", { class: "qc-prec b" + (r.bits || 0) }, r.bits ? `${r.bits}-bit` : "?"),
          r.tested ? el("span", { class: "qc-tested", title: `Passed ${r.tested.jobs}/${r.tested.of} of our jobs` }, "✓") : null),
        el("span", { class: "qc-track" }, el("span", { class: "qc-bar", style: `width:${100 * r.total / max}%` },
          seg(r.uncached, "s-in", "New input", r.prices[0]), seg(r.cached, "s-cache", "Cached input", r.prices[1]), seg(r.output, "s-out", "Output", r.prices[2]))),
        el("span", { class: "qc-val" + (r.total < R.paid * 0.9 ? " cheaper" : r.total > R.paid * 1.1 ? " dearer" : "") }, money(r.total, r.total < 10 ? 2 : 0))))),
    routes.length > 6 ? el("button", { type: "button", class: "tb-more", onclick: () => { qOpen.has(q.model) ? qOpen.delete(q.model) : qOpen.add(q.model); drawWatch(state.overview); } },
      qOpen.has(q.model) ? "Show the 6 cheapest" : `Show all ${routes.length} providers`) : null,
    q.bench ? el("details", { class: "qc-bench" }, el("summary", { class: "small" }, "Our precision test (4-bit vs 8-bit vs normal route)"), quantResult(q)) : null);
}
// ---------- live market watch: our spend vs the world's usage ----------
let mkTimer = null;
const agoTxt = (iso) => { if (!iso) return ""; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
async function loadMarket() {
  try { const m = await (await fetch("/api/market")).json(); state.market = m; drawMarket(m); } catch (e) { /* keep last */ }
  clearTimeout(mkTimer); mkTimer = setTimeout(loadMarket, 60000);
}
let mkTab = "all", mkSel = null, mkPrev = new Map(), mkAll = false;
const byDay = (u) => u?.by_day ? Object.keys(u.by_day).sort().map((k) => u.by_day[k]) : [];
const SIGNAL = {
  waste: { k: "SWITCH", cls: "sell", why: (r) => r.save_month ? `Switch: ${short(r.cheaper)} passed the same tests for less. Moving over saves ${money(r.save_month, 2)}/month.` : `World usage is falling (${r.change}% this week) while we still pay for it.` },
  missing: { k: "BENCHMARK", cls: "buy", why: (r) => `Benchmark it: rising in world usage (${r.change > 0 ? "+" : ""}${r.change}% this week, #${r.world_rank}) and we don't use it. ${r.tested ? `Passed ${r.passes}/7 of our jobs.` : "Benchmark it on our jobs first."}` },
  aligned: { k: "OPEN", cls: "hold", why: (r) => `Open position: we use it and the world does too (#${r.world_rank}). Nothing cheaper passed the same tests, so keep it.` },
  ours: { k: "OPEN", cls: "hold", why: () => "Open position: it passed our tests and nothing cheaper beats it, so keep it." },
  world: { k: "WATCH", cls: "watch", why: (r) => `World #${r.world_rank}, ${r.change > 0 ? "+" : ""}${r.change ?? 0}% this week. ${r.tested ? `Passed ${r.passes}/7 of our jobs.` : "Not tested by us."}` },
};
const actLabel = (a) => a.action === "switch" ? "switch requested" : a.action === "done" ? "switched" : a.action === "watch" ? "watching" : "";
const ticker = (id) => { const t = short(id).split(":")[0].split("-"); let named = false;
  return t.map((w, i) => i === 0 ? w.slice(0, 4) : /\d/.test(w) ? w : (named ? w[0] : (named = true, w.slice(0, 4)))).join("-").toUpperCase().slice(0, 16); };
function spark(vals, cls) {
  if (!vals || vals.length < 2) return el("span", { class: "tb-spark none" }, "—");
  const W = 70, H = 20, mx = Math.max(...vals), mn = Math.min(...vals), sc = (v) => mx === mn ? H / 2 : H - 2 - (H - 4) * (v - mn) / (mx - mn);
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "polyline");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "tb-spark " + cls); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("points", vals.map((v, i) => `${(W * i / (vals.length - 1)).toFixed(1)},${sc(v).toFixed(1)}`).join(" ")); svg.append(path); return svg;
}
function drawMarket(M) {
  if (!$("#mk-book")) return;
  mkReel.M = M; queueMicrotask(mkAfterDraw);
  const rows = (M.rows || []).map((r) => ({ ...r, sig: SIGNAL[r.flag] || SIGNAL.world, sm: state.models.find((m) => m.id === r.model), act: (M.actions || {})[r.model] }))
    .map((r) => r.flag === "waste" && !(r.save_month >= 1) && (r.change ?? 0) > -15 ? { ...r, sig: SIGNAL.aligned } : r);   // a $0 saving is not a reason to switch
  const pct = (v) => `${Math.round(100 * v)}%`, chg = (c) => c == null ? "—" : `${c > 0 ? "▲" : c < 0 ? "▼" : "•"} ${Math.abs(c)}%`;
  fill($("#mk-at"), el("i", {}), `Live · world checked ${agoTxt(M.checked_at)} · refresh 30 min`);
  $("#mk-sub").textContent = `World usage = tokens processed on OpenRouter in the week of ${M.week || "—"}. Our spend = what Champions Group paid in the last 30 days (${money(M.spend, 0)} total). SWITCH = a cheaper model passed the same tests, request the switch; OPEN = in use and still the best value, keep it; BENCHMARK = rising in the world and not tested by us, run a test; WATCH = in the world top 10, add it to the watchlist. Recommendations come from our own benchmark, not from popularity alone.`;
  // portfolio strip
  const mover = [...rows].filter((r) => r.change != null).sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0];
  const sells = rows.filter((r) => r.sig.k === "SWITCH"), buys = rows.filter((r) => r.sig.k === "BENCHMARK");
  fill($("#mk-stats"),
    [["AI SPEND, LAST 30 DAYS", money(M.spend, 2), `${rows.filter((r) => r.usd).length} models in use`, ""],
     ["POSSIBLE SAVINGS", money(M.summary?.save_month ?? M.waste_usd, 2) + "/mo", `${M.summary?.switch ?? sells.length} models to switch · ${Object.values(M.actions || {}).filter((x) => x.action === "switch").length} requested`, "up"],
     ["ON POPULAR MODELS", pct(M.aligned_share || 0), "of our spend is on world top-10 models", ""],
     ["BIGGEST CHANGE THIS WEEK", mover ? chg(mover.change) : "—", mover ? `${short(mover.model)} world usage` : "", mover?.change > 0 ? "up" : "down"],
     ["MODELS TO TEST", String(buys.length), buys.map((r) => short(r.model)).slice(0, 2).join(", ") || "none", ""]]
      .map(([k, v, sub, c]) => el("div", { class: "tb-kpi" }, el("span", {}, k), el("b", { class: c }, v), el("small", {}, sub))));
  // tabs
  const TABS = [["all", "All models"], ["ours", "In use"], ["sell", "Switch"], ["buy", "Test / watch"]];
  const keep = (r) => mkTab === "all" || (mkTab === "ours" ? r.usd > 0 : mkTab === "sell" ? r.sig.k === "SWITCH" : ["BENCHMARK", "WATCH"].includes(r.sig.k));
  fill($("#mk-tabs"), TABS.map(([k, l]) => el("button", { type: "button", role: "tab", class: "tb-tab" + (mkTab === k ? " on" : ""), "aria-selected": String(mkTab === k),
    onclick: () => { mkTab = k; drawMarket(M); } }, l, el("small", {}, String(rows.filter((r) => { const t = mkTab; mkTab = k; const ok = keep(r); mkTab = t; return ok; }).length)))));
  // order book
  const list = rows.filter(keep);
  if (!mkSel || !rows.some((r) => r.model === mkSel)) mkSel = (sells.sort((a, b) => (b.save_month || 0) - (a.save_month || 0))[0] || rows[0])?.model;
  const maxUsd = Math.max(...rows.map((r) => r.usd || 0), 1);
  fill($("#mk-book"), el("thead", {}, el("tr", {}, ["Model", "World rank", "World use / wk", "Change", "Trend", "Our spend (30d)", "Action"].map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, (mkAll ? list : list.slice(0, 8)).map((r, i) => {
      const prev = mkPrev.get(r.model), flash = prev && prev !== JSON.stringify([r.change, r.usd, r.world_rank]) ? " flash" : "";
      const trail = (r.trail || []).map((x) => 11 - x);
      return Object.assign(el("tr", { class: (mkSel === r.model ? "sel" : "") + flash, style: `--i:${i}`, tabindex: 0,
        onclick: () => { mkSel = r.model; mkReel.manual = true; drawMarket(M); }, onkeydown: (e) => { if (e.key === "Enter") { mkSel = r.model; mkReel.manual = true; drawMarket(M); } } },
        el("td", { class: "sym" }, el("b", {}, short(r.model)), el("small", {}, r.model.split("/")[0] + (r.act ? ` · ${actLabel(r.act)}` : ""))),
        el("td", { class: "num" }, r.world_rank ? `#${r.world_rank}` : "—", r.prev_rank && r.prev_rank !== r.world_rank ? el("small", { class: r.prev_rank > r.world_rank ? "up" : "down" }, r.prev_rank > r.world_rank ? ` ↑${r.prev_rank - r.world_rank}` : ` ↓${r.world_rank - r.prev_rank}`) : null),
        el("td", { class: "num" }, r.world_tokens || "—"),
        el("td", { class: "num " + (r.change > 0 ? "up" : r.change < 0 ? "down" : "") }, chg(r.change)),
        el("td", {}, spark(trail.length > 1 ? trail : byDay(r.sm?.usage).slice(-14), r.change < 0 ? "down" : "up")),
        el("td", { class: "pos" }, r.usd ? [el("b", {}, money(r.usd, r.usd < 10 ? 2 : 0)), el("span", { class: "pbar" }, el("i", { style: `--w:${100 * r.usd / maxUsd}%` })), el("small", {}, pct(r.our_share))] : el("small", {}, "we don't use it")),
        el("td", { class: "act" }, el("div", { class: "act-in" }, el("b", { class: "sig " + r.sig.cls }, r.sig.k), r.sig.k === "SWITCH" && r.save_month >= 1 ? el("span", { class: "tb-save" }, `save ${money(r.save_month, 0)}/mo`) : null))), { __model: r.model });
    })));
  // keep the top of the page short: 8 rows, the rest on demand
  let more = $("#mk-more");
  if (!more) { more = el("button", { id: "mk-more", type: "button", class: "tb-more" }); $("#mk-book").closest(".tb-book").append(more); }
  more.hidden = list.length <= 8;
  more.textContent = mkAll ? "Show top 8" : `Show all ${list.length}`;
  more.onclick = () => { mkAll = !mkAll; drawMarket(M); };
  rows.forEach((r) => mkPrev.set(r.model, JSON.stringify([r.change, r.usd, r.world_rank])));
  // detail panel
  const r = rows.find((x) => x.model === mkSel);
  if (r) {
    const sm = r.sm || {}, inP = r.in_per_m ?? sm.in_per_m, outP = r.out_per_m ?? sm.out_per_m;
    const post = async (action, extra = {}) => {
      const res = await (await fetch("/api/market/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: r.model, action, ...extra }) })).json();
      if (res.actions) { M.actions = res.actions; drawMarket(M); toast?.(action === "switch" ? "Switch requested" : action === "watch" ? "Added to the watchlist" : action === "done" ? "Marked as switched" : "Cleared"); }
    };
    const A = r.act;
    const action = r.sig.k === "SWITCH" && r.cheaper ? (
        A?.action === "done" ? el("div", { class: "sd-state ok" }, `✓ Switched to ${short(A.to || r.cheaper)} · ${A.at.slice(0, 10)}`, el("button", { type: "button", class: "linkish", onclick: () => post("cancel") }, "undo"))
        : A?.action === "switch" ? el("div", { class: "sd-acts" }, el("div", { class: "sd-state" }, `Switch to ${short(A.to || r.cheaper)} requested ${A.at.slice(0, 10)}`),
            el("button", { type: "button", class: "btn tb-btn sell", onclick: () => post("done", { to: r.cheaper }) }, "Mark as switched ✓"),
            el("button", { type: "button", class: "linkish", onclick: () => post("cancel") }, "cancel request"))
        : el("div", { class: "sd-acts" }, el("button", { type: "button", class: "btn tb-btn sell", onclick: () => post("switch", { to: r.cheaper, save_month: r.save_month }) }, `Request switch to ${short(r.cheaper)}`),
            el("button", { type: "button", class: "linkish", onclick: () => openModel(r.cheaper) }, `What is ${short(r.cheaper)}?`)))
      : r.sig.k === "BENCHMARK" && !r.tested ? benchControl(r.model, `Rising in world usage: #${r.world_rank}, ${chg(r.change)} this week`, { compact: true })
      : r.sig.k === "WATCH" ? (A?.action === "watch" ? el("div", { class: "sd-state" }, `On the watchlist since ${A.at.slice(0, 10)}`, el("button", { type: "button", class: "linkish", onclick: () => post("cancel") }, "remove"))
          : el("div", { class: "sd-acts" }, el("button", { type: "button", class: "btn tb-btn", onclick: () => post("watch") }, "Add to watchlist"), !r.tested ? benchControl(r.model, `World #${r.world_rank}`, { compact: true }) : null))
      : el("button", { type: "button", class: "btn tb-btn", onclick: () => state.models.find((m) => m.id === r.model) && openModel(r.model) }, "Open model details");
    fill($("#mk-side"),
      el("div", { class: "sd-top" }, el("b", { class: "sd-sym" }, short(r.model)), el("b", { class: "sig " + r.sig.cls }, r.sig.k)),
      el("div", { class: "sd-name" }, r.model),
      el("div", { class: "sd-big " + (r.change > 0 ? "up" : r.change < 0 ? "down" : "") }, r.world_rank ? `#${r.world_rank}` : "Not in top 10", el("small", {}, r.world_rank ? `  ${chg(r.change)} this week` : "")),
      el("dl", { class: "sd-dl" },
        el("dt", {}, "World usage"), el("dd", {}, r.world_tokens ? `${r.world_tokens} tokens a week` : "—"),
        el("dt", {}, "Price in / out"), el("dd", {}, inP != null ? `$${inP} / $${outP} per 1M` : "—"),
        el("dt", {}, "Our spend, 30 days"), el("dd", {}, r.usd ? `${money(r.usd, 2)} · ${pct(r.our_share)} of total` : "we don't use it"),
        el("dt", {}, "Our benchmark"), el("dd", {}, r.tested === false ? "not tested" : r.passes != null ? `passed ${r.passes}/7 jobs` : sm.bench ? "tested" : "—")),
      r.usd && byDay(sm.usage).length ? el("div", { class: "sd-chart" }, el("span", {}, "Our daily spend, 30 days"), spark(byDay(sm.usage).slice(-30), "up big")) : null,
      el("p", { class: "sd-why" }, r.sig.why(r)), action);
  }
}

// ---------- multimodal benchmark for the data team: models read our kind of documents ----------
let visPoll = null, visLast = "";
const VIS_ICON = { table: "▦", card: "▭", invoice: "₹", chart: "▮", emails: "@", form: "☑" };
const VIS_SHORT = { table: "Tables", card: "Cards", invoice: "Invoices", chart: "Charts", emails: "Emails", form: "Forms" };
async function loadVision() {
  try {
    const v = await (await fetch("/api/vision")).json();
    const sig = JSON.stringify([v.updated, v.models?.map((m) => m.calls)]);
    if (!state.datateam) state.datateam = await api("/api/datateam").catch(() => null);
    if (sig !== visLast) { visLast = sig; state.vision = v; drawVision(v); }
    clearTimeout(visPoll); visPoll = setTimeout(loadVision, v.running ? 15000 : 120000);
  } catch (e) { /* keep the last view */ }
}
const VIS_TYPES = [
  { k: "docs", icon: "🧾", label: "Scanned documents", what: "invoices, business cards, lead tables, charts, forms, email lists" },
  { k: "screens", icon: "🖥", label: "Screenshots", what: "company websites, profile pages, BI dashboards" },
  { k: "pdf", icon: "📑", label: "PDF files", what: "attendee lists, multi-page reports, tables across pages" },
  { k: "audio", icon: "🎙", label: "Calls & voicemails", what: "voicemails, fast accents, noisy calls with corrections" },
  { k: "video", icon: "🎬", label: "Video", what: "dashboard recordings, webinar clips with voice-over, scrolling CRM" },
  { k: "photos", icon: "📷", label: "Photos", what: "event badges, whiteboard notes, shop signs at an angle" },
  { k: "sheets", icon: "📊", label: "Spreadsheets", what: "lead CSVs, messy duplicates, reconciling two lists" },
];
const isChat = (id) => id.startsWith("openai/");
function visLightbox(v, type) {
  const T = VIS_TYPES.find((t) => t.k === type), ts = v.tasks.filter((t) => (v.modality[t.job] || t.job) === type);
  const media = (t) => t.image.endsWith(".wav") ? el("audio", { controls: true, preload: "none", src: `/vision-img/${t.image}` })
    : t.image.endsWith(".mp4") ? el("video", { controls: true, preload: "metadata", muted: false, src: `/vision-img/${t.image}`, style: "width:100%;border-radius:10px" })
    : t.image.endsWith(".csv") ? el("pre", { class: "vis-csv" }, "loading…", (() => { const pre = document.createElement("span"); fetch(`/vision-img/${t.image}`).then((r) => r.text()).then((x) => { pre.parentNode.textContent = x; }); return pre; })())
    : t.image.endsWith(".pdf") ? el("a", { class: "btn btn-ghost btn-small", href: `/vision-img/${t.image}`, target: "_blank", rel: "noopener" }, "Open the PDF")
    : el("img", { src: `/vision-img/${t.image}`, alt: `${v.jobs[t.job]}, level ${t.level}`, loading: "lazy" });
  const dlg = el("dialog", { class: "vis-dlg", "aria-label": T.label },
    el("div", { class: "vis-dlg-head" }, el("h3", {}, `${T.icon} ${T.label}: what the models were given`), el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => dlg.close() }, "Close")),
    el("div", { class: "vis-dlg-grid" }, ts.map((t) => el("figure", {}, media(t),
      el("figcaption", {}, el("strong", {}, `${v.jobs[t.job]} · level ${t.level}`), el("span", {}, t.prompt.replace(/ Reply with JSON only.*$/, "")))))));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}
function drawVision(v) {
  const box = $("#vis-map"); if (!box) return;
  const used = new Map(state.models.filter((m) => m.usage).map((m) => [m.id, m.usage.usd]));
  const modOf = (j) => (v.modality || {})[j] || "docs";
  // Deep's rules: each data type is a track; tiers 1-3 with pass^k over 3 runs; gaps are N/A
  const ms = (v.models || []).map((m) => {
    const T = {};
    VIS_TYPES.forEach(({ k }) => {
      const R = m.tracks?.[k];
      if (!R || R.na || !R.tiers) return;
      const ti = R.tiers, t1 = ti[1] || ti["1"], t3 = ti[3] || ti["3"];
      const costs = [R.usd_basic_1k, R.usd_major_1k].filter((c) => c != null);
      const minRuns = Math.min(...Object.values(ti).map((t) => t.runs));
      T[k] = { passed: R.basic_passk && R.major_passk, basic: R.basic_passk, major: R.major_passk, some: R.basic_passk || !!t1?.passk,
        floorFail: t1 && !t1.passk, tiers: ti, complete: Object.keys(ti).length === 3 && (m.reference ? minRuns >= 1 : minRuns >= 3),
        accuracy: Object.values(ti).reduce((a, t) => a + t.mean, 0) / Object.keys(ti).length, cost: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : m.usd_per_1k,
        usdBasic: R.usd_basic_1k, usdMajor: R.usd_major_1k, secs: R.median_s, runs: minRuns, errors: R.errors };
    });
    return { ...m, T, ours: used.has(m.model) };
  });
  const files = v.tasks.length, answers = ms.reduce((a, m) => a + m.calls, 0);
  fill($("#vis-at"), el("i", {}), v.running ? "Testing now · updates live" : `Live · updated ${(v.updated || "").slice(0, 16)}`);
  $("#vis-at").classList.toggle("busy", !!v.running);
  fill($("#vis-stats"), [[String(ms.length), "models tested"], [String(VIS_TYPES.length), "kinds of data"], [String(files), "test files"],
    [int(answers), "answers checked"], [String(ms.filter((m) => VIS_TYPES.every(({ k }) => m.T[k]?.passed)).length), "models pass everything"]]
    .map(([b, t]) => el("div", { class: "vs" }, el("b", {}, b), el("span", {}, t))));
  const pct = (x) => `${Math.round(100 * x)}%`, times = (a, b) => (a / b >= 10 ? Math.round(a / b) : (a / b).toFixed(1)) + "×";
  const cand = ms.filter((m) => !m.reference && !m.model.endsWith(":free"));   // Deep's rule: :free routes are smoke tests, never a verdict
  const effPick = (k, need) => cand.filter((m) => m.T[k]?.[need] && m.T[k].complete).sort((a, b) => (a.list_price ?? 99) - (b.list_price ?? 99) || (a.T[k].secs ?? 99) - (b.T[k].secs ?? 99))[0];
  const bestFor = (k) => effPick(k, "passed");
  const allRound = cand.filter((m) => VIS_TYPES.every(({ k }) => m.T[k]?.passed)).sort((a, b) => a.usd_per_1k - b.usd_per_1k)[0];
  const chat = ms.find((m) => m.model === "openai/gpt-4o-mini"), neon = ms.find((m) => m.model === "google/gemini-4-neon"), opus = ms.find((m) => m.reference);
  const chatCant = chat ? VIS_TYPES.filter(({ k }) => !chat.T[k]).map((t) => t.label.toLowerCase()) : [];
  const chatFail = chat ? VIS_TYPES.filter(({ k }) => chat.T[k] && !chat.T[k].passed).map((t) => t.label.toLowerCase()) : [];
  const pick = (cls, kicker, title, lines) => el("div", { class: "vp " + cls }, el("span", { class: "vp-k" }, kicker), el("strong", { class: "vp-t" }, title), lines.filter(Boolean).map((l) => el("p", {}, l)));
  state.visCtx = { ms, allRound, bestFor, times, used, v };
  drawVisPicks();
  // the map: one strip per kind of data
  const all = ms.flatMap((m) => Object.values(m.T).map((t) => t.cost)).filter((c) => c > 0);
  const lo = Math.log10(Math.min(...all)) - 0.15, hi = Math.log10(Math.max(...all)) + 0.15, X = (c) => `${100 * (Math.log10(Math.max(c, 10 ** lo)) - lo) / (hi - lo)}%`;
  const tip = $("#vis-tip"), sec = $("#vision");
  const show = (e, m, k) => { const t = m.T[k];
    const TN = { 1: "Tier 1 floor", 2: "Tier 2 standard", 3: "Tier 3 hard" };
    fill(tip, el("strong", {}, m.model), el("div", { class: "muted" }, `${m.reference ? "Reference" : m.open_weights ? "Open weights" : "Closed model"} · list price $${m.list_price ?? "—"}/1M`),
      ...[1, 2, 3].map((n) => { const x = t.tiers[n] || t.tiers[String(n)]; return el("div", {}, x ? `${TN[n]}: mean ${x.mean.toFixed(2)}, ${x.pass_runs}/${x.runs} runs passed ${x.passk ? "✓" : "✗"}` : `${TN[n]}: not run yet`); }),
      el("div", {}, `Basic ${money(t.usdBasic, 3)} · major ${money(t.usdMajor, 3)} per 1,000 files · ${t.secs ?? "—"}s` + (t.complete ? "" : " · still testing")),
      t.errors ? el("div", { class: "tip-best" }, `${t.errors} errors (ID mismatch or failed call), not scored`) : null,
      m.ours ? el("div", { class: "tip-best" }, "The team already uses it") : null);
    tip.hidden = false; const b = sec.getBoundingClientRect(), r = e.currentTarget.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(r.left - b.left - 120, b.width - 270))}px`; tip.style.top = `${r.bottom - b.top + 8}px`; };
  fill(box, VIS_TYPES.map(({ k, icon, label, what }, ri) => {
    const here = ms.filter((m) => m.T[k]), cant = ms.filter((m) => !m.T[k] && m.cannot?.some((j) => modOf(j) === k));
    const win = bestFor(k), chatHere = here.filter((m) => isChat(m.model));
    // stack dots that land close together
    const placed = [];
    const dots = [...here].sort((a, b) => a.T[k].cost - b.T[k].cost).map((m, di) => {
      const x = 100 * (Math.log10(Math.max(m.T[k].cost, 10 ** lo)) - lo) / (hi - lo);
      let lane = 0; while (lane < 3 && placed.some((p) => p.lane === lane && Math.abs(p.x - x) < 2.6)) lane++;
      placed.push({ x, lane });
      const st = m.T[k].passed ? "pass" : m.T[k].floorFail ? "fail" : "part";
      return el("button", { type: "button", class: `vd-dot ${st}` + (isChat(m.model) ? " chat" : "") + (m.reference ? " ref" : "") + (win === m ? " win" : ""),
        style: `left:${x}%;--lane:${lane};--j:${di}`, "aria-label": `${m.model}: ${st}, ${money(m.T[k].cost, 3)} per 1,000`,
        onpointerenter: (e) => show(e, m, k), onpointerleave: () => { tip.hidden = true; }, onfocus: (e) => show(e, m, k), onblur: () => { tip.hidden = true; },
        onclick: () => state.models.find((z) => z.id === m.model) && openModel(m.model) });
    });
    const lanes = Math.max(1, ...placed.map((p) => p.lane + 1));
    const teamIds = [...(state.datateam?.live || []), ...(state.datateam?.manual || [])].map((x) => x.model);
    const today = here.find((m) => teamIds.includes(m.model)) || chatHere[0];
    const labels = [win, today].filter(Boolean).filter((m, i, a) => a.indexOf(m) === i).map((m) =>
      el("span", { class: "vd-lab" + (m === win ? " win" : " chat"), style: `left:${X(m.T[k].cost)}` }, m === win ? `★ ${short(m.model)}` : teamIds.includes(m.model) ? `Data team today: ${short(m.model)}` : `ChatGPT: ${short(m.model)}`));
    return el("div", { class: "vrow", role: "listitem", style: `--i:${ri}` },
      el("button", { type: "button", class: "vrow-head", onclick: () => visLightbox(v, k), title: "See or hear the test files" },
        el("span", { class: "vrow-ico", "aria-hidden": "true" }, icon), el("strong", {}, label), el("small", {}, what), el("span", { class: "vrow-open" }, k === "audio" ? "▶ Listen to the tests" : k === "video" ? "▶ Watch the tests" : "View the tests")),
      el("div", { class: "vrow-strip", style: `--lanes:${lanes}` }, el("span", { class: "vrow-axis" }), dots, labels),
      el("div", { class: "vrow-pick" }, ...(() => { const pb = effPick(k, "basic"), pm = effPick(k, "major");
          const line = (lab, m, c) => el("div", { class: "vp-line" }, el("span", { class: "vp-k" }, lab), m ? el("strong", {}, short(m.model)) : el("strong", { class: "none" }, "none yet"),
            m ? el("small", {}, `${m.open_weights ? "open" : "closed"} · $${m.list_price}/1M · ${money(c(m), 3)}/1k files`) : null);
          return [line("Basic · tiers 1–2", pb, (m) => m.T[k].usdBasic), line("Major · tier 3", pm, (m) => m.T[k].usdMajor)]; })(),
        el("small", { class: "vrow-cant", title: cant.map((m) => m.model).join(", ") }, `${here.filter((m) => m.T[k].passed).length} of ${here.length} pass every tier, every run` + (cant.length ? ` · ${cant.length} model${cant.length > 1 ? "s" : ""} can't read this` : ""))));
  }));
  // each row plays when it scrolls into view
  const vio = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("v-in"); vio.unobserve(e.target); } }), { threshold: 0.35 });
  $$("#vis-map .vrow, .vrow").forEach((r) => { if (!r.classList.contains("v-in")) vio.observe(r); });
  fill($("#vis-foot"), el("strong", {}, "Scored by Deep's eval rules. "),
    "Three tiers per kind of data: 1 floor, 2 standard, 3 hard. A tier passes when its mean is at least 0.80 and no task is under 0.50, and it must pass in every one of 3 runs (pass^k); the reference runs once. ",
    "No overall average. A model that can't take a kind of data is N/A, not a fail. A reply from a different model than the one asked is an error, never a score. ",
    "Picks per tier: passes every run, then cheapest list price, then fastest; :free routes are shown but never picked (rate-limited, may log prompts). All test files are made up; answers are checked field by field against exact keys.")
}

// ---------- one benchmark control used everywhere: request → run (with cost) → live progress → results ----------
const benchWidgets = new Set();
let benchPoll = null;
const OPUS_RUN_USD = 0.33;  // measured: one pass of the 32-task pack on Claude Opus 5.5
function benchEstimate(id) {
  const m = state.models.find((x) => x.id === id) || {};
  const c = m.in_per_m != null ? m : (state.overview?.watch?.watch || []).map((w) => w.a).find((a) => a.model === id) ||
    (state.overview?.stack?.world || []).map((w) => ({ ...w.catalog, model: w.model })).find((a) => a.model === id) ||
    (state.hot?.models || []).find((h) => h.model === id) || {};
  if (c.in_per_m == null) return null;
  // price list alone under-counts "thinking" models: across our 25 past runs the real cost was 0.3x-5x the list-price
  // estimate (median 1.4x), so show the median and a high end, never just the low number
  return 1.4 * 3 * OPUS_RUN_USD * ((3 * c.in_per_m + c.out_per_m) / 4) / 8;
}
const benchHigh = (id) => { const e = benchEstimate(id); return e == null ? null : Math.min(1.5, e * 3); };
function benchControl(id, why, opts = {}) {
  const box = el("div", { class: "bench-ctl" });
  const w = { id, why, box, render: () => renderBench(w), opts };
  benchWidgets.add(w);
  renderBench(w);
  return box;
}
async function stopBench(btn, model) {
  if (btn) { if (!btn.dataset.armed) { btn.dataset.armed = "1"; btn.textContent = "Click again to stop"; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = "■ Stop"; } }, 4000); return; }
    btn.disabled = true; btn.textContent = "Stopping…"; }
  await api("/api/queue/stop", model ? { model } : {});
  setTimeout(refreshQueue, 800); startBenchPoll();
}
const stopBtn = (label = "■ Stop", model) => el("button", { class: "btn btn-stop btn-small", type: "button", title: model ? "Stops this test. Tasks already finished are kept; you can resume later." : "Stops all testing now. Tasks already finished are kept.", onclick: (e) => stopBench(e.currentTarget, model) }, label);
function renderBench(w) {
  if (!document.body.contains(w.box) && w.box.isConnected === false && w.drawn) { benchWidgets.delete(w); return; }
  w.drawn = true;
  const q = (state.queue || []).filter((x) => x.model === w.id && x.kind !== "job").pop();
  const m = state.models.find((x) => x.id === w.id);
  const est = benchEstimate(w.id), cap = 1.5;
  const hiv = benchHigh(w.id);
  const estTxt = est == null ? "" : est < 0.01 ? "under $0.01" : hiv >= 1.5 ? `$${est.toFixed(2)}–$1.50` : `$${est.toFixed(2)}–$${hiv.toFixed(2)}`;
  const see = el("a", { class: "btn btn-ghost btn-small", href: "#models", onclick: () => setTimeout(() => openModel(w.id), 60) }, "See its results");
  const run = async (btn) => {
    btn.disabled = true; btn.textContent = "Starting…";
    if (!q) await api("/api/queue", { model: w.id, by: $("#n-by").value, why: w.why });
    const r = await api("/api/queue/run", { model: w.id });
    if (r.error) { btn.textContent = r.error; return; }
    await refreshQueue(); startBenchPoll();
  };
  if (m?.benchmarked && q?.status !== "running") {
    const fin = q?.partial ? el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: (e) => run(e.currentTarget) }, "Finish the remaining tasks") : null;
    return fill(w.box, el("span", { class: "tag ok" }, `✓ Tested: passed ${m.passes.length} of 7 jobs`), see, fin,
      q?.partial ? el("span", { class: "small muted" }, q.result) : null);
  }
  if (q?.status === "running") {
    const p = q.progress || {}, pct = p.total ? Math.min(100, 100 * p.done / p.total) : 5;
    return fill(w.box, el("div", { class: "bench-run" },
      el("div", { class: "bench-run-top" }, el("div", { class: "small" }, el("strong", {}, "Testing now… "), p.total ? `${p.done} of ${p.total} tasks · $${(p.spent || 0).toFixed(3)}` : "starting up"), stopBtn("■ Stop", w.id)),
      el("div", { class: "bench-bar" }, el("i", { style: `width:${pct}%` })),
      w.opts.compact ? null : el("div", { class: "small muted" }, "Runs our 32 test tasks 3 times. Results appear on the hub when it finishes; you can leave this page.")));
  }
  if (q?.status === "waiting") {
    return fill(w.box, el("div", { class: "bench-run-top" }, el("span", { class: "small muted" }, "In line, waiting for the test before it"), stopBtn("Cancel", w.id)));
  }
  if (q?.status === "done") return fill(w.box, el("span", { class: "tag ok" }, "✓ Benchmark finished"), el("span", { class: "small" }, q.result || ""), see);
  // no test budget left this week: say so plainly instead of offering a run that OpenRouter will refuse
  const B = state.budget;
  if (B?.blocked) {
    const when = B.resets_at ? new Date(B.resets_at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "next week";
    return fill(w.box, el("div", { class: "budget-out" },
      el("b", {}, "Test budget used up this week"),
      el("span", { class: "small" }, `$${B.used_week.toFixed(2)} spent of the $${B.limit} weekly limit on the testing key. Testing resumes ${when}, or raise the key's weekly limit on OpenRouter.`),
      q?.status === "failed" && /key limit/i.test(q.result || "") ? el("span", { class: "small muted" }, "The last try was refused for the same reason; nothing was charged.") : null));
  }
  const keyRefused = q?.status === "failed" && /key limit/i.test(q.result || "");
  const btn = el("button", { class: "btn btn-primary btn-small", type: "button", onclick: (e) => run(e.currentTarget) },
    q?.status === "stopped" ? "Resume" : q?.status === "failed" ? "Try again" : w.opts.compact ? `Test it${estTxt ? ` · ${estTxt.replace(/–\$/, "–")}` : ""}` : `${q ? "Run it now" : "Benchmark it now"}${estTxt ? ` · ${estTxt}` : ""}`);
  if (w.opts.compact) return fill(w.box, btn, keyRefused ? el("span", { class: "small muted" }, "Last try was refused: the test budget ran out. It's available again now.") : q?.status === "failed" ? el("span", { class: "small fail" }, "Last try failed") : q?.status === "stopped" ? el("span", { class: "small muted" }, "Stopped") : null);
  return fill(w.box, btn,
    el("span", { class: "small muted" }, keyRefused ? "The last try was refused because the test budget had run out (nothing was charged). Budget is available again, so you can run it now." : q?.status === "failed" || q?.status === "stopped" ? `${q.status === "stopped" ? "" : "Last try failed: "}${q.result || ""}` :
      `Tests it on our 7 text jobs, 3 runs each. Cost depends on how much the model writes; it stops at about $${cap.toFixed(2)} (a few cents over is possible).${q ? ` Requested by ${q.by}.` : ""}`));
}
async function refreshQueue() {
  state.queue = await api("/api/queue");
  benchWidgets.forEach((w) => { if (!w.box.isConnected) benchWidgets.delete(w); else renderBench(w); });
  drawQueuePanel();
}
function startBenchPoll() {
  if (benchPoll) return;
  benchPoll = setInterval(async () => {
    await refreshQueue();
    if (!(state.queue || []).some((x) => x.status === "running")) { clearInterval(benchPoll); benchPoll = null; await boot(); }
  }, 3000);
}
const HOT_KIND = { new: ["New release", "hot-new"], rising: ["Rising", "hot-rise"], newer: ["Newer version", "hot-newer"], watch: ["Watchlist", "hot-watch"],
  asked: ["Asked for", "hot-asked"], market: ["World top 10", "hot-market"], team: ["Team uses it", "hot-team"] };
let hotTimer = null;
async function loadHot() { state.hot = await api("/api/hot"); drawQueuePanel(); }
function startHotLive() { if (hotTimer) return; hotTimer = setInterval(loadHot, 60000); }
function drawQueuePanel() {
  const box = $("#bench-queue"); if (!box) return;
  const H = state.hot?.models || [], Q = state.queue || [];
  const qOf = (id) => Q.filter((x) => x.model === id && x.kind !== "job").pop();
  const hot = H.filter((h) => h.reasons.some((r) => r.kind !== "team")), teamOnly = H.filter((h) => !hot.includes(h));
  const running = H.filter((h) => qOf(h.model)?.status === "running");
  const busy = Q.filter((x) => x.kind !== "job" && ["running", "waiting"].includes(x.status));
  const done = Q.filter((x) => x.kind !== "job" && x.status === "done").slice(-4).reverse();
  const ago = state.hot?.checked ? Math.max(0, Math.round((Date.now() - Date.parse(state.hot.checked)) / 60000)) : null;
  // what each hot model is worth to US: re-price the exact tokens we sent last 30 days to the model it would replace
  const paid = state.models.filter((m) => m.usage?.usd > 0.5 && m.in_per_m != null);
  const costOn = (u, h) => (u.in_tokens * h.in_per_m + u.out_tokens * h.out_per_m) / 1e6;
  const valueOf = (h) => {
    if (h.in_per_m == null || h.we_use) return null;
    const pred = h.reasons.find((r) => r.kind === "newer")?.text.match(/of (\S+), which/)?.[1];
    const pool = pred ? paid.filter((m) => short(m.id) === pred || m.id.endsWith("/" + pred)) : [];
    const cands = (pool.length ? pool : paid).map((m) => ({ m, save: m.usage.usd - costOn(m.usage, h) })).sort((a, b) => b.save - a.save);
    const best = cands[0]; if (!best) return null;
    const test = benchEstimate(h.model) || 0;
    if (best.save < 1) {
      const same = pool[0]; // a newer version that costs more: say how much more, so nobody upgrades blind
      return same ? { pricier: true, vs: same, extra: costOn(same.usage, h) - same.usage.usd } : null;
    }
    return { vs: best.m, save: best.save, payback: test / (best.save / 30) };
  };
  const MOD = { image: ["Images", "img"], audio: ["Audio", "aud"], video: ["Video", "vid"], file: ["PDFs", "pdf"] };
  hot.forEach((h) => { h._v = valueOf(h); h._rank = (h._v?.save || 0) * 2 + h.score; });
  hot.sort((a, b) => b._rank - a._rank);
  const waiting = hot.slice(0, 8).filter((h) => !["running", "done"].includes(qOf(h.model)?.status));
  const est = waiting.reduce((a, c) => a + (benchEstimate(c.model) || 0), 0), estHi = waiting.reduce((a, c) => a + (benchHigh(c.model) || 0), 0);
  const valueLine = (h) => {
    const v = h._v;
    if (!v) return el("div", { class: "tq-val none small" }, h.we_use ? "Already in use: test it to confirm it's the right pick" : "No direct saving: test it for quality");
    if (v.pricier) return el("div", { class: "tq-val up small" }, el("b", {}, `+$${v.extra.toFixed(2)}/mo`), ` if we upgrade from ${short(v.vs.id)}: only worth it if quality improves`);
    return el("div", { class: "tq-val save" },
      el("b", {}, `Save up to $${v.save.toFixed(0)}/mo`), el("span", { class: "small" }, ` replacing ${short(v.vs.id)} (same tokens, its price)`),
      el("span", { class: "small muted tq-pay" }, v.payback < 1 ? "Test pays back in under a day" : `Test pays back in ${Math.ceil(v.payback)} days`));
  };
  const mods = (h) => {
    const has = (h.input || []).filter((k) => MOD[k]);
    return el("div", { class: "tq-mods small" }, el("span", { class: "muted" }, "Reads:"), el("span", { class: "tq-mod" }, "Text"),
      has.map((k) => el("span", { class: "tq-mod " + MOD[k][1] }, MOD[k][0])),
      (h.input || []).some((k) => k === "audio" || k === "video") ? el("span", { class: "tq-mod dt", title: "Can take calls and recordings: candidate for the data team's multimodal tests" }, "Data team ✓") : null,
      h.open ? el("span", { class: "tq-mod ow", title: "Open weights: we could run it on our own hardware" }, "Open weights") : null);
  };
  const card = (h, i) => el("div", { class: "tq-card tq-tile" + (h.reasons.some((r) => r.kind === "new") ? " is-new" : ""), style: `--i:${i}` },
    el("div", { class: "tq-top" }, el("span", { class: "tq-rank" }, `#${i + 1}`), el("strong", { title: h.model }, h.name)),
    el("div", { class: "tq-tags" }, [...new Set(h.reasons.map((r) => r.kind))].slice(0, 2).map((k) => el("span", { class: "hot-tag " + HOT_KIND[k][1] }, HOT_KIND[k][0]))),
    valueLine(h),
    el("details", { class: "tq-more small" }, el("summary", {}, "Why it's here"),
      el("ul", { class: "tq-why small" }, h.reasons.map((r) => el("li", {}, r.text))),
      mods(h),
      el("div", { class: "small muted" }, h.model),
      el("div", { class: "small muted" }, h.out_per_m != null ? `$${h.in_per_m} / $${h.out_per_m} per 1M tokens${h.we_use ? " · we already use it" : ""}` : "")),
    benchControl(h.model, h.reasons.map((r) => r.text).join("; "), { compact: true }));
  let armed = false;
  const allBtn = el("button", { class: "btn btn-primary", type: "button", disabled: !waiting.length || running.length > 0, onclick: async () => {
    if (!armed) { armed = true; allBtn.textContent = `Click again: likely $${est.toFixed(2)}–$${estHi.toFixed(2)}`; allBtn.classList.add("danger"); setTimeout(() => { armed = false; allBtn.textContent = `Test the top ${waiting.length}`; allBtn.classList.remove("danger"); }, 5000); return; }
    allBtn.disabled = true; allBtn.textContent = "Starting…";
    const r = await api("/api/queue/run_all", { by: $("#n-by").value, items: waiting.map((c) => ({ model: c.model, why: c.reasons.map((x) => x.text).join("; ") })) });
    if (r.error) { allBtn.textContent = r.error; return; }
    await refreshQueue(); startBenchPoll();
  } }, running.length ? "Testing…" : `Test the top ${waiting.length}`);
  fill(box,
    el("div", { class: "tq-head" },
      el("div", { class: "tq-live" }, el("span", { class: "live-dot", "aria-hidden": "true" }), el("strong", {}, "Live"),
        el("span", { class: "small muted" }, ago == null ? "" : ` · new releases checked ${ago < 1 ? "just now" : `${ago} min ago`} · every 30 min`)),
      el("div", { class: "tq-stats" },
        el("div", {}, el("b", {}, String(hot.filter((h) => h.reasons.some((r) => r.kind === "new")).length)), el("span", {}, "new releases, last 14 days")),
        el("div", {}, el("b", {}, String(hot.length)), el("span", {}, "hot models not tested")),
        el("div", {}, el("b", {}, `$${Math.round(hot.slice(0, 8).reduce((a, h) => Math.max(a, h._v?.save || 0), 0))}/mo`), el("span", {}, "biggest possible saving")),
        el("div", {}, el("b", {}, String(running.length)), el("span", {}, "testing now")),
        el("div", {}, el("b", {}, `$${est.toFixed(2)}–${estHi.toFixed(2)}`), el("span", {}, "to test the top 8"))),
      el("div", { class: "tq-all" }, busy.length ? el("div", { class: "tq-busy" }, el("span", { class: "small" }, `${busy.length} in the test line`), stopBtn("■ Stop all testing")) : allBtn,
        el("span", { class: "small muted" }, busy.length ? "Stopping keeps the tasks already finished." : "One after another, each stops at about $1.50."))),
    running.length ? el("div", { class: "tq-lane run" }, el("h4", {}, "Testing now"), el("div", { class: "tq-grid" }, running.map(card))) : null,
    el("div", { class: "tq-grid" }, hot.slice(0, 8).filter((h) => qOf(h.model)?.status !== "running").map(card)),
    hot.length > 8 ? el("details", { class: "small" }, el("summary", {}, `${hot.length - 8} more hot models`), el("div", { class: "tq-grid", style: "margin-top:10px" }, hot.slice(8).map((h, i) => card(h, i + 8)))) : null,
    done.length ? el("div", { class: "tq-done" }, el("h4", {}, "Recently tested"), done.map((q) => {
      const m = state.models.find((x) => x.id === q.model);
      return el("a", { class: "tq-fin", href: "#models", onclick: () => setTimeout(() => openModel(q.model), 60) },
        el("strong", {}, short(q.model)), el("span", { class: "tag ok" }, m?.benchmarked ? `Passed ${m.passes.length}/7` : "Done"),
        m?.best_for?.length ? el("span", { class: "tag best" }, "Best value: " + m.best_for.map(laneLabel).join(", ")) : null,
        el("span", { class: "small muted" }, (q.finished || "").slice(0, 10)));
    })) : null,
    teamOnly.length ? el("details", { class: "small" }, el("summary", {}, `${teamOnly.length} other untested models the team uses a little`),
      el("div", { class: "tq-grid", style: "margin-top:10px" }, teamOnly.map((h, i) => card(h, i)))) : null);
}

// ---------- hero: benchmark board for the models we pay for + use-case cards ----------
let bbView = "ours", bbJob = null, bbAll = false;
const UC_GROUP = { SDR: "Data team", SCRAPER: "Data", RESEARCH: "Research", REASONING: "Reasoning", PARSER: "Data", DECISION: "Engineering", VIDEO: "Content", DESIGN: "Content" };
function drawBenchBoard(o) {
  const job = bbJob === "BIGPLAN" ? null : bbJob;
  const lanes = (o.lanes || []).filter((l) => l.lane !== "DESIGN").sort((a, b) => LANE_ORDER.indexOf(a.lane) - LANE_ORDER.indexOf(b.lane));
  const opus = "anthropic/claude-opus-5.5";
  const stack = new Map((o.stack?.rows || []).map((r) => [r.model, r]));
  const used = state.models.filter((m) => m.usage).sort((a, b) => b.usage.usd - a.usage.usd);
  const spend = new Map(used.map((m) => [m.id, m.usage.usd])), total = used.reduce((a, m) => a + m.usage.usd, 0) || 1;
  const res = new Map();
  lanes.forEach((L) => L.models.forEach((m) => { const x = res.get(m.model) || {}; x[L.lane] = m; res.set(m.model, x); }));
  const cost = (id, lane) => { const x = res.get(id) || {}; const cs = (lane ? [x[lane]] : Object.values(x)).filter((m) => m && m.usd_per_task > 0).map((m) => 1000 * m.usd_per_task); return cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : null; };
  const opusC = cost(opus, job);
  // which models to show
  let ids = bbView === "ours" ? used.filter((m) => m.usage.usd >= 0.05).map((m) => m.id) : [...res.keys()].filter((id) => !(res.get(id)[lanes[0].lane]?.reference && id !== opus));
  ids = ids.filter((id) => id !== opus);
  const rows = ids.map((id) => {
    const x = res.get(id), st = stack.get(id) || {}, c = cost(id, job);
    const passN = x ? lanes.filter((L) => x[L.lane]?.passed).length : 0, tested = x ? lanes.filter((L) => x[L.lane]).length : 0;
    const best = lanes.filter((L) => L.best === id);
    return { id, x, st, c, passN, tested, best, usd: spend.get(id) || 0, okJob: job ? !!x?.[job]?.passed : passN === lanes.length };
  });
  rows.sort(job ? (a, b) => (b.okJob - a.okJob) || ((a.c ?? 1e9) - (b.c ?? 1e9)) : bbView === "ours" ? (a, b) => b.usd - a.usd : (a, b) => b.passN - a.passN || (a.c ?? 1e9) - (b.c ?? 1e9));
  if (job) rows.forEach((r, i) => { r.rank = r.okJob ? i + 1 : null; });
  const L = lanes.find((l) => l.lane === job);
  // tools
  fill($("#bb-tools"),
    [["ours", `Models we pay for (${used.filter((m) => m.usage.usd >= 0.05 && m.id !== opus).length})`], ["all", `Every model tested (${res.size - 1})`]].map(([k, t]) =>
      el("button", { type: "button", class: "bb-tool" + (bbView === k ? " on" : ""), "aria-pressed": String(bbView === k), onclick: () => { bbView = k; bbAll = false; drawBenchBoard(o); } }, t)),
    job ? el("button", { type: "button", class: "bb-tool job", onclick: () => { bbJob = null; drawBenchBoard(o); } }, `Ranked for ${L.label} ✕`) : null);
  $("#race-note").textContent = job ? `Ranked for ${L.label}: models that pass it first, then cheapest. ${L.about}`
    : bbView === "ours" ? `Every model Champions Group paid for in the last 30 days, biggest spend first, with how it did on our ${lanes.length} use cases and what to do about it.`
    : `Every model we have tested on our ${lanes.length} use cases, most use cases passed first, then cheapest.`;
  $("#bb-strip-h").textContent = job ? `${L.label}: levels passed` : `Use cases passed (${lanes.length})`;
  const maxUsd = Math.max(...rows.map((r) => r.usd), 1), maxC = Math.max(...rows.map((r) => r.c || 0), opusC || 0);
  const W = (c) => `${Math.max(3, 100 * Math.log10(1 + c * 50) / Math.log10(1 + maxC * 50))}%`;
  const tip = $("#lb-tip"), board = $("#board");
  const show = (e, parts) => { fill(tip, ...parts); tip.hidden = false; const b = board.getBoundingClientRect(), t = e.currentTarget.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(t.left - b.left - 60, b.width - 270))}px`; tip.style.top = `${t.bottom - b.top + 6}px`; };
  const hide = () => { tip.hidden = true; };
  const verdict = (r) => {
    if (!r.x) return el("div", { class: "bb-v untested" }, el("b", {}, "Not tested yet"), benchControl(r.id, "Company uses it but it has no benchmark", { compact: true }));
    if (r.best.length) return el("div", { class: "bb-v best" }, el("b", {}, "★ Best value"), el("small", {}, `for ${r.best.map((l) => l.label).join(", ")}`));
    if (r.st.verdict === "switch" && r.st.cheaper) return el("div", { class: "bb-v switch" }, el("b", {}, `Switch → ${short(r.st.cheaper.model)}`), el("small", {}, `same use cases, save ${money(r.st.cheaper.save_month, 0)}/mo`));
    if (r.st.verdict === "upgrade" && r.st.newer) return el("div", { class: "bb-v upgrade" }, el("b", {}, `Newer: ${short(r.st.newer.model)}`), el("small", {}, "test it on our use cases"));
    return el("div", { class: "bb-v keep" }, el("b", {}, r.passN === lanes.length ? "✓ Keep" : `Passes ${r.passN}/${lanes.length}`), el("small", {}, r.passN === lanes.length ? "nothing cheaper passed the same" : "check which use cases it fails"));
  };
  const shown = bbAll ? rows : rows.slice(0, bbView === "ours" ? 12 : 10);
  fill($("#bb-rows"), shown.map((r, i) => el("div", { class: "bb-row" + (r.x ? "" : " untested") + (job && !r.okJob ? " dim" : ""), role: "listitem", style: `--i:${i}` },
      el("button", { type: "button", class: "bb-name", onclick: () => state.models.find((m) => m.id === r.id) && openModel(r.id) },
        el("strong", {}, r.rank ? el("span", { class: "bb-rank" + (r.rank === 1 ? " lead" : "") }, r.rank === 1 ? "Leader" : "#" + r.rank) : null, short(r.id)), el("small", {}, r.id.split("/")[0] + (r.usd ? "" : " · we don't use it"))),
      el("div", { class: "bb-spend" }, r.usd ? [el("span", { class: "bb-sbar" }, el("i", { style: `--w:${100 * r.usd / maxUsd}%` })), el("b", {}, money(r.usd, r.usd < 10 ? 2 : 0)), el("small", {}, `${Math.round(100 * r.usd / total)}%`)] : el("small", {}, "—")),
      el("div", { class: "bb-strip" + (job ? " one" : "") }, !r.x ? el("small", { class: "muted-s" }, "no results") : job ? (() => { const m = r.x[job];
          return m ? [el("span", { class: "pips big" }, [1, 2, 3].map((n) => el("i", { class: m.failed.map(String).includes(String(n)) ? "x" : "" }))), el("small", { title: (m.failed_why || []).join("; ") }, m.passed ? "passed all 3 levels" + (m.planning_pack ? " + planning pack" : "") : `failed level ${m.failed.join(", ")}` + (m.failed_why ? " (planning pack)" : ""))] : el("small", {}, "not tested"); })()
        : [el("span", { class: "seg" }, lanes.map((Ln) => { const m = r.x[Ln.lane]; const stt = !m ? "na" : m.passed ? "pass" : m.failed.length < 3 ? "part" : "fail";
            return el("i", { class: stt + (Ln.best === r.id ? " star" : ""), tabindex: 0,
              onpointerenter: (e) => show(e, [el("strong", {}, `${short(r.id)} · ${Ln.label}`), el("div", {}, !m ? "Not tested" : m.passed ? "Passed all 3 levels" : `Failed level ${m.failed.join(", ")}`),
                m ? el("div", {}, `${money(1000 * m.usd_per_task, 3)} per 1,000 tasks`) : null, Ln.best === r.id ? el("div", { class: "tip-best" }, "★ Best value for this use case") : null]),
              onpointerleave: hide, onfocus: (e) => show(e, [el("strong", {}, Ln.label), el("div", {}, stt)]), onblur: hide,
              onclick: () => { bbJob = Ln.lane; drawBenchBoard(o); } }); })),
          el("b", {}, `${r.passN}/${lanes.length}`)]),
      el("div", { class: "bb-cost" }, r.c != null ? [el("span", { class: "cbar" }, el("i", { style: `--w:${W(r.c)}` })), el("b", {}, money(r.c, r.c < 1 ? 3 : 2)),
        opusC && r.c ? el("small", {}, opusC / r.c >= 1.5 ? `${opusC / r.c >= 10 ? Math.round(opusC / r.c) : (opusC / r.c).toFixed(1)}× cheaper than Opus` : "about Opus price") : null] : el("small", {}, "—")),
      verdict(r))));
  const untested = rows.filter((r) => !r.x && r.usd), sw = rows.filter((r) => r.st.verdict === "switch" && r.st.cheaper && r.usd);
  fill($("#race-foot"),
    bbView === "ours" ? el("span", {}, el("strong", {}, `${rows.filter((r) => r.x && r.passN === lanes.length).length} of ${rows.length}`), " models we pay for pass every use case · ",
      el("strong", { class: "sw" }, `${sw.length} could switch`), ` to save ${money(sw.reduce((a, r) => a + r.st.cheaper.save_month, 0), 0)}/month · `,
      el("strong", {}, `${untested.length} untested`), untested.length ? ` (${money(untested.reduce((a, r) => a + r.usd, 0), 2)} of spend)` : "") : null,
    rows.length > shown.length || bbAll ? el("button", { type: "button", class: "lb-more", onclick: () => { bbAll = !bbAll; drawBenchBoard(o); } }, bbAll ? "Show fewer" : `Show all ${rows.length}`) : null);
  drawUseCases(o, lanes, res, spend);
  drawPlanningDM(); drawVideoGen(); drawBigPlan(); bpMode(o); drawLB();
}
// ---------- Decision models leaderboard on 18 planning decisions ----------
let planPoll = null;
async function loadPlanning() {
  state.planning = await api("/api/planning").catch(() => null);
  if (state.overview) drawBenchBoard(state.overview);
  clearTimeout(planPoll);
  if (state.planning?.run?.running) planPoll = setTimeout(loadPlanning, 3000);
}
// two-click confirm for anything that spends money
function spendBtn(label, est, run, cls = "btn btn-primary btn-small") {
  let armed = false;
  const b = el("button", { type: "button", class: cls, onclick: async () => {
    if (!armed) { armed = true; b.textContent = `Click again to spend ~$${est.toFixed(3)}`; b.classList.add("danger"); setTimeout(() => { if (armed) { armed = false; b.textContent = label; b.classList.remove("danger"); } }, 5000); return; }
    armed = false; b.disabled = true; b.textContent = "Starting…";
    const r = await run(); if (r?.error) { b.disabled = false; b.textContent = r.error; return; }
    loadPlanning();
  } }, label);
  return b;
}
function planManager(P) {
  const L = P.lineup || {}, est = P.estimate || { decision: 0.006, chat: 0.02 };
  const cost = (ms) => ms.reduce((a, m) => a + ((L.chat || []).includes(m) ? est.chat : est.decision), 0);
  const by = () => $("#n-by")?.value || "hub";
  const run = P.run || {};
  const box = el("div", { class: "pm" });
  if (run.running) {
    const pct = Math.min(100, Math.round(100 * (run.done_calls || 0) / Math.max(1, run.total_calls || 1)));
    box.append(el("div", { class: "pm-run" }, el("span", { class: "live-dot", "aria-hidden": "true" }),
      el("b", {}, `Benchmarking ${run.models.map(short).join(", ")}…`),
      el("div", { class: "meter" }, el("i", { style: `width:${pct}%` })),
      el("span", { class: "small muted" }, `${run.done_calls || 0}/${run.total_calls} answers · $${(run.spent || 0).toFixed(4)} so far · results appear when it finishes`)));
  } else if (run.finished) {
    box.append(el("div", { class: "small muted" }, `Last run: ${run.models?.map(short).join(", ")} · finished ${run.finished.slice(0, 16).replace("T", " ")} UTC · spent $${(run.spent || 0).toFixed(4)}${run.errors ? ` · ${run.errors} no-answers` : ""}`));
  }
  const fresh = (P.new_on_leaderboard || []).map((x) => x.model);
  if (fresh.length && !run.running) box.append(el("div", { class: "pm-alert" },
    el("div", {}, el("b", {}, `🆕 New on OpenRouter's decision leaderboard (${P.leaderboard_week || "this week"}): `),
      P.new_on_leaderboard.map((x) => `${x.name || short(x.model)} (#${x.rank})`).join(", "), " · not tested yet"),
    spendBtn(`Add & benchmark ${fresh.length} · ~$${cost(fresh).toFixed(3)}`, cost(fresh), async () => {
      for (const m of fresh) await api("/api/planning/models", { action: "add", model: m, kind: "decision" });
      return api("/api/planning/run", { models: fresh, by: by() });
    })));
  const waiting = P.in_lineup_untested || [];
  if (waiting.length && !run.running) box.append(el("div", { class: "pm-alert" },
    el("div", {}, el("b", {}, `${waiting.length} model${waiting.length > 1 ? "s" : ""} added but not tested: `), waiting.map(short).join(", ")),
    spendBtn(`Benchmark · ~$${cost(waiting).toFixed(3)}`, cost(waiting), () => api("/api/planning/run", { models: waiting, by: by() }))));
  // add a model by id
  const idIn = el("input", { type: "text", placeholder: "OpenRouter model id, e.g. liquid/d2-ultra", "aria-label": "Model id to add", class: "pm-in" });
  const kindIn = el("select", { "aria-label": "Model type", class: "pm-kind" }, el("option", { value: "decision" }, "Decision model"), el("option", { value: "chat" }, "Chat model"));
  const msg = el("span", { class: "small muted" });
  const addBtn = spendBtn("Add & benchmark", est.decision, async () => {
    const id = idIn.value.trim(), kind = kindIn.value;
    const a = await api("/api/planning/models", { action: "add", model: id, kind });
    if (a.error) { msg.textContent = a.error; return a; }
    return api("/api/planning/run", { models: [id], by: by() });
  }, "btn btn-ghost btn-small");
  kindIn.onchange = () => { addBtn.textContent = "Add & benchmark"; };
  const all = [...(L.decision || []), ...(L.chat || [])];
  box.append(el("details", { class: "pm-more" }, el("summary", {}, `Manage models · ${(L.decision || []).length} decision + ${(L.chat || []).length} chat in the lineup`),
    el("div", { class: "pm-add" }, idIn, kindIn, addBtn, msg),
    el("div", { class: "small muted" }, `Each new model costs about $${est.decision} (decision) or $${est.chat} (chat) to test: 30 scenarios × 3 runs. Every click is capped at $${P.cap}. `
      + "The leaderboard is re-checked every 30 minutes; new names appear above automatically."),
    el("div", { class: "pm-btns" },
      spendBtn(`Re-test every model · ~$${cost(all).toFixed(2)}`, cost(all), () => api("/api/planning/run", { models: all, rerun: true, by: by() }), "btn btn-ghost btn-small"),
      el("span", { class: "small muted" }, "Use this when providers update their models or the test changes; the newest result replaces the old one."))));
  return box;
}
let dmAll = false;
// OpenRouter's live decision leaderboard, next to our own result for each model
function dmLiveBoard(P, ok) {
  const L = P.leaderboard_top || [];
  if (!L.length) return null;
  const byId = new Map(P.models.map((m) => [m.model, m]));
  const maxR = Math.max(...L.map((x) => x.requests_n || 0), 1);
  return el("div", { class: "dm-live" },
    el("div", { class: "dm-live-h" }, el("span", { class: "live-dot", "aria-hidden": "true" }),
      el("b", {}, "OpenRouter decision leaderboard · live"),
      el("span", { class: "small muted" }, ` week of ${P.leaderboard_week || "?"} · checked ${agoTxt(P.leaderboard_checked)} · every 30 min · `),
      el("a", { href: "https://openrouter.ai/rankings/decisions", target: "_blank", rel: "noopener", class: "small" }, "open on OpenRouter ↗")),
    el("div", { class: "dm-live-rows", role: "list" }, L.map((x) => { const m = byId.get(x.model);
      return el("div", { class: "dm-live-r", role: "listitem" },
        el("span", { class: "dm-rank" }, `#${x.rank}`),
        el("b", { class: "dm-live-n" }, x.name || short(x.model)),
        el("span", { class: "dm-live-use" }, el("i", { style: `--w:${100 * (x.requests_n || 0) / maxR}%` }), el("small", {}, `${x.requests || "—"} req`)),
        el("small", { class: "dm-chg " + (/^\+/.test(x.change || "") ? "up" : /^-/.test(x.change || "") ? "down" : "") }, x.change || ""),
        m ? el("span", { class: "dm-our " + (ok(m) ? "pass" : "fail") }, ok(m) ? `✓ passes · hard ${Math.round(100 * m.tiers["3"].mean)}% · ${money(m.usd_per_1k, 3)}/1k` : "✗ fails our hard tier")
          : el("span", { class: "dm-our new" }, "not tested yet"));
    })));
}
// ---------- Video generation: OpenRouter's live video ranking + per-second prices ----------
let vidSort = "usage";
async function loadVideo() { state.video = await api("/api/video").catch(() => null); drawVideoGen(); }
function drawVideoGen() {
  const rowsEl = $("#bb-rows"); if (!rowsEl) return;
  let box = $("#bb-vid");
  if (!box) { box = el("div", { id: "bb-vid", class: "vg" }); rowsEl.before(box); }
  const V = state.video;
  box.hidden = bbJob !== "VIDEO" || !V?.rows?.length;
  if (box.hidden) return;
  const mult = (t) => ({ K: 1e3, M: 1e6 }[String(t).slice(-1)] || 1);
  const rows = V.rows.map((r) => ({ ...r, req: parseFloat(r.requests) * mult(r.requests) }));
  const top = (k) => [...rows].filter((r) => r[k] != null).sort((a, b) => b[k] - a[k])[0]?.model;
  const mktTop = top("marketing_share"), usageTop = top("req");
  const cheap = [...rows].filter((r) => r.price_720p_s).sort((a, b) => a.price_720p_s - b.price_720p_s)[0]?.model;
  const SORTS = {
    usage: ["Most used", (a, b) => b.req - a.req],
    marketing: ["Marketers' spend", (a, b) => (b.marketing_share || 0) - (a.marketing_share || 0)],
    price: ["Cheapest", (a, b) => (a.price_720p_s ?? 9) - (b.price_720p_s ?? 9)] };
  rows.sort(SORTS[vidSort][1]);
  const maxReq = Math.max(...rows.map((r) => r.req));
  const maxMk = Math.max(...rows.map((r) => r.marketing_share || 0), 1e-9);
  const maxP = Math.max(...rows.map((r) => r.price_720p_s || 0), 1e-9);
  const pct = (x) => x == null ? "—" : `${(100 * x).toFixed(1)}%`;
  const mk = (V.categories || []).find((c) => /marketing/i.test(c.label));
  const est = 5 * 8 * rows.reduce((a, r) => a + (r.price_720p_s || 0), 0);
  const pick = (m, k, sub) => {
    const r = rows.find((x) => x.model === m); if (!r) return null;
    const line = k.startsWith("Most") ? `${r.requests} ${sub}` : k.startsWith("Market") ? `${pct(r.marketing_share)} ${sub}`
      : `$${r.price_720p_s.toFixed(3)} ${sub} · 30-sec ad ≈ $${(30 * r.price_720p_s).toFixed(2)}`;
    return el("div", {}, el("span", { class: "small muted" }, k), el("b", {}, r.name), el("small", {}, line));
  };
  fill(box,
    el("div", { class: "vg-head" },
      el("div", {}, el("h3", {}, "Video generation models, ranked"),
        el("p", { class: "small muted" }, "The storyboard test above covers writing the script. These are the models that make the video itself, ranked live from ",
          el("a", { href: V.source, target: "_blank", rel: "noopener" }, "OpenRouter's video leaderboard ↗"), ` · week of ${V.week || "?"} · checked ${agoTxt(V.at)} · every 30 min`)),
      el("div", { class: "vg-sort", role: "group", "aria-label": "Rank video models by" }, Object.entries(SORTS).map(([k, [l]]) =>
        el("button", { type: "button", class: "tb-tab" + (vidSort === k ? " on" : ""), "aria-pressed": String(vidSort === k), onclick: () => { vidSort = k; drawVideoGen(); } }, l)))),
    el("div", { class: "vg-picks" },
      pick(usageTop, "Most used worldwide", "requests this week"),
      pick(mktTop, "Marketers spend most on", `of marketing & ads video spend (${pct(mk?.share)} of all video spend)`),
      pick(cheap, "Cheapest at 720p", "per second of video")),
    el("div", { class: "vg-t", role: "table", "aria-label": "Video generation models" },
      el("div", { class: "vg-r vg-h small", role: "row" }, ["#", "Model", "Requests / week", "Marketing & ads spend", "Price / sec (720p)", "30-sec ad"].map((h) => el("span", { role: "columnheader" }, h))),
      rows.map((r, i) => el("div", { class: "vg-r", role: "row" },
        el("span", { class: "vg-n" }, String(i + 1)),
        el("span", { class: "vg-m" }, el("b", {}, r.name), el("small", { class: "muted" }, r.model.split("/")[0] + ` · OpenRouter #${r.rank}`),
          el("span", { class: "vg-tags" }, r.model === usageTop ? el("em", {}, "most used") : null,
            r.model === mktTop ? el("em", { class: "mk" }, "marketers' pick") : null, r.model === cheap ? el("em", { class: "ch" }, "cheapest") : null)),
        el("span", { class: "vg-bar" }, el("i", { class: "u", style: `--w:${100 * r.req / maxReq}%` }),
          el("small", {}, `${r.requests} `, el("span", { class: /^\+/.test(r.change || "") ? "up" : "down" }, r.change || ""))),
        el("span", { class: "vg-bar" }, el("i", { class: "m", style: `--w:${100 * (r.marketing_share || 0) / maxMk}%` }), el("small", {}, pct(r.marketing_share))),
        el("span", { class: "vg-bar" }, el("i", { class: "p", style: `--w:${100 * (r.price_720p_s || 0) / maxP}%` }), el("small", {}, r.price_720p_s ? `$${r.price_720p_s.toFixed(3)}` : "—")),
        el("span", { class: "num" }, r.price_720p_s ? money(30 * r.price_720p_s, 2) : "—")))),
    el("p", { class: "small muted vg-foot" }, el("b", {}, "Not yet tested by us: "),
      `these ranks are world usage and price, not quality on our work. A quality test (5 Champions ad briefs × 8-second clips × ${rows.length} models, judged for brand, on-screen text and motion) would cost about $${Math.round(est)}. Say the word and it runs.`));
}
// ---------- Decision making on the board: OpenRouter's decision models, ranked by our test ----------
let dmSort = "ours", dmbAll = false;
function drawDecisionBoard() {
  const rowsEl = $("#bb-rows"); if (!rowsEl) return;
  let box = $("#bb-dmlive");
  if (!box) { box = el("div", { id: "bb-dmlive", class: "vg dmb" }); rowsEl.before(box); }
  const P = state.planning;
  box.hidden = bbJob !== "DECISION" || !P?.models?.length;
  if (box.hidden) return;
  const ok = (m) => m.basic_passk && m.major_passk;
  const lb = new Map((P.leaderboard_top || []).map((x) => [x.model, x]));
  const rows = P.models.filter((m) => m.kind === "decision").map((m) => ({ ...m, lb: lb.get(m.model) }));
  // leaderboard models we have not tested yet still get a row
  (P.leaderboard_top || []).forEach((x) => { if (!rows.some((r) => r.model === x.model)) rows.push({ model: x.model, lb: x, untested: true, tiers: {} }); });
  const score = (m) => m.untested ? -1 : (ok(m) ? 1 : 0);
  const SORTS = {
    ours: ["Our test", (a, b) => (score(b) - score(a)) || ((b.model === P.pick) - (a.model === P.pick)) || ((a.free || 0) - (b.free || 0))
      || (Math.round(20 * (b.tiers["3"]?.mean || 0)) - Math.round(20 * (a.tiers["3"]?.mean || 0))) || ((a.usd_per_1k ?? 9) - (b.usd_per_1k ?? 9))],
    world: ["World usage", (a, b) => (a.lb?.rank ?? 99) - (b.lb?.rank ?? 99)],
    price: ["Cheapest", (a, b) => (score(b) >= 0) - (score(a) >= 0) || ((a.usd_per_1k ?? 9) - (b.usd_per_1k ?? 9))] };
  rows.sort(SORTS[dmSort][1]);
  const maxReq = Math.max(...rows.map((r) => r.lb?.requests_n || 0), 1);
  const maxC = Math.max(...rows.map((r) => r.usd_per_1k || 0), 1e-6);
  const nPass = rows.filter((m) => !m.untested && ok(m)).length;
  const pick = rows.find((m) => m.model === P.pick);
  const opus = P.models.find((m) => m.kind === "reference");
  const pip = (t) => el("i", { class: t?.passk ? "" : "x", title: t ? `mean ${t.mean} · passed ${t.pass_runs}/${t.runs} runs` : "" });
  const verdict = (m) => m.untested ? el("div", { class: "bb-v" }, el("b", {}, "Not tested yet"), el("small", {}, "new on the leaderboard"))
    : m.model === P.pick ? el("div", { class: "bb-v best" }, el("b", {}, "★ Best pick"), el("small", {}, "passes every tier, cheapest, fast"))
    : m.free && ok(m) ? el("div", { class: "bb-v keep" }, el("b", {}, "Passes"), el("small", {}, "free route: may log prompts"))
    : ok(m) ? el("div", { class: "bb-v keep" }, el("b", {}, "✓ Passes"), el("small", {}, "every tier, every run"))
    : el("div", { class: "bb-v switch" }, el("b", {}, "✗ Fails"), el("small", {}, ["1", "2", "3"].filter((k) => !m.tiers[k]?.passk).map((k) => `tier ${k}`).join(", ")));
  fill(box,
    el("div", { class: "vg-head" },
      el("div", {}, el("h3", {}, "Decision models, ranked"),
        el("p", { class: "small muted" }, `Every model on `, el("a", { href: "https://openrouter.ai/rankings/decisions", target: "_blank", rel: "noopener" }, "OpenRouter's decision leaderboard ↗"),
          `, tested on ${P.tasks} real Champions trade-offs in 3 tiers (3 runs, options shuffled). Week of ${P.leaderboard_week || "?"} · checked ${agoTxt(P.leaderboard_checked)} · every 30 min.`)),
      el("div", { class: "vg-sort", role: "group", "aria-label": "Rank decision models by" }, Object.entries(SORTS).map(([k, [l]]) =>
        el("button", { type: "button", class: "tb-tab" + (dmSort === k ? " on" : ""), "aria-pressed": String(dmSort === k), onclick: () => { dmSort = k; drawDecisionBoard(); } }, l)))),
    el("div", { class: "vg-picks" },
      pick ? el("div", {}, el("span", { class: "small muted" }, "Best pick"), el("b", {}, pick.lb?.name || short(pick.model)), el("small", {}, `${pick.usd_per_1k >= 0.001 ? money(pick.usd_per_1k, 3) : "under $0.001"} per 1k decisions · ${pick.median_s}s`)) : null,
      el("div", {}, el("span", { class: "small muted" }, "Pass every tier, every run"), el("b", {}, `${nPass} of ${rows.filter((r) => !r.untested).length}`), el("small", {}, "tier 3 = close calls with hard numbers")),
      opus ? el("div", {}, el("span", { class: "small muted" }, "Opus 5.5 for comparison"), el("b", {}, `${money(opus.usd_per_1k, 2)} / 1k`), el("small", {}, "writes a full answer; passed every tier too")) : null),
    el("div", { class: "vg-t", role: "table", "aria-label": "Decision models" },
      el("div", { class: "vg-r dmb-r vg-h small", role: "row" }, ["#", "Model", "World requests / week", "Our 3 tiers", "Cost / 1k decisions", "Verdict"].map((h) => el("span", { role: "columnheader" }, h))),
      (dmbAll ? rows : rows.slice(0, 10)).map((m, i) => el("div", { class: "vg-r dmb-r" + (m.untested || ok(m) ? "" : " dim"), role: "row", style: `--i:${i}` },
        el("span", { class: "vg-n" }, String(i + 1)),
        el("span", { class: "vg-m" }, el("b", {}, m.lb?.name || short(m.model)),
          el("small", { class: "muted" }, m.model.split("/")[0] + (m.lb ? ` · OpenRouter #${m.lb.rank}` : " · not in this week's top 10") + (m.free ? " · free" : ""))),
        el("span", { class: "vg-bar" }, el("i", { class: "u", style: `--w:${100 * (m.lb?.requests_n || 0) / maxReq}%` }),
          el("small", {}, `${m.lb?.requests || "—"} `, el("span", { class: /^\+/.test(m.lb?.change || "") ? "up" : "down" }, m.lb?.change || ""))),
        el("span", { class: "dmb-t" }, m.untested ? el("small", { class: "muted" }, "—") : [el("span", { class: "pips" }, ["1", "2", "3"].map((k) => pip(m.tiers[k]))),
          el("small", {}, `hard ${Math.round(100 * (m.tiers["3"]?.mean || 0))}%`)]),
        el("span", { class: "vg-bar" }, m.usd_per_1k != null ? [el("i", { class: "p", style: `--w:${Math.max(3, 100 * m.usd_per_1k / maxC)}%` }), el("small", {}, m.usd_per_1k >= 0.001 ? money(m.usd_per_1k, 3) : m.usd_per_1k > 0 ? "<$0.001" : "$0")] : el("small", {}, "—")),
        verdict(m)))),
    rows.length > 10 ? el("button", { type: "button", class: "lb-more", onclick: () => { dmbAll = !dmbAll; drawDecisionBoard(); } }, dmbAll ? "Show top 10" : `Show all ${rows.length}`) : null,
    el("p", { class: "small muted vg-foot" }, "Decision models only choose between options you give them and return a confidence; they don't write the plan. Use them for the choice step (route, approve, pick a design) and a chat model below to explain it."));
}
function drawPlanningDM() {
  const host = $("#dm-planning"); if (!host) return;
  let box = $("#bb-dm");
  if (!box) { box = el("div", { id: "bb-dm", class: "dm" }); host.append(box); }
  const P = state.planning;
  box.hidden = !P?.models?.length;
  // on the board, Decision making shows a pointer here instead of decision models
  drawDecisionBoard();
  const ptr = $("#bb-dm-ptr") || (() => { const n = el("div", { id: "bb-dm-ptr", class: "small dm-ptr" }); $("#bb-rows").before(n); return n; })();
  ptr.hidden = bbJob !== "DECISION";
  fill(ptr, el("b", {}, "Below: chat models we pay for, "), "ranked on the same Decision making use case. They write out the reasoning; the decision models above only pick an option. Full details in ",
    el("a", { href: "#jev" }, "Decision models →"));
  if (box.hidden) return;
  const spend = new Map(state.models.filter((m) => m.usage).map((m) => [m.id, m.usage.usd]));
  // decision models only: chat models are ranked in the Decision making use case on the board
  const ms = P.models.filter((m) => m.kind === "decision" && (m.in_lineup !== false || dmAll));
  const ok = (m) => m.basic_passk && m.major_passk;
  ms.sort((a, b) => (ok(b) - ok(a)) || (a.free - b.free) || ((a.usd_per_1k ?? 9) - (b.usd_per_1k ?? 9)) || ((a.median_s ?? 9) - (b.median_s ?? 9)));
  const nDM = ms.filter((m) => m.kind === "decision").length, nPass = ms.filter(ok).length;
  const ref = P.models.find((m) => m.kind === "reference");
  const maxC = Math.max(...ms.map((m) => m.usd_per_1k || 0), 1e-6);
  const pip = (t) => el("i", { class: t.passk ? "" : "x", title: `mean ${t.mean} · passed ${t.pass_runs}/${t.runs} runs` });
  const tag = (m) => m.kind === "chat" ? el("span", { class: "dm-k chat" }, spend.has(m.model) ? "chat · we use it" : "chat model")
    : el("span", { class: "dm-k" }, "decision model" + (m.free ? " · free" : ""));
  const verdict = (m) => m.model === P.pick ? el("div", { class: "bb-v best" }, el("b", {}, "★ Pick"), el("small", {}, "passes every tier, cheapest, fast"))
    : m.free && ok(m) ? el("div", { class: "bb-v keep" }, el("b", {}, "Passes"), el("small", {}, "free route: not used as evidence"))
    : ok(m) ? el("div", { class: "bb-v keep" }, el("b", {}, "✓ Passes"), el("small", {}, "every tier, every run"))
    : el("div", { class: "bb-v switch" }, el("b", {}, "✗ Fails"), el("small", {}, ["1", "2", "3"].filter((k) => !m.tiers[k].passk).map((k) => `tier ${k}`).join(", ") + (m.errors + m.refusals ? ` · ${m.errors + m.refusals} no-answer` : "")));
  const chatBest = ms.filter((m) => m.kind === "chat" && ok(m)).sort((a, b) => a.usd_per_1k - b.usd_per_1k)[0];
  const pick = ms.find((m) => m.model === P.pick);
  fill(box,
    el("div", { class: "dm-head" },
      el("div", {}, el("h3", {}, "Decision model leaderboard: who picks the right option?"),
        el("p", { class: "small muted" }, `${nDM} decision models from OpenRouter's decision leaderboard (openrouter.ai/rankings/decisions), on ${P.tasks} Champions decisions in 3 tiers, on real Champions trade-offs (system design, hosting, data, process): `
          + "pick the right design, name the main risk, check a hard constraint. Tier 3 = close calls where only one option meets every number. 3 runs, options shuffled each run.")),
      el("div", { class: "dm-kpis" },
        el("div", {}, el("b", {}, `${nPass}/${ms.length}`), el("span", {}, "pass every tier, every run")),
        pick ? el("div", {}, el("b", {}, short(pick.model)), el("span", {}, `pick · ${money(pick.usd_per_1k, 3)} per 1k decisions · ${pick.median_s}s`)) : null,
        el("div", {}, el("b", {}, (P.leaderboard_top || []).length ? `${(P.leaderboard_top || []).filter((x) => x.tested).length}/${P.leaderboard_top.length}` : "—"), el("span", {}, "of OpenRouter's live top 10 tested by us")))),
    dmLiveBoard(P, ok),
    planManager(P),
    el("div", { class: "dm-note small" }, el("b", {}, "How to read this: "),
      "decision models only choose between options you give them; they can't write the plan itself. Use them for the choice step (route, approve, pick a design) and a chat model to write the plan. "
      + (() => { const f = ms.filter((m) => !ok(m)).map((m) => short(m.model)); return f.length ? `The hard tier separates them: ${f.join(", ")} ${f.length > 1 ? "fail" : "fails"} it. Among passers, the hard-tier % shows who is closest to the edge.` : ""; })()),
    el("div", { class: "dm-rows", role: "list" }, (dmAll ? ms : ms.slice(0, 8)).map((m, i) => el("div", { class: "dm-row" + (ok(m) ? "" : " dim"), role: "listitem", style: `--i:${i}` },
      el("div", { class: "dm-name" }, el("strong", {}, short(m.model)), el("small", {}, m.model.split("/")[0]), tag(m)),
      el("div", { class: "dm-tiers" }, el("span", { class: "pips big" }, ["1", "2", "3"].map((k) => pip(m.tiers[k]))),
        el("small", {}, `hard tier ${Math.round(100 * (m.tiers["3"].mean || 0))}% · designs right ${Math.round(100 * (m.design_accuracy || 0))}%` + (m.wrong_design_tasks?.length ? ` · missed ${m.wrong_design_tasks.join(", ")}` : ""))),
      el("div", { class: "bb-cost" }, m.usd_per_1k != null ? [el("span", { class: "cbar" }, el("i", { style: `--w:${Math.max(3, 100 * (m.usd_per_1k || 0) / maxC)}%` })),
        el("b", {}, m.usd_per_1k ? money(m.usd_per_1k, 3) : "$0"), el("small", {}, `per 1k · ${m.median_s}s`)] : el("small", {}, "—")),
      el("div", { class: "dm-v" }, verdict(m),
        el("div", { class: "dm-acts" }, m.last_tested ? el("span", { class: "small muted" }, `tested ${m.last_tested}`) : null,
          m.in_lineup === false ? el("span", { class: "small muted" }, "removed") : [
            spendBtn("re-test", (P.lineup?.chat || []).includes(m.model) ? P.estimate.chat : P.estimate.decision,
              () => api("/api/planning/run", { models: [m.model], rerun: true, by: $("#n-by")?.value || "hub" }), "linkish"),
            el("button", { type: "button", class: "linkish", onclick: async () => { await api("/api/planning/models", { action: "remove", model: m.model }); loadPlanning(); } }, "remove")]))))),
    ms.length > 8 ? el("button", { type: "button", class: "lb-more", onclick: () => { dmAll = !dmAll; drawPlanningDM(); } }, dmAll ? "Show fewer" : `Show all ${ms.length} (incl. failures and free routes)`) : null,
    el("div", { class: "small muted dm-foot" }, `Reference: ${ref ? short(ref.model) + ` passed ${ok(ref) ? "every tier" : "not every tier"} at ${money(ref.usd_per_1k, 2)} per 1k` : "—"} · ${P.rules} · updated ${P.updated} · cost of this test ${money(P.spent, 2)}`));
}
// Planning & architecture: long written plans by the big models (Opus-class), for managers and HR. Not benchmarked yet.
const BIG_PLANNERS = ["anthropic/claude-opus-5.5", "openai/gpt-6.2-sol", "google/gemini-4-neon", "anthropic/claude-sonnet-5.5", "x-ai/grok-4.6", "moonshotai/kimi-k3"];
function bigPlanCard() {
  const B = state.bigplan, R = (B?.models || []).filter((m) => m.graded);
  const on = bbJob === "BIGPLAN";
  const head = [el("span", { class: "uc-art", "aria-hidden": "true", style: "--h:28" }),
    el("span", { class: "uc-grp" }, "Leadership · HR · Managers"),
    el("strong", { class: "uc-t" }, "Planning & architecture")];
  const click = () => openSheet("BIGPLAN");
  if (!R.length || B?.running) {
    const P = B?.progress || {};
    return el("button", { type: "button", class: "uc uc-big" + (on ? " on" : ""), onclick: click }, ...head,
      el("span", { class: "uc-a" }, "Long written plans where quality matters more than price: hiring plans, org design, roadmaps, system architecture. Opus-class flagships vs cheap challengers."),
      el("span", { class: "uc-pass" }, el("span", { class: "uc-meter" }, el("i", { style: `--w:${P.plans_total ? 100 * P.plans_done / P.plans_total : 0}%` })),
        B?.running ? `Testing now · ${P.plans_done || 0} of ${P.plans_total || "?"} plans written · $${(P.spent || 0).toFixed(2)} spent` : "Not benchmarked yet"),
      el("span", { class: "uc-go" }, "See the line-up →"));
  }
  const best = R[0], maxP = Math.max(...R.map((m) => m.usd_per_plan), 1e-9);
  return el("button", { type: "button", class: "uc uc-big" + (on ? " on" : ""), onclick: click }, ...head,
    el("span", { class: "uc-pass" }, el("span", { class: "uc-meter" }, el("i", { style: `--w:${100 * best.passed / best.tasks}%` })),
      `${R.filter((m) => m.passed === m.tasks).length}/${R.length} models pass all ${best.tasks} plans`),
    el("span", { class: "uc-best small" }, R[1] && R[1].passed === best.passed && R[1].score === best.score ? "Joint best: " : "Best: ", el("b", {}, R[1] && R[1].passed === best.passed && R[1].score === best.score ? `${short(best.model)} & ${short(R[1].model)}` : short(best.model)), ` · ${best.passed}/${best.tasks} plans · ${money(best.usd_per_plan, 3)} a plan`),
    el("span", { class: "uc-top" }, R.slice(0, 4).map((m, j) => el("span", { class: "uc-r" },
      el("em", {}, (() => { const k = R.findIndex((x) => x.passed === m.passed && x.score === m.score); return (R.filter((x) => x.passed === m.passed && x.score === m.score).length > 1 ? "=" : "") + (k + 1); })()), el("b", {}, short(m.model)), el("i", { style: `--w:${100 * m.usd_per_plan / maxP}%` }), el("small", {}, `${m.passed}/${m.tasks}`)))),
    el("span", { class: "uc-go" }, "See every plan, ranked →"));
}
// ---------- Planning & architecture on the board ----------
async function loadBigPlan() {
  state.bigplan = await api("/api/bigplan").catch(() => null);
  if (state.overview) { const g = $("#uc-grid"); if (g) { const old = g.querySelector(".uc-big"); if (old) old.replaceWith(bigPlanCard()); } drawBigPlan(); drawLB();
    const sb = $('.ucs-back[data-lane="BIGPLAN"] .ucs-body'); if (sb) { sb.replaceChildren(bpVerdict()); drawBigPlan(sb); } }
  clearTimeout(loadBigPlan.t); if (state.bigplan?.running) loadBigPlan.t = setTimeout(loadBigPlan, 15000);
}
function drawBigPlan(host) {
  let box;
  if (host) box = host.querySelector(".bp") || host.appendChild(el("div", { class: "vg bp" }));
  else {
    const rowsEl = $("#bb-rows"); if (!rowsEl) return;
    box = $("#bb-bigplan");
    if (!box) { box = el("div", { id: "bb-bigplan", class: "vg bp" }); rowsEl.before(box); }
    box.hidden = bbJob !== "BIGPLAN";
    if (box.hidden) return;
  }
  const B = state.bigplan || {}, R = (B.models || []), P = B.progress || {};
  const titles = B.task_titles || {};
  const fam = (id) => id.split("/")[0];
  const maxP = Math.max(...R.map((m) => m.usd_per_plan || 0), 1e-9);
  const verdict = (m, i) => !m.graded ? el("div", { class: "bb-v" }, el("b", {}, "Waiting"), el("small", {}, "not graded yet"))
    : (i === 0 || (m.passed === R[0].passed && m.score === R[0].score)) ? el("div", { class: "bb-v best" }, el("b", {}, i === 0 && !(R[1] && R[1].passed === m.passed && R[1].score === m.score) ? "★ Best plans" : "★ Joint best"), el("small", {}, `${m.passed}/${m.tasks} passed · ${Math.round(100 * m.score)}% of checklist`))
    : m.passed === m.tasks ? el("div", { class: "bb-v keep" }, el("b", {}, "✓ Passes all"), el("small", {}, `${Math.round(100 * m.score)}% of checklist`))
    : el("div", { class: "bb-v " + (m.passed >= m.tasks * 0.75 ? "keep" : "switch") }, el("b", {}, `${m.passed}/${m.tasks} passed`), el("small", {}, m.broken ? `broke a hard limit in ${m.broken}` : `${Math.round(100 * m.score)}% of checklist`));
  const cell = (t, m) => {
    const tip = t.status !== "graded" ? (titles[t.task] || t.task) + ` · ${t.status}`
      : `${titles[t.task] || t.task}\n${Math.round(100 * t.score)}% of checklist${t.broken?.length ? `\nBROKE: ${t.broken.join("; ")}` : ""}${t.missed?.length ? `\nMissed: ${t.missed.join("; ")}` : ""}`;
    return el("a", { class: "bp-c " + (t.status !== "graded" ? "na" : t.passed ? "ok" : t.broken?.length ? "bad" : "mid"), title: tip + "\nClick to read this plan",
      href: `#tests/planning/${t.task}`, onclick: () => { TS.model = m.model; } });
  };
  fill(box,
    el("div", { class: "vg-head" },
      el("div", {}, el("h3", {}, "Planning & architecture: the big models, ranked"),
        el("p", { class: "small muted" }, `${B.tasks || 12} long written plans a manager would ask for (hiring, org design, roadmap, architecture, cost cuts, migrations). `
          + "Two judges from different labs (Claude Sonnet 5.5 and GPT-6.2 Sol) check every plan against an 8-point checklist and its hard limits (budget, headcount, deadlines). "
          + "A plan passes at 7 of 8 with no limit broken. Hover a square to see what a model missed.")),
      B.running ? el("div", { class: "bp-live small" }, el("span", { class: "live-dot", "aria-hidden": "true" }),
        `Testing now · ${P.plans_done}/${P.plans_total} plans written · ${P.graded}/${P.graded_total} gradings · $${(P.spent || 0).toFixed(2)} of $${B.cap} cap`) : null),
    R.length ? el("div", { class: "vg-t", role: "table", "aria-label": "Planning benchmark" },
      el("div", { class: "vg-r bp-r vg-h small", role: "row" }, ["#", "Model", "12 plans (hover)", "Checklist", "Cost per plan", "Verdict"].map((h) => el("span", { role: "columnheader" }, h))),
      R.map((m, i) => el("div", { class: "vg-r bp-r" + (m.graded && m.passed < m.tasks * 0.5 ? " dim" : ""), role: "row", style: `--i:${i}` },
        el("span", { class: "vg-n" }, (() => { const k = R.findIndex((x) => x.passed === m.passed && x.score === m.score); const tie = R.filter((x) => x.passed === m.passed && x.score === m.score).length > 1; return (tie ? "=" : "") + (k + 1); })()),
        el("span", { class: "vg-m" }, el("b", {}, short(m.model)), el("small", { class: "muted" }, `${fam(m.model)} · ${m.median_words ?? "—"} words · ${m.median_s ?? "—"}s`)),
        el("span", { class: "bp-cells" }, (m.per_task || []).map((t) => cell(t, m))),
        el("span", { class: "vg-bar" }, el("i", { class: "u", style: `--w:${100 * (m.score || 0)}%` }), el("small", {}, m.score != null ? `${Math.round(100 * m.score)}%` : "—")),
        el("span", { class: "vg-bar" }, el("i", { class: "p", style: `--w:${Math.max(3, 100 * (m.usd_per_plan || 0) / maxP)}%` }), el("small", {}, money(m.usd_per_plan || 0, 3))),
        verdict(m, i)))) :
      el("div", { class: "bp-lineup" }, (B.lineup || []).map((x) => el("span", {}, el("b", {}, short(x.model)), el("small", {}, x.out_per_m != null ? `$${x.in_per_m} / $${x.out_per_m} per 1M` : "")))),
    el("p", { class: "small muted vg-foot" }, `Judges are flagships too, so family bias is possible (Sonnet grades Opus, Sol grades Astra); an item counts fully only when both judges agree. `
      + `Cost per plan is what OpenRouter charged for writing it. Plans spent so far: ${money(B.spent_plans || 0, 2)} · grading: ${money(B.spent_judges || 0, 2)}.`));
}
function drawUseCases(o, lanes, res, spend) {
  $("#uc-sub").textContent = `${lanes.length} use cases benchmarked · new ones are added as teams ask. Click one to see its full ranking.`;
  const groups = [...new Set(lanes.map((L) => UC_GROUP[L.lane] || "Other"))];
  fill($("#uc-grid"), lanes.map((L, i) => {
    const ms = L.models.filter((m) => !m.reference && m.usd_per_task > 0);
    const pass = ms.filter((m) => m.passed).sort((a, b) => a.usd_per_task - b.usd_per_task);
    const ours = ms.filter((m) => spend.has(m.model)), oursPass = ours.filter((m) => m.passed);
    const ourTop = [...ours].sort((a, b) => spend.get(b.model) - spend.get(a.model))[0];
    const best = pass[0], max = Math.max(...pass.slice(0, 4).map((m) => m.usd_per_task), 1e-9);
    return el("button", { type: "button", class: "uc" + (bbJob === L.lane ? " on" : ""), style: `--i:${i}`, "data-lane": L.lane, onclick: () => openSheet(L.lane) },
      el("span", { class: "uc-art", "aria-hidden": "true", style: `--h:${[212, 168, 262, 190, 140, 230, 285][i % 7]}` }),
      el("span", { class: "uc-grp" }, UC_GROUP[L.lane] || "Other"),
      el("strong", { class: "uc-t" }, L.label),
      el("span", { class: "uc-pass" }, el("span", { class: "uc-meter" }, el("i", { style: `--w:${100 * pass.length / Math.max(1, ms.length)}%` })), `${pass.length}/${ms.length} models pass · ${oursPass.length}/${ours.length} of ours`),
      best ? el("span", { class: "uc-best small" }, "Best value: ", el("b", {}, short(best.model)), ` · ${money(1000 * best.usd_per_task, 3)}/1k`) : null,
      el("span", { class: "uc-more" }, el("span", { class: "uc-more-in" },
        el("span", { class: "uc-a" }, L.about),
        el("span", { class: "uc-top" }, pass.slice(0, 3).map((m, j) => el("span", { class: "uc-r" + (spend.has(m.model) ? " ours" : "") },
          el("em", {}, ["1", "2", "3"][j]), el("b", {}, short(m.model)), el("i", { style: `--w:${100 * m.usd_per_task / max}%` }), el("small", {}, money(1000 * m.usd_per_task, 3))))),
        ourTop ? el("span", { class: "uc-ours" }, `Our most-used: ${short(ourTop.model)} ${ourTop.passed ? "✓ passes" : "✗ fails"}` + (ourTop.passed && best && best.model !== ourTop.model ? ` · ${best.usd_per_task < ourTop.usd_per_task ? Math.round(100 * (1 - best.usd_per_task / ourTop.usd_per_task)) + "% cheaper option" : ""}` : "")) : null,
        el("span", { class: "uc-go" }, "See the ranking →"))));
  }), el("i", { class: "uc-break", "aria-hidden": "true" }), bigPlanCard(), feCard(), el("div", { class: "uc add" }, el("span", { class: "uc-grp" }, "Coming"), el("strong", { class: "uc-t" }, "Your use case"),
    el("span", { class: "uc-a" }, "Need a model for a new job? Ask in \"Help me choose\" and it gets queued for benchmarking."),
    el("a", { class: "btn btn-ghost btn-small", href: "#choose" }, "Suggest a use case")));
  ucHoverInit();
}
// One open tile at a time. It only changes when the mouse really moves onto another tile and rests there,
// never because the layout shifted under a still cursor (that caused the flicker loop).
let ucTimer = null;
function ucOpen(t) { $$("#uc-grid > .uc[data-lane]").forEach((x) => x.classList.toggle("open", x === t)); }
function ucDefault() { const g = $("#uc-grid"); ucOpen(g?.querySelector(".uc.on[data-lane]") || g?.querySelector(".uc[data-lane]")); }
function ucHoverInit() {
  const g = $("#uc-grid"); if (!g) return;
  ucDefault();
  if (g.dataset.hover) return; g.dataset.hover = "1";
  g.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !matchMedia("(min-width: 1100px)").matches) return;
    if (Math.abs(e.movementX) + Math.abs(e.movementY) === 0) return;
    const t = e.target.closest(".uc[data-lane]"); if (!t || t.classList.contains("open")) { clearTimeout(ucTimer); return; }
    clearTimeout(ucTimer); ucTimer = setTimeout(() => ucOpen(t), 160);
  });
  g.addEventListener("pointerleave", () => { clearTimeout(ucTimer); ucTimer = setTimeout(ucDefault, 500); });
  g.addEventListener("pointerenter", () => clearTimeout(ucTimer));
  g.addEventListener("focusin", (e) => { const t = e.target.closest(".uc[data-lane]"); if (t) ucOpen(t); });
}

// ---------- hero scoreboard: every benchmarked model, cost vs jobs passed, sized by team spend ----------
let boardFilter = "all";
function boardData(o) {
  const lanes = (o.lanes || []).filter((l) => l.lane !== "DESIGN");
  const M = {};
  lanes.forEach((L) => (L.models || []).forEach((m) => {
    const x = M[m.model] = M[m.model] || { id: m.model, cost: [], passed: [], tested: 0, reference: m.reference };
    if (m.usd_per_task > 0) x.cost.push(m.usd_per_task);
    x.tested++; if (m.passed) x.passed.push(L.lane);
  }));
  return Object.values(M).filter((m) => m.cost.length).map((m) => {
    const sm = state.models.find((x) => x.id === m.id);
    const best = (o.lanes || []).filter((l) => l.best === m.id).map((l) => l.lane);
    return { ...m, cost1k: 1000 * m.cost.reduce((a, b) => a + b, 0) / m.cost.length, spend: sm?.usage?.usd || 0,
      ours: !!sm?.usage && !m.reference, best, kind: m.reference ? "ref" : sm?.usage ? "ours" : "market" };
  });
}
function drawBoard(o) {
  const box = $("#board-chart"); if (!box) return;
  const all = boardData(o), D = boardFilter === "ours" ? all.filter((d) => d.kind !== "market") : all;
  const W = Math.max(320, box.clientWidth), H = W < 600 ? 360 : 440, P = { l: W < 600 ? 34 : 56, r: 18, t: 22, b: 46 };
  const xs = all.map((d) => d.cost1k), lo = Math.floor(Math.log10(Math.min(...xs)) * 2) / 2, hi = Math.ceil(Math.log10(Math.max(...xs)) * 2) / 2;
  const maxJobs = Math.max(...all.map((d) => d.tested)), minJobs = Math.min(...all.map((d) => d.passed.length));
  const X = (v) => P.l + (W - P.l - P.r) * (Math.log10(v) - lo) / (hi - lo);
  const Y = (n) => P.t + (H - P.t - P.b) * (1 - (n - minJobs + 0.5) / (maxJobs - minJobs + 1));
  const maxSpend = Math.max(...all.map((d) => d.spend), 1);
  const k = W < 600 ? 0.6 : 1;
  const R = (d) => k * (d.kind === "ours" ? 7 + 22 * Math.sqrt(d.spend / maxSpend) : d.kind === "ref" ? 9 : 6);
  // deterministic spread so models with the same job count don't sit on one line
  const jitter = (id) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 997; return (h / 997 - 0.5) * 0.6; };
  const NS = "http://www.w3.org/2000/svg", mk = (t, a = {}, ...kids) => { const n = document.createElementNS(NS, t); for (const k in a) n.setAttribute(k, a[k]); kids.forEach((c) => c && n.append(c)); return n; };
  const svg = mk("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "board-svg" });
  // sweet spot: cheapest third of the axis, top job count
  const sweetX = X(10 ** (lo + (hi - lo) * 0.38));
  const sTop = Y(maxJobs + 0.5), sBot = Y(maxJobs - 0.5);
  svg.append(mk("rect", { x: P.l, y: sTop, width: sweetX - P.l, height: sBot - sTop, rx: 12, class: "sweet" }),
    mk("text", { x: P.l + 8, y: sTop - 6, class: "sweet-t" }, document.createTextNode(W < 600 ? "▲ Sweet spot" : "▲ Sweet spot: cheap and passes every job")));
  for (let n = minJobs; n <= maxJobs; n++) svg.insertBefore(mk("rect", { x: P.l, y: Y(n + 0.5), width: W - P.l - P.r, height: Y(n - 0.5) - Y(n + 0.5), class: "band" + (n % 2 ? " odd" : "") }), svg.firstChild),
    svg.append(mk("text", { x: P.l - 10, y: Y(n) + 4, class: "ax", "text-anchor": "end" }, document.createTextNode(String(n))));
  for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) { const v = 10 ** e;
    svg.append(mk("line", { x1: X(v), x2: X(v), y1: P.t - 14, y2: H - P.b, class: "grid v" }),
      mk("text", { x: X(v), y: H - P.b + 18, class: "ax", "text-anchor": "middle" }, document.createTextNode(v < 1 ? `$${v}` : `$${v.toLocaleString()}`))); }
  svg.append(mk("text", { x: (P.l + W - P.r) / 2, y: H - 8, class: "ax t", "text-anchor": "middle" }, document.createTextNode("Cost per 1,000 tasks on our benchmark (log scale) →")),
    mk("text", { x: 12, y: P.t + (H - P.t - P.b) / 2, class: "ax t", "text-anchor": "middle", transform: `rotate(-90 12 ${P.t + (H - P.t - P.b) / 2})` }, document.createTextNode(W < 600 ? "Jobs passed" : `Jobs passed (of ${maxJobs})`)));
  const tip = el("div", { class: "board-tip", hidden: true });
  const sorted = [...D].sort((a, b) => R(b) - R(a));
  const pos = new Map(sorted.map((d) => [d.id, [X(d.cost1k), Y(d.passed.length + jitter(d.id)), R(d)]]));
  const placed = [...pos.values()].map(([x, y, r]) => [x - r, y - r, x + r, y + r]);  // labels must not cover any bubble
  placed.push([P.l, sTop - 20, P.l + (W < 600 ? 90 : 270), sTop]);  // nor the sweet-spot caption
  const topSpend = new Set([...D].filter((d) => d.kind === "ours").sort((a, b) => b.spend - a.spend).slice(0, W < 600 ? 3 : 99).map((d) => d.id));
  sorted.forEach((d, i) => {
    const [cx, cy, r] = pos.get(d.id);
    const g = mk("g", { class: `dot-g ${d.kind}`, style: `--i:${i}`, tabindex: 0, role: "button", "aria-label": `${d.id}: passed ${d.passed.length} of ${d.tested} jobs, $${d.cost1k.toFixed(3)} per 1,000 tasks` },
      d.kind === "ref" ? mk("polygon", { points: `${cx},${cy - r - 2} ${cx + r + 2},${cy} ${cx},${cy + r + 2} ${cx - r - 2},${cy}`, class: "mark" })
        : mk("circle", { cx, cy, r, class: "mark" }));
    const show = (e) => {
      fill(tip, el("strong", {}, d.id), el("div", {}, `Passed ${d.passed.length} of ${d.tested} jobs · ${money(d.cost1k, 3)} per 1,000 tasks`),
        d.kind === "ours" ? el("div", {}, `Team spend: ${money(d.spend, 2)} in 30 days`) : el("div", {}, d.kind === "ref" ? "Our reference model" : "We don't use it"),
        d.best.length ? el("div", { class: "tip-best" }, "★ Best value for " + d.best.map(laneLabel).join(", ")) : null,
        el("div", { class: "muted" }, "Click to open"));
      tip.hidden = false; const b = box.getBoundingClientRect(), px = e.clientX ? e.clientX - b.left : cx, py = e.clientY ? e.clientY - b.top : cy;
      tip.style.left = `${Math.min(px + 14, b.width - 250)}px`; tip.style.top = `${Math.max(0, py - 10)}px`;
    };
    g.addEventListener("pointerenter", show); g.addEventListener("pointermove", show); g.addEventListener("focus", show);
    g.addEventListener("pointerleave", () => { tip.hidden = true; }); g.addEventListener("blur", () => { tip.hidden = true; });
    g.addEventListener("click", () => { if (state.models.find((m) => m.id === d.id)) openModel(d.id); });
    g.addEventListener("keydown", (e) => { if (e.key === "Enter") g.dispatchEvent(new Event("click")); });
    svg.append(g);
    // labels: our models with real spend, the reference, and best-value winners; skip if it would collide
    if ((d.kind === "ours" && d.spend > 1.5 && topSpend.has(d.id)) || (W >= 600 && (d.kind === "ref" || d.best.length))) {
      const t = short(d.id), w = t.length * 6.4, lx = cx + r + 5, ly = cy + 4;
      const box2 = [lx, ly - 11, lx + w, ly + 3];
      const own = [cx - r, cy - r, cx + r, cy + r];
      const hit = (b) => placed.some((p) => !(p[0] === own[0] && p[1] === own[1]) && !(b[2] < p[0] || b[0] > p[2] || b[3] < p[1] || b[1] > p[3]));
      const left = [cx - r - 5 - w, ly - 11, cx - r - 5, ly + 3];
      const above = [cx - w / 2, cy - r - 17, cx + w / 2, cy - r - 3], below = [cx - w / 2, cy + r + 3, cx + w / 2, cy + r + 17];
      const ok = (b) => b[0] > P.l - 4 && b[2] < W - 2 && b[1] > 0 && !hit(b);
      const spot = ok(box2) ? [box2, lx, "start", ly] : ok(left) ? [left, cx - r - 5, "end", ly]
        : ok(above) ? [above, cx, "middle", cy - r - 6] : ok(below) ? [below, cx, "middle", cy + r + 14] : null;
      if (spot) {
        placed.push(spot[0]);
        svg.append(mk("text", { x: spot[1], y: spot[3], "text-anchor": spot[2], class: "lbl " + d.kind, style: `--i:${i}` }, document.createTextNode(t)));
      }
    }
  });
  fill(box, svg, tip);
  rankTable($("#board-table"), ["Model", "Ours?", "Jobs passed", "Cost / 1k tasks", "Team spend, 30 days", "Best value for"],
    [...all].sort((a, b) => b.passed.length - a.passed.length || a.cost1k - b.cost1k).map((d) => [d.id, d.kind === "ours" ? "Yes" : d.kind === "ref" ? "Reference" : "No",
      `${d.passed.length}/${d.tested}`, money(d.cost1k, 3), d.spend ? money(d.spend, 2) : "—", d.best.map(laneLabel).join(", ") || "—"]));

}
let boardResize = null;

// ---------- the headline: our stack vs the market ----------
const VERDICT = {
  keep: { label: "Keep", icon: "✓", cls: "v-keep" },
  switch: { label: "Cheaper option", icon: "⇄", cls: "v-switch" },
  upgrade: { label: "Newer version", icon: "↑", cls: "v-upgrade" },
  test: { label: "Test first", icon: "?", cls: "v-test" },
};
function drawStack(o) {
  const S = o.stack || {}, rows = S.rows || [], sum = S.summary || {};
  const B = o.bench_stats || {}, nJobs = (o.lanes || []).filter((l) => l.lane !== "DESIGN").length;
  const ago = o.benchmark_at ? o.benchmark_at : "";
  if ($("#hero-date")) fill($("#hero-date"), el("i", {}), `Live · last run ${ago}`);
  const stat = (big, label) => el("div", { class: "hb-stat" }, el("b", {}, big), el("span", {}, label));
  fill($("#hero-kpis"), stat(int(B.models), "models tested"), stat(String(nJobs), "real jobs"), stat(int(B.tasks), "test tasks"),
    stat(int(B.calls), "test runs"), stat(money(sum.save_month, 0), "possible saving / month"));
  // action board: one column per verdict, plain "from → to" cards, biggest money first
  if ($("#stack-chart")) {
  const box = $("#stack-chart");
  const groups = [
    { v: "switch", title: "Switch and save", sub: "A cheaper model passed the same jobs", list: rows.filter((r) => r.verdict === "switch").sort((x, y) => y.cheaper.save_month - x.cheaper.save_month) },
    { v: "upgrade", title: "Upgrade", sub: "A newer version is out", list: rows.filter((r) => r.verdict === "upgrade") },
    { v: "test", title: "Test first", sub: "We pay for it but haven't tested it", list: rows.filter((r) => r.verdict === "test") },
    { v: "keep", title: "Keep", sub: "Already the best value", list: rows.filter((r) => r.verdict === "keep") },
  ].filter((g) => g.list.length);
  const maxSave = Math.max(...rows.map((r) => r.cheaper?.save_month || 0), 1);
  let showAll = false;
  const card = (r, i, g) => {
    const V = VERDICT[r.verdict] || VERDICT.keep;
    const main = el("div", { class: "ab-from" }, el("strong", {}, short(r.model)), el("span", { class: "small muted" }, `${money(r.usd, 2)} / 30 days`));
    let body = null;
    if (g.v === "switch") body = [
      el("div", { class: "ab-arrow", "aria-hidden": "true" }, "→"),
      el("div", { class: "ab-to" }, el("strong", {}, short(r.cheaper.model)), el("span", { class: "small muted" }, `${r.cheaper.times}× cheaper, passed the same ${r.cheaper.jobs.length} jobs`)),
      el("div", { class: "ab-save" }, el("b", {}, `${money(r.cheaper.save_month, 2)}`), el("span", {}, "saved / month"),
        el("span", { class: "ab-meter" }, el("i", { style: `--w:${Math.max(4, 100 * r.cheaper.save_month / maxSave)}%` })))];
    else if (g.v === "upgrade" && r.newer) body = [el("div", { class: "ab-arrow", "aria-hidden": "true" }, "↑"),
      el("div", { class: "ab-to" }, el("strong", {}, short(r.newer.model)), el("span", { class: "small muted" }, "newer release, test it on our jobs"))];
    else if (g.v === "test") body = [el("div", { class: "ab-note small muted" }, `${int(r.requests)} requests in 30 days, no benchmark yet`)];
    else body = [el("div", { class: "ab-note small muted" }, r.best_for?.length ? `Best value for ${r.best_for.map(laneLabel).join(", ")}` : (r.why || "Nothing cheaper passed the same jobs"))];
    return el("button", { type: "button", class: `ab-card ${g.v}`, style: `--i:${i}`, onclick: () => openModel(r.model),
      "aria-label": `${V.label}: ${r.model}` }, main, body,
      el("div", { class: "ab-tags" }, r.world ? el("span", { class: "tag world" }, `World #${r.world.rank}`) : null,
        r.fails?.length ? el("span", { class: "tag new" }, `Fails ${r.fails.length} job${r.fails.length > 1 ? "s" : ""}`) : null));
  };
  const render = () => fill(box, groups.map((g) => {
    const V = VERDICT[g.v], list = showAll ? g.list : g.list.slice(0, g.v === "switch" ? 5 : 4);
    const total = g.v === "switch" ? g.list.reduce((a, r) => a + r.cheaper.save_month, 0) : g.list.reduce((a, r) => a + r.usd, 0);
    return el("section", { class: `ab-col ${g.v}` },
      el("header", {}, el("span", { class: "vpill " + V.cls }, el("b", { "aria-hidden": "true" }, V.icon), g.title),
        el("span", { class: "ab-count" }, String(g.list.length)),
        el("p", { class: "small muted" }, g.sub, " · ", el("strong", {}, g.v === "switch" ? `${money(total, 2)}/mo to save` : `${money(total, 2)} spend`))),
      list.map((r, i) => card(r, i, g)),
      g.list.length > list.length ? el("span", { class: "small muted" }, `+${g.list.length - list.length} more`) : null);
  }));
  render();
  const more = $("#stack-more");
  more.hidden = !groups.some((g) => g.list.length > (g.v === "switch" ? 5 : 4));
  more.onclick = () => { showAll = !showAll; more.textContent = showAll ? "Show fewer" : `Show all ${rows.length} models`; render(); };
  more.textContent = `Show all ${rows.length} models`;
  rankTable($("#stack-table"), ["Model", "Spend", "Verdict", "Our cost / 1k tasks", "Cheaper model that passed the same jobs", "Est. saving / month", "Newer version", "World rank"],
    rows.map((r) => [r.model, money(r.usd, 2), (VERDICT[r.verdict] || {}).label, r.own_cost_per_1k ? money(r.own_cost_per_1k, 3) : "—",
      r.cheaper ? `${r.cheaper.model} (${r.cheaper.times}×)` : "—", r.cheaper && r.verdict === "switch" ? money(r.cheaper.save_month, 2) : "—",
      r.newer ? r.newer.model : "—", r.world ? `#${r.world.rank}` : "—"]));
  }
  // company focus: the world's most-used models we don't use, compared with what we do use
  if (!$("#rank-world")) return;
  const W = (S.world || []).map((w) => ({ ...w, n: parseCount(w.requests) })).filter((w) => w.n);
  const miss = W.filter((w) => !w.we_use);
  const ourTop = state.models.filter((m) => m.usage && m.out_per_m != null).sort((x, y) => y.usage.usd - x.usage.usd)[0];
  $("#rank-world-note").textContent = S.world_week ? `OpenRouter's 10 most-used models, week of ${S.world_week}` : "";
  const dots = el("div", { class: "top10", "aria-label": `We use ${W.length - miss.length} of the world's top ${W.length}` },
    W.map((w) => el("span", { class: "t10 " + (w.we_use ? "t10-use" : "t10-miss"), title: `#${w.rank} ${w.name}: ${w.we_use ? "we use it" : "we don't use it"}` }, String(w.rank))),
    el("span", { class: "small" }, el("strong", {}, `${W.length - miss.length} of ${W.length}`), " in our stack"));
  const clean = (t) => (t || "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").split(/(?<=\.)\s/)[0];
  const ratio = (a, b) => { const r = a / b; return r >= 1 ? `${r >= 10 ? Math.round(r) : r.toFixed(1)}× pricier` : `${(1 / r) >= 10 ? Math.round(1 / r) : (1 / r).toFixed(1)}× cheaper`; };
  const cards = miss.map((w) => {
    const c = w.catalog || {}, trend = w.change || "";
    const down = trend.startsWith("-"), cheaper = ourTop && c.out_per_m != null && c.out_per_m < ourTop.out_per_m;
    const btn = benchControl(w.model.split(":")[0], `World #${w.rank} on OpenRouter; we don't use it yet`);
    return el("div", { class: "pop" },
      el("div", { class: "pop-head" },
        el("span", { class: "pop-rank" }, `#${w.rank}`),
        el("div", {}, el("strong", {}, w.name), el("div", { class: "small muted" }, `${w.model.split("/")[0]} · ${w.requests} tokens/week · `,
          el("span", { class: down ? "trend down" : "trend up" }, `${down ? "▼" : "▲"} ${trend.replace(/^[+-]/, "")} vs last week`)))),
      c.description ? el("p", { class: "small", style: "margin:0" }, clean(c.description)) : null,
      ourTop && c.out_per_m != null ? el("div", { class: "pop-cmp" },
        el("div", {}, el("span", { class: "small muted" }, "This model"), el("b", {}, `$${c.in_per_m} / $${c.out_per_m}`)),
        el("div", {}, el("span", { class: "small muted" }, `${short(ourTop.id)} (our biggest spend)`), el("b", {}, `$${ourTop.in_per_m} / $${ourTop.out_per_m}`)),
        el("span", { class: "pop-ratio " + (cheaper ? "good" : "") }, ratio(c.out_per_m, ourTop.out_per_m) + " per output token")) : null,
      el("p", { class: "pop-why small" }, w.tested ? `Our test: passed ${w.passes.length} of 7 jobs.`
        : cheaper ? `Worth testing: cheaper than our most-used model${c.context ? ` and reads ${int(c.context)} tokens at once` : ""}. If it passes our jobs it could cut cost.`
        : "Pricier than our most-used model, so only worth testing if a job needs better quality."),
      btn, el("a", { class: "small", href: `https://openrouter.ai/${w.model}`, target: "_blank", rel: "noopener" }, "Model page on OpenRouter ↗"));
  });
  fill($("#rank-world"), dots, cards.length ? cards : el("p", { class: "muted small" }, W.length ? "We use every model in the world's top 10." : "No world ranking loaded yet."));
  $("#rank-world-take").textContent = "";
  rankTable($("#rank-world-table"), ["Model", "World rank", "Tokens / week", "We use it", "Our test"],
    W.map((w) => [w.name, `#${w.rank}`, w.requests, w.we_use ? "Yes" : "No", w.tested ? `${w.passes.length}/7 jobs` : "—"]));
}

function drawRankings(o) {
  // 1. where our AI money goes: concentration bar + rows with share, 30-day sparkline, trend and benchmark verdict
  const used = state.models.filter((m) => m.usage).sort((a, b) => b.usage.usd - a.usage.usd);
  const total = used.reduce((a, m) => a + m.usage.usd, 0) || 1;
  const top = used.slice(0, 8), rest = used.slice(8), restUsd = rest.reduce((a, m) => a + m.usage.usd, 0);
  const SH = ["#f26b1d", "#f5894a", "#f8a674", "#fbc39f", "#c2410c", "#9a3412", "#e07a44", "#d4956b"];
  const rowsS = new Map(((o.stack || {}).rows || []).map((r) => [r.model, r]));
  const days = (() => { const d = [], t = new Date(); for (let i = 29; i >= 0; i--) { const x = new Date(t); x.setUTCDate(t.getUTCDate() - i); d.push(x.toISOString().slice(0, 10)); } return d; })();
  const segs = el("div", { class: "mf-bar", role: "img", "aria-label": top.map((m) => `${short(m.id)} ${Math.round(100 * m.usage.usd / total)}%`).join(", ") },
    top.map((m, i) => el("i", { "data-id": m.id, style: `flex:${m.usage.usd};background:${SH[i]};--i:${i}`, title: `${short(m.id)}: ${money(m.usage.usd, 2)} (${Math.round(100 * m.usage.usd / total)}%)` },
      m.usage.usd / total > 0.08 ? `${Math.round(100 * m.usage.usd / total)}%` : "")),
    restUsd ? el("i", { class: "rest", style: `flex:${restUsd}`, title: `${rest.length} other models: ${money(restUsd, 2)}` }) : null);
  const two = top.slice(0, 2).reduce((a, m) => a + m.usage.usd, 0);
  const spark = (m, color) => {
    const v = days.map((d) => m.usage.by_day?.[d] || 0), mx = Math.max(...v, 1e-9), W = 120, H = 30;
    const pts = v.map((y, i) => `${(i * W / 29).toFixed(1)},${(H - 2 - (H - 4) * y / mx).toFixed(1)}`).join(" ");
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("class", "mf-spark"); svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = `<polygon points="0,${H} ${pts} ${W},${H}" fill="${color}" opacity=".22"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
    return svg;
  };
  const trend = (m) => { const v = days.map((d) => m.usage.by_day?.[d] || 0), a7 = v.slice(-7).reduce((a, b) => a + b, 0), b7 = v.slice(-14, -7).reduce((a, b) => a + b, 0);
    if (!b7 && !a7) return el("span", { class: "mf-trend flat" }, "–");
    if (!b7) return el("span", { class: "mf-trend up" }, "new");
    const pct = Math.round(100 * (a7 - b7) / b7); return el("span", { class: "mf-trend " + (pct > 5 ? "up" : pct < -5 ? "down" : "flat"), title: "last 7 days vs the 7 before" }, `${pct > 0 ? "▲" : pct < 0 ? "▼" : "•"} ${Math.abs(pct)}%`); };
  const rowsEl = top.map((m, i) => {
    const r = rowsS.get(m.id), V = VERDICT[r?.verdict] || null;
    const row = el("button", { type: "button", class: "mf-row", style: `--i:${i}`, "data-id": m.id, onclick: () => openModel(m.id) },
      el("span", { class: "mf-dot", style: `background:${SH[i]}` }),
      el("span", { class: "mf-name" }, el("strong", {}, short(m.id)),
        el("span", { class: "small muted" }, `${int(m.usage.requests)} requests · ${m.usage.keys.length} key${m.usage.keys.length === 1 ? "" : "s"}`)),
      spark(m, SH[i]),
      trend(m),
      el("span", { class: "mf-verdict" }, V ? el("span", { class: "vpill " + V.cls }, el("b", { "aria-hidden": "true" }, V.icon), r.verdict === "switch" && r.cheaper ? `save ${money(r.cheaper.save_month, 0)}/mo` : V.label) : null),
      el("span", { class: "mf-usd" }, el("b", {}, money(m.usage.usd, 2)), el("small", {}, `${Math.round(100 * m.usage.usd / total)}%`)));
    const hl = (on) => { segs.querySelectorAll("i").forEach((x) => x.classList.toggle("dim", on && x.dataset.id !== m.id)); };
    row.addEventListener("pointerenter", () => hl(true)); row.addEventListener("pointerleave", () => hl(false));
    row.addEventListener("focus", () => hl(true)); row.addEventListener("blur", () => hl(false));
    return row;
  });
  fill($("#rank-team"),
    el("div", { class: "mf-head" }, el("b", {}, money(total, 2)), el("span", {}, " in 30 days · "), el("strong", {}, `${Math.round(100 * two / total)}%`), el("span", {}, ` goes to just 2 models`)),
    segs,
    el("details", { class: "small mf-more" }, el("summary", {}, `Per-model breakdown: top ${rowsEl.length} models, trend and verdict`),
      el("div", { class: "mf-rows" }, rowsEl),
      rest.length ? el("p", { class: "small muted", style: "margin:4px 0 0" }, `+ ${rest.length} more models: ${money(restUsd, 2)} together`) : null));
  rankTable($("#rank-team-table"), ["Model", "Spend", "Share", "Requests", "Verdict"],
    used.map((m) => [m.id, money(m.usage.usd, 2), `${Math.round((100 * m.usage.usd) / total)}%`, int(m.usage.requests), (VERDICT[rowsS.get(m.id)?.verdict] || {}).label || "—"]));
  // 2. OpenRouter's decision-model leaderboard now lives on the Decision models tab
  if (!$("#rank-dec")) return;
  const R = o.decision_rankings || {}, S = o.decision_scores || {};
  const dec = (R.models || []).map((r) => ({ ...r, n: parseCount(r.requests) })).filter((r) => r.n);
  $("#rank-dec-note").textContent = R.week ? `requests per week on OpenRouter, week of ${R.week}` : "";
  if (!dec.length) { fill($("#rank-dec"), el("p", { class: "muted" }, "Ranking not loaded yet. Press Update now.")); return; }
  const ours = (r) => S[r.model] ? `our test: ${S[r.model].correct}/${S[r.model].decisions} right, ${S[r.model].confident_mistakes ?? "?"} confident mistakes` : "not in our test yet";
  hbars($("#rank-dec"), dec.map((r) => ({
    label: r.name, value: r.n, valueText: r.requests, mark: r.model === "typesafe/jev-1.14",
    badge: r.model === "typesafe/jev-1.14" ? "Our hub" : null, badgeCls: "best",
    tip: [el("strong", {}, r.name), el("div", {}, `${r.requests} requests this week · ${r.change === "new" ? "new on the list" : r.change + " vs last week"}`),
      el("div", { class: "muted" }, ours(r))],
    sub: ours(r) })), () => { location.hash = "#jev"; });
  rankTable($("#rank-dec-table"), ["Model", "Requests / week", "Change", "Our test"],
    dec.map((r) => [r.name, r.requests, r.change || "—", S[r.model] ? `${S[r.model].correct}/${S[r.model].decisions}` : "—"]));
}

function drawSpend(daily) {
  // small tile: one bar per day, hover shows the day
  const box = $("#spend-chart");
  if (!box) return;
  if (!daily.length) { fill(box, el("small", { class: "muted" }, "No usage loaded yet.")); return; }
  const max = Math.max(...daily.map((d) => d.usd)) || 1;
  const tip = el("div", { class: "tip", hidden: true });
  fill(box, daily.map((d, i) => {
    const b = el("i", { style: `--h:${Math.max(3, (100 * d.usd) / max)}%;--i:${i}`, tabindex: "0", "aria-label": `${d.date}: ${money(d.usd, 2)}` });
    const showTip = () => { tip.textContent = `${d.date}: ${money(d.usd, 2)}`; tip.hidden = false; tip.style.left = `${Math.min(b.offsetLeft, box.clientWidth - 130)}px`; };
    b.addEventListener("pointerenter", showTip); b.addEventListener("focus", showTip);
    b.addEventListener("pointerleave", () => { tip.hidden = true; }); b.addEventListener("blur", () => { tip.hidden = true; });
    return b;
  }), tip);
}

function openLane(L) {
  openDrawer(
    el("p", { class: "eyebrow muted" }, "Benchmark job"),
    el("h2", { id: "drawer-title" }, L.label),
    el("p", { class: "lede" }, L.about),
    el("p", { class: "small muted" }, "Examples tested: " + L.examples.join(" · ")),
    el("div", { class: "table-wrap" }, el("table", { class: "table" },
      el("thead", {}, el("tr", {}, el("th", {}, "Model"), el("th", { class: "num" }, "Lowest level score"), el("th", {}, "Result"),
        el("th", { class: "num" }, "Cost"), el("th", { class: "num" }, "Median s"))),
      el("tbody", {}, L.models.map((m) => el("tr", {},
        el("td", {}, el("a", { href: "#models", onclick: (e) => { e.preventDefault(); openModel(m.model); } }, m.model), m.reference ? " (reference)" : "", m.model === L.best ? " ★" : ""),
        el("td", { class: "num" }, m.lowest.toFixed(2)),
        el("td", { class: m.passed ? "pass" : "fail" }, m.passed ? (m.reference ? "Passed (1 run)" : "Passed every run") : `Failed level ${m.failed.join(", ")}`),
        el("td", { class: "num" }, per1k(m.usd_per_task)),
        el("td", { class: "num" }, m.median_s.toFixed(1))))))),
    el("p", { class: "small muted" }, "★ best value: cheapest model that passed every level in every run."));
}

// ---------- models ----------
async function loadModels(m) {
  state.models = m || await api("/api/models");
  renderModels();
  fillSelects();
}
const STATUS = {
  needs: { tag: "Needs a benchmark", cls: "new", about: "The team uses this for real work (50+ requests or $0.05+ in 30 days) but it has no test results yet. Request a benchmark below." },
  tried: { tag: "Tried only", cls: "", about: "Someone tried this a few times (under 50 requests and under $0.05 in 30 days). Not worth benchmarking unless the team starts relying on it." },
  na_decision: { tag: "N/A: decision model", cls: "", about: "Jev answers fixed-choice decisions, not open tasks, so it has its own benchmark on the Decision models tab." },
  na_embedding: { tag: "N/A: embeddings", cls: "", about: "An embedding model turns text into numbers for search. It doesn't write answers, so the task benchmark doesn't apply." },
  na_media: { tag: "N/A: not a text model", cls: "", about: "This model makes images or audio, not text answers, so the text task benchmark doesn't apply." },
  unlisted: { tag: "Not on OpenRouter now", cls: "", about: "OpenRouter's public catalogue no longer lists this model, so it can't be benchmarked there. Its usage is history." },
};
function modelSummary() {
  const used = state.models.filter((m) => m.usage);
  const usd = (xs) => xs.reduce((a, m) => a + (m.usage?.usd || 0), 0);
  const by = (st) => used.filter((m) => m.status === st);
  const tested = by("tested"), total = usd(used);
  const na = used.filter((m) => m.status.startsWith("na_") || m.status === "unlisted");
  return el("p", { class: "small muted", style: "margin:0" },
    `The team used ${used.length} models in 30 days. `, el("strong", {}, `${tested.length} are benchmarked and carry ${total ? Math.round(100 * usd(tested) / total) : 0}% of spend.`),
    ` ${by("needs").length} need a benchmark (${money(usd(by("needs")), 2)}), ${by("tried").length} were only tried (${money(usd(by("tried")), 2)}), and ${na.length} can't be tested this way (Jev, embeddings, audio, or no longer listed).`);
}
function renderModels() {
  const q = state.search.toLowerCase();
  const list = state.models.filter((m) =>
    (state.filter === "all" || (state.filter === "used" && m.usage) || (state.filter === "bench" && m.benchmarked) ||
      (state.filter === "needs" && m.status === "needs") || (state.filter === "tried" && m.status !== "tested" && m.status !== "needs")) &&
    (!q || m.id.toLowerCase().includes(q) || (m.name || "").toLowerCase().includes(q)));
  fill($("#model-summary"), modelSummary());
  $("#models").replaceChildren(...(list.length ? list.map((m) => el("button", { class: "model", type: "button", onclick: () => openModel(m.id) },
    el("span", { class: "id" }, m.id),
    el("span", { class: "sub" }, m.usage ? `${money(m.usage.usd, 2)} · ${int(m.usage.requests)} requests in 30 days` : "Not used by the team in 30 days",
      m.videos?.length ? ` · ▶ ${m.videos.length} video${m.videos.length > 1 ? "s" : ""}` : ""),
    el("span", { class: "tags" },
      m.best_for.map((l) => el("span", { class: "tag best" }, "Best value: " + laneLabel(l))),
      m.reference ? el("span", { class: "tag" }, "Reference") : null,
      m.new ? el("span", { class: "tag new" }, "New this week") : null,
      STATUS[m.status] && m.usage ? el("span", { class: "tag " + STATUS[m.status].cls }, STATUS[m.status].tag) : null,
      m.fails.length ? el("span", { class: "tag bad" }, `Failed ${m.fails.length} job${m.fails.length > 1 ? "s" : ""}`) : null,
      m.feedback.count ? el("span", { class: "tag" }, `Team rating ${m.feedback.avg}/5 (${m.feedback.count})`) : null))) :
    [el("p", { class: "muted" }, "No models match.")]));
}
$("#model-search").addEventListener("input", (e) => { state.search = e.target.value; renderModels(); });
$$(".chip").forEach((c) => c.addEventListener("click", () => {
  $$(".chip").forEach((x) => x.classList.toggle("on", x === c));
  state.filter = c.dataset.filter; renderModels();
}));
const LANE_NAMES = { SDR: "AI SDR", SCRAPER: "Scraper", RESEARCH: "Researcher", REASONING: "High reasoning", PARSER: "Efficient parser",
  DECISION: "Decision making", VIDEO: "Video creator (storyboard)", DESIGN: "Designer (images)", OTHER: "Not a tested job", REVIEW: "Needs a person" };
const laneLabel = (k) => (state.overview?.lanes.find((l) => l.lane === k) || {}).label || LANE_NAMES[k] || k;

function ytId(url) {
  const m = /(?:v=|youtu\.be\/)([\w-]{6,})/.exec(url || "");
  return m ? m[1] : null;
}

// "Why it's good and what for", written only from our own data: benchmark, usage, price.
function whyBlock(m) {
  const pts = [];
  const used = state.models.filter((x) => x.usage).sort((a, b) => b.usage.usd - a.usage.usd);
  const rank = used.findIndex((x) => x.id === m.id) + 1;
  if (m.best_for.length) pts.push(el("li", {}, el("strong", {}, "Best value for "), m.best_for.map(laneLabel).join(", "),
    ": the cheapest model that passed every level of those tests in all 3 runs."));
  const other = m.passes.filter((l) => !m.best_for.includes(l));
  if (other.length) pts.push(el("li", {}, el("strong", {}, "Also reliable for "), other.map(laneLabel).join(", "), ", though a cheaper model passed too."));
  if (m.fails.length) pts.push(el("li", { class: "fail" }, el("strong", {}, "Avoid for "), m.fails.map((f) => laneLabel(f.lane)).join(", "), ": it failed at least one level."));
  if (m.decision) pts.push(el("li", {}, el("strong", {}, "Decision test: "),
    `${m.decision.correct}/${m.decision.decisions} fixed-choice decisions right, ${m.decision.confident_mistakes ?? "?"} confident mistakes. Use it for bounded choices (pick one option, yes/no), not for writing.`));
  if (!m.benchmarked && !m.decision) pts.push(el("li", {}, (STATUS[m.status] || STATUS.needs).about));
  if (m.in_per_m != null) pts.push(el("li", {}, el("strong", {}, "Price: "), `$${m.in_per_m} in / $${m.out_per_m} out per 1M tokens`,
    m.context ? `, reads up to ${int(m.context)} tokens at once` : "", m.input?.length ? ` (${m.input.join(", ")})` : "", "."));
  if (m.usage) pts.push(el("li", {}, el("strong", {}, "Team use: "), `${money(m.usage.usd, 2)} in 30 days${rank ? `, #${rank} by spend` : ""}, ${int(m.usage.requests)} requests` +
    (m.usage.keys.length ? `, through ${m.usage.keys.length} key${m.usage.keys.length > 1 ? "s" : ""}.` : ".")));
  return el("div", { class: "card why" }, el("h3", {}, "Why it's good, and what for"),
    el("p", { class: "small muted", style: "margin:0" }, "From our own benchmark and usage, not from marketing."),
    el("ul", { class: "bullets" }, pts));
}
// A short animated explainer that plays like a video, built only from our own data.
function explainer(m) {
  const lanes = (state.overview?.lanes || []).map((l) => l.lane);
  const opus = state.models.find((x) => x.id === "anthropic/claude-opus-5.5");
  const used = state.models.filter((x) => x.usage).sort((a, b) => b.usage.usd - a.usage.usd);
  const rank = used.findIndex((x) => x.id === m.id) + 1;
  const name = (m.name || m.id).split(": ").pop();
  const blurb = (m.description || "").split(/(?<=\.)\s/)[0].replace(/\.\.\.$/, "…");
  const laneState = (l) => m.best_for.includes(l) ? ["best", "★", "Best value"] : m.passes.includes(l) ? ["pass", "✓", "Passed"]
    : m.fails.some((f) => f.lane === l) ? ["fail", "✗", "Failed"] : ["none", "–", "Not tested"];
  const scenes = [];
  scenes.push(el("div", { class: "xs xs-title" },
    el("span", { class: "xs-eyebrow" }, `${m.provider} · in 30 seconds`), el("h4", {}, name),
    blurb ? el("p", {}, blurb) : null,
    el("div", { class: "xs-chips" }, (m.input || []).map((t) => el("span", {}, t)), m.context ? el("span", {}, `${int(m.context)} token memory`) : null)));
  if (m.benchmarked && lanes.length) scenes.push(el("div", { class: "xs" },
    el("span", { class: "xs-eyebrow" }, "What it's good for · our benchmark"),
    el("div", { class: "xs-grid" }, lanes.map((l, i) => { const [c, ic, t] = laneState(l);
      return el("div", { class: "xs-lane " + c, style: `--i:${i}` }, el("b", {}, ic), el("span", {}, laneLabel(l)), el("small", {}, t)); }))));
  else if (m.decision) scenes.push(el("div", { class: "xs" },
    el("span", { class: "xs-eyebrow" }, "What it's good for · our decision test"),
    el("div", { class: "xs-big" }, `${m.decision.correct}/${m.decision.decisions}`),
    el("p", {}, `fixed-choice decisions right, ${m.decision.confident_mistakes ?? "?"} confident mistakes. Use it to pick one option, not to write text.`)));
  else scenes.push(el("div", { class: "xs" },
    el("span", { class: "xs-eyebrow" }, "What it's good for"),
    el("p", { class: "xs-lead" }, (STATUS[m.status] || STATUS.needs).about)));
  if (m.out_per_m != null && opus && opus.id !== m.id) {
    const ratio = opus.out_per_m / (m.out_per_m || 1e-9), max = Math.max(opus.out_per_m, m.out_per_m);
    scenes.push(el("div", { class: "xs" },
      el("span", { class: "xs-eyebrow" }, "Price per 1M output tokens"),
      el("div", { class: "xs-bars" },
        el("div", {}, el("span", {}, name), el("i", { style: `--w:${Math.max(2, 100 * m.out_per_m / max)}%` }), el("b", {}, `$${m.out_per_m}`)),
        el("div", { class: "ref" }, el("span", {}, "Claude Opus 5.5"), el("i", { style: `--w:${100 * opus.out_per_m / max}%` }), el("b", {}, `$${opus.out_per_m}`))),
      el("p", { class: "xs-lead" }, ratio >= 1.2 ? `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}× cheaper than our reference model` : ratio <= 0.83 ? `${(1 / ratio).toFixed(1)}× pricier than our reference model` : "About the same price as our reference model")));
  }
  scenes.push(el("div", { class: "xs" },
    el("span", { class: "xs-eyebrow" }, "At Champions Group"),
    m.usage ? el("div", { class: "xs-stats" },
      el("div", {}, el("b", {}, money(m.usage.usd, 2)), el("span", {}, "spend, 30 days")),
      el("div", {}, el("b", {}, int(m.usage.requests)), el("span", {}, "requests")),
      el("div", {}, el("b", {}, rank ? `#${rank}` : "—"), el("span", {}, "by team spend")))
      : el("p", { class: "xs-lead" }, "The team doesn't use it yet."),
    el("p", { class: "xs-verdict" }, m.best_for.length ? `Use it for ${m.best_for.map(laneLabel).join(", ")}.`
      : m.passes.length ? `Reliable for ${m.passes.length} of ${lanes.length} jobs, but a cheaper model passed too.`
      : m.benchmarked ? "Didn't pass any job in every run: use another model." : "No test result yet: benchmark before relying on it.")));
  // player: scenes, progress, controls
  const DUR = 4500; let i = 0, playing = !calm, timer = null;
  const stage = el("div", { class: "xs-stage" }, scenes);
  const bar = el("i");
  const dots = scenes.map((_, k) => el("button", { type: "button", class: "xs-dot", "aria-label": `Scene ${k + 1}`, onclick: () => { go(k); } }));
  const pp = el("button", { type: "button", class: "xs-pp", "aria-label": "Play or pause" });
  const go = (k) => { i = (k + scenes.length) % scenes.length;
    scenes.forEach((s, j) => s.classList.toggle("on", j === i)); dots.forEach((d, j) => d.classList.toggle("on", j === i));
    bar.style.animation = "none"; void bar.offsetWidth; bar.style.animation = playing ? `xs-progress ${DUR}ms linear forwards` : "none";
    clearTimeout(timer); if (playing) timer = setTimeout(() => go(i + 1), DUR); };
  const setPlay = (p) => { playing = p; pp.textContent = p ? "⏸\uFE0E" : "▶\uFE0E"; go(i); };
  pp.onclick = () => setPlay(!playing);
  const box = el("div", { class: "video explainer", role: "region", "aria-label": `Animated explainer for ${name}` },
    stage, el("div", { class: "xs-ctrl" }, pp, el("div", { class: "xs-dots" }, dots), el("div", { class: "xs-prog" }, bar)));
  new MutationObserver((_, o) => { if (!document.body.contains(box)) { clearTimeout(timer); o.disconnect(); } }).observe(document.body, { childList: true, subtree: true });
  setPlay(playing);
  return box;
}

function videosBlock(m) {
  const vids = (m.videos || []).filter((v) => ytId(v.url));
  const box = el("div", { class: "stack-sm" });
  const player = el("div", { class: "video" });
  const play = (v) => fill(player, el("iframe", { src: `https://www.youtube-nocookie.com/embed/${ytId(v.url)}`, title: v.title || `Video about ${m.id}`,
    allow: "accelerometer; encrypted-media; picture-in-picture", allowfullscreen: true, loading: "lazy" }));
  const act = async (v, action) => { const r = await api("/api/video", { model: m.id, url: v.url, action, by: $("#n-by").value }); if (!r.error) { await loadModels(); openModel(m.id); } };
  const showExplainer = () => fill(player, explainer(m));
  if (!vids.length) return fill(box, explainer(m));
  play(vids.find((v) => v.status === "checked") || vids[0]);
  return fill(box, player,
    el("div", { class: "vlist" }, el("div", { class: "vcard" },
      el("button", { type: "button", class: "vthumb vthumb-x", onclick: showExplainer, "aria-label": "Play the quick explainer" }, el("span", {}, "▶ 30s")),
      el("div", { class: "vmeta" }, el("strong", {}, "Quick explainer"), el("span", { class: "small muted" }, "Made from our own benchmark and usage"))),
      vids.map((v) => el("div", { class: "vcard" },
      el("button", { type: "button", class: "vthumb", onclick: () => play(v), "aria-label": `Play: ${v.title}` },
        el("img", { src: `https://i.ytimg.com/vi/${ytId(v.url)}/mqdefault.jpg`, alt: "", loading: "lazy" })),
      el("div", { class: "vmeta" },
        el("a", { href: v.url, target: "_blank", rel: "noopener" }, v.title || v.url),
        el("span", { class: "small muted" }, v.channel || ""),
        el("span", { class: "tag " + (v.status === "checked" ? "ok" : "") }, v.status === "checked" ? "Checked by the team" : "Suggested: not watched yet"),
        el("div", { class: "links" },
          v.status !== "checked" ? el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: () => act(v, "check") }, "I watched it: it's good") : null,
          delBtn(() => act(v, "remove"))))))),
    el("p", { class: "small muted", style: "margin:0" }, "Suggested videos were found by web search and the links were checked with YouTube, but nobody has watched them yet. Creators' benchmark claims are their own, not ours."));
}

function openModel(id) {
  const m = state.models.find((x) => x.id === id);
  if (!m) return;
  const u = m.usage;
  const videoForm = el("form", { class: "row", onsubmit: async (e) => {
    e.preventDefault();
    const r = await api("/api/video", { model: m.id, url: e.target.elements.url.value, action: "add", by: $("#n-by").value });
    if (r.error) { e.target.querySelector(".msg").textContent = r.error; return; }
    await loadModels(); openModel(m.id);
  } },
    el("div", { class: "field grow" }, el("label", { for: "vid-url" }, "YouTube link"),
      el("input", { id: "vid-url", name: "url", class: "input", placeholder: "https://www.youtube.com/watch?v=…" })),
    el("button", { class: "btn btn-ghost", type: "submit" }, "Save video"),
    el("span", { class: "msg small fail" }));
  openDrawer(
    el("p", { class: "eyebrow muted" }, m.provider),
    el("h2", { id: "drawer-title" }, m.id),
    el("div", { class: "tags" },
      m.best_for.map((l) => el("span", { class: "tag best" }, "Best value: " + laneLabel(l))),
      m.reference ? el("span", { class: "tag" }, "Reference model") : null,
      m.new ? el("span", { class: "tag new" }, "New this week") : null,
      STATUS[m.status] ? el("span", { class: "tag " + STATUS[m.status].cls }, STATUS[m.status].tag) : null),
    m.description ? el("p", { class: "small muted" }, m.description) : null,
    el("div", { class: "kv" },
      el("div", {}, el("b", {}, m.in_per_m == null ? "—" : `$${m.in_per_m}`), el("span", {}, "per 1M input tokens")),
      el("div", {}, el("b", {}, m.out_per_m == null ? "—" : `$${m.out_per_m}`), el("span", {}, "per 1M output tokens")),
      el("div", {}, el("b", {}, m.context ? int(m.context) : "—"), el("span", {}, "context tokens")),
      el("div", {}, el("b", {}, (m.input || []).join(", ") || "—"), el("span", {}, "reads"))),
    whyBlock(m),
    el("h3", {}, "Benchmark detail"),
    m.benchmarked ? el("ul", { class: "bullets" },
      m.passes.length ? el("li", {}, "Passed every run: " + m.passes.map(laneLabel).join(", ")) : el("li", {}, "Passed no job in every run."),
      m.best_for.length ? el("li", {}, "Cheapest passing model for: " + m.best_for.map(laneLabel).join(", ")) : null,
      ...m.fails.map((f) => el("li", { class: "fail" }, `Watch out: failed ${laneLabel(f.lane)} (level ${f.tiers.join(", ")})`)))
      : el("p", { class: "muted" }, (STATUS[m.status] || STATUS.needs).about),
    el("h3", {}, "How the team uses it"),
    u ? el("div", { class: "kv" },
      el("div", {}, el("b", {}, money(u.usd, 2)), el("span", {}, "spend, 30 days")),
      el("div", {}, el("b", {}, int(u.requests)), el("span", {}, "requests")),
      el("div", {}, el("b", {}, int(u.avg_in_tokens)), el("span", {}, "avg input tokens")),
      el("div", {}, el("b", {}, u.last_seen), el("span", {}, "last used"))) : el("p", { class: "muted" }, "Not used by the team in the last 30 days."),
    u && u.keys.length ? el("p", { class: "small muted" }, "Used through: " + u.keys.join(", ")) : null,
    m.feedback.count ? el("p", {}, `Team rating: ${m.feedback.avg}/5 from ${m.feedback.count} note${m.feedback.count > 1 ? "s" : ""}. `, el("a", { href: "#notes", onclick: closeDrawer }, "Read notes")) : null,
    el("h3", {}, "Learn it: videos"),
    videosBlock(m),
    el("div", { class: "links" },
      el("a", { class: "btn btn-ghost", href: `https://openrouter.ai/${m.id}`, target: "_blank", rel: "noopener" }, "Model page on OpenRouter"),
      el("a", { class: "btn btn-ghost", href: `https://www.youtube.com/results?search_query=${encodeURIComponent(m.name + " tutorial")}`, target: "_blank", rel: "noopener" }, "Find tutorials on YouTube")),
    el("details", { class: "small vsuggest" }, el("summary", {}, "Watched a good video? Suggest it"), videoForm),
    el("h3", {}, "Do something with it"),
    el("div", { class: "links" },
      m.benchmarked || m.status === "na_media" ? null : benchControl(m.id, "Requested from the model page"),
      el("button", { class: "btn btn-ghost", type: "button", onclick: () => { closeDrawer(); location.hash = "#notes"; $("#n-model").value = m.id; } }, "Add a team note"),
      el("button", { class: "btn btn-ghost", type: "button", onclick: () => { closeDrawer(); location.hash = "#cost"; costFor(m); } }, "Estimate cost")));
}

// ---------- advisor ----------
// Help me choose: example chips fill the box; "How often?" buttons set the monthly volume
$$("#tab-choose .hc-ex [data-ex]").forEach((b) => b.addEventListener("click", () => { const t = $("#task"); t.value = b.dataset.ex; t.focus(); t.setSelectionRange(t.value.length, t.value.length); }));
$$("#tab-choose [name=hc-vol]").forEach((r) => r.addEventListener("change", () => { $("#volume").value = r.value; }));
$$("#tab-choose [name=hc-jev]").forEach((r) => r.addEventListener("change", () => { $("#use-jev").checked = r.value === "1"; }));
async function runAdvisor(decider = null) {
  const btn = $("#advise-btn"); btn.disabled = true; btn.textContent = decider ? "Asking the free model…" : "Thinking…";
  $("#advice").replaceChildren();
  try {
    const r = await api("/api/advise", { task: $("#task").value, volume: Number($("#volume").value || 0), jev: $("#use-jev").checked, decider });
    renderAdvice(r, r.history_id);
    loadHistory();
    if (r.jev_failed) jevFailPopup(r);
  } finally { btn.disabled = false; btn.textContent = "Find my model →"; }
}
$("#advise-form").addEventListener("submit", (e) => { e.preventDefault(); runAdvisor(); });

/* When Jev (or the free stand-in) couldn't decide: say why in one line, and offer the three real ways forward. */
function jevFailPopup(r) {
  if (sessionStorage.getItem("hub.jevPopupOff") === "1") return;
  $("#jev-fail")?.remove();
  const f = r.jev_failed, admin = (typeof AUTH !== "undefined" ? AUTH : null)?.state?.user?.role === "admin";
  const triedFree = !!r.decider_used, freeId = Object.keys(r.free_deciders || {})[0], freeName = (r.free_deciders || {})[freeId] || "a free decision model";
  const why = f.reason === "no_credit" ? (triedFree ? "The free model was refused too: the OpenRouter account has no credit left, even for free models." : "The OpenRouter account Jev runs on has no credit left.")
    : f.reason === "bad_key" ? "The key Jev uses was refused." : "Jev didn't answer just now.";
  const close = () => dlg.close();
  const opt = (icon, title, text, btn, primary) => el("div", { class: "jf-opt" + (primary ? " primary" : "") },
    el("span", { class: "jf-ic", "aria-hidden": "true" }, icon), el("div", {}, el("b", {}, title), el("p", {}, text)), btn);
  const off = el("label", { class: "jf-off" }, el("input", { type: "checkbox", onchange: (e) => sessionStorage.setItem("hub.jevPopupOff", e.target.checked ? "1" : "0") }), " Don't show this again in this visit");
  const dlg = el("dialog", { id: "jev-fail", class: "jf", "aria-labelledby": "jf-t" },
    el("button", { type: "button", class: "jf-x", "aria-label": "Close", onclick: close }, "✕"),
    el("p", { class: "jf-k" }, triedFree ? "Free decision model unavailable" : "Jev couldn't decide this one"),
    el("h3", { id: "jf-t" }, "Your answer below is marked “check”"),
    el("p", { class: "jf-why" }, why, " ", r.router === "keywords" ? "So the job was matched by keywords instead." : "So an ordinary model picked the job instead, with no confidence score."),
    el("div", { class: "jf-opts" },
      !triedFree && freeId ? opt("🆓", `Use ${freeName}`, "A free decision model that passed every tier of our decision test. It also says how sure it is.",
        el("button", { type: "button", class: "btn btn-primary", onclick: () => { close(); runAdvisor(freeId); } }, "Try it"), true) : null,
      admin ? opt("🔑", "Add a Jev key", "Paste a Typesafe key and Jev runs on its own billing, not the OpenRouter credit.",
          el("button", { type: "button", class: "btn btn-ghost", onclick: () => { close(); if (window.connectProvider) window.connectProvider("typesafe", () => runAdvisor()); else location.hash = "#admin/openrouter"; } }, "Add key"))
        : opt("🔑", "Ask an admin for a Jev key", "An admin adds it once in Admin console → Model keys. Then Jev works for everyone.", null),
      opt("✓", "Continue without Jev", "Keep the answer below. It's still the cheapest model that passed the job in our tests; just check the job is right.",
        el("button", { type: "button", class: "btn btn-ghost", onclick: close }, "Keep this answer"))),
    el("p", { class: "jf-foot" }, f.reason === "no_credit" ? "Adding credit at openrouter.ai → Settings → Credits also fixes it." : "", off));
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}
const TIERS = {
  confident: { head: "Use this model", cls: "ok", badge: "Jev is sure" },
  check: { head: "Probably this model: check the job matches", cls: "check", badge: "Check this" },
  split: { head: "Two jobs here: one model for each step", cls: "ok", badge: "Two jobs" },
  untested: { head: "Not one of our tested jobs: start with this model", cls: "check", badge: "Not tested" },
  review: { head: "Not sure which job this is", cls: "review", badge: "A person decides" },
};
// Best model for a job, from the benchmark already on the page (used when a person corrects the job).
function laneRecLocal(id, vol) {
  const L = (state.overview?.lanes || []).find((l) => l.lane === id);
  if (!L || !L.best) return null;
  return { job: id, job_label: L.label, model: L.best, basis: "tested", runner_up: L.runner_up, volume: vol,
    why: `Cheapest model that passed every level of our ${L.label} test in all 3 runs.`,
    monthly_usd: L.best_usd_per_task * vol, opus_monthly_usd: (L.opus_usd_per_task || 0) * vol, watch_outs: [] };
}
function recCard(rec, step) {
  return el("div", { class: "rec" },
    step ? el("p", { class: "eyebrow muted" }, step) : null,
    el("div", { class: "big" }, el("a", { href: "#models", onclick: () => setTimeout(() => openModel(rec.model), 50) }, rec.model)),
    el("p", { style: "margin:0" }, rec.why),
    el("div", { class: "kv" },
      el("div", {}, el("b", {}, money(rec.monthly_usd, 2)), el("span", {}, `a month at ${int(rec.volume)} tasks`)),
      el("div", {}, el("b", {}, money(rec.opus_monthly_usd, 2)), el("span", {}, "same work on Claude Opus 5.5")),
      el("div", {}, el("b", {}, rec.runner_up ? short(rec.runner_up) : "—"), el("span", {}, "backup option"))),
    rec.watch_outs && rec.watch_outs.length ? el("div", { class: "unsure" }, el("strong", {}, "Watch out: "), rec.watch_outs.join(" ")) : null);
}
function labelBox(r, historyId, already) {
  // The correction path: a person says which job was right. This builds Jev's human-labelled routing set.
  if (!historyId) return null;
  const box = el("div", { class: "card labelbox" });
  const ids = Object.keys(r.jobs_all || LANE_NAMES).filter((k) => k !== "OTHER" && k !== "REVIEW").concat(["OTHER"]);
  const picked = new Set(already || []);
  const msg = el("span", { class: "small", role: "status" });
  const save = async (jobs) => {
    const res = await api("/api/history/label", { id: historyId, jobs, by: $("#n-by").value });
    msg.textContent = res.error || "Saved. It now counts in Jev's routing scorecard (Jev decisions tab).";
    msg.className = "small " + (res.error ? "fail" : "pass");
    if (!res.error) { loadHistory(); if (r.tier === "review" || r.tier === "untested" || !sameJobs(jobs, r.jobs)) showCorrected(jobs); }
  };
  const sameJobs = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...(b || [])].sort());
  const showCorrected = (jobs) => {
    const vol = Number($("#volume").value || 0);
    const recs = jobs.filter((j) => j !== "OTHER").map((j) => laneRecLocal(j, vol)).filter(Boolean);
    const out = $("#corrected"); if (!out) return;
    fill(out, recs.length ? [el("h3", {}, "For the job you picked"), ...recs.map((x) => recCard(x, jobs.length > 1 ? "Step: " + x.job_label : null))] : null);
  };
  const guessed = r.tier === "untested" ? ["OTHER"] : (r.jobs || []);
  return fill(box,
    el("h3", {}, already ? "Right job (saved)" : "Was this the right job?"),
    el("p", { class: "small muted", style: "margin:0" }, "Your answer is the human label Jev is scored against. It never changes what Jev said, so the record stays honest."),
    guessed.length && !already ? el("div", { class: "links" },
      el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: () => save(guessed) }, `Yes: ${guessed.map(laneLabel).join(" + ")}`)) : null,
    el("p", { class: "small", style: "margin:4px 0 0" }, guessed.length && !already ? "No, the right job is (pick one, or two for a two-step task):" : "Pick the right job (one, or two for a two-step task):"),
    el("div", { class: "chips" }, ids.map((k) => {
      const c = el("button", { type: "button", class: "chip" + (picked.has(k) ? " on" : ""), "aria-pressed": String(picked.has(k)) }, laneLabel(k));
      c.addEventListener("click", () => { picked.has(k) ? picked.delete(k) : picked.add(k); c.classList.toggle("on"); c.setAttribute("aria-pressed", String(picked.has(k))); });
      return c;
    })),
    el("div", { class: "links" }, el("button", { class: "btn btn-primary btn-small", type: "button", onclick: () => {
      if (!picked.size) { msg.textContent = "Pick at least one job."; msg.className = "small fail"; return; }
      if (picked.size > 2) { msg.textContent = "Pick at most two jobs."; msg.className = "small fail"; return; }
      save([...picked]);
    } }, "Save the right job"), msg));
}
const writer = (r) => { const m = /\+ (\S+) \(prompt\)/.exec(r.advisor_model || ""); return m ? short(m[1]) : short(r.advisor_model || "the second model"); };


const writerId = (r) => (r.advisor_model || "").split("+").pop().replace(/\(.*?\)/g, "").trim();
// friendly model names: "typesafe/jev-1.14-20261014" -> "Jev 1.14 (typesafe)"
function MODEL_NAME(id) {
  if (!id) return "";
  const base = id.replace(/-\d{8}$/, "");
  const known = { "typesafe/jev-1.14": "Jev 1.14", "typesafe/jev-1.13": "Jev 1.13", "google/gemini-decision-1": "Gemini Decision 1",
    "anthropic/claude-haiku-5.5": "Claude Haiku 5.5", "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5", "anthropic/claude-opus-5.5": "Claude Opus 5.5" };
  return known[base] ? `${known[base]} (${base.split("/")[0]})` : base;
}
// Jev's answer, made readable: what it picked, how sure, the runner-ups, the two-jobs check, agreement, raw answer
function jevCard(j, r) {
  const pct = (v) => Math.round(100 * (v || 0));
  const c = pct(j.confidence);
  const zone = r.tier === "split" ? ["check", "Split across two jobs → the hub recommends one model for each step"]
    : r.tier === "untested" ? ["check", "Not one of our tested jobs → the best all-round model is suggested"]
    : c >= 90 && r.tier !== "check" ? ["sure", "Very sure → recommended straight away"]
    : c >= 60 ? ["check", r.tier === "check" && c >= 90 ? "Sure, but the second model disagreed → check the job" : "Fairly sure → recommended, but check the job"]
    : ["person", "Not sure → a person decides, no guess"];
  const pick = j.choice === "REVIEW" ? "Needs a person" : j.choice === "OTHER" ? "Not one of our tested jobs" : laneLabel(j.choice);
  const ranked = Object.entries(j.probabilities || {}).sort((x, y) => y[1] - x[1]);
  const top = ranked.filter(([, v]) => v >= 0.01).slice(0, 4);
  const rest = ranked.length - top.length;
  const multi = j.multi != null ? pct(j.multi) : null;
  const agree = r.chat_choice ? r.chat_choice === j.choice : null;
  return el("div", { class: "jv" },
    el("div", { class: "jv-who" },
      el("span", {}, "🧭 Job decided by ", el("b", {}, MODEL_NAME(j.model || "typesafe/jev-1.14")), " (decision model)"),
      el("span", {}, "✍ Second opinion, prompt and tip by ", el("b", {}, r.offline || !writerId(r) || /^none/i.test(String(writerId(r))) ? "unavailable (the AI is off)" : (MODEL_NAME(writerId(r)) || "the chat model"))),
      el("span", {}, "📊 Recommended model picked from ", el("b", {}, "our benchmark"))),
    el("div", { class: "jv-head" },
      el("span", { class: "jv-icon", "aria-hidden": "true" }, "🧭"),
      el("div", {}, el("div", { class: "small muted" }, "Jev's decision"),
        el("strong", { class: "jv-pick" }, pick), el("span", { class: "jv-conf " + zone[0] }, `${c}% sure`))),
    // confidence gauge with the two policy lines
    el("div", { class: "jv-gauge", role: "img", "aria-label": `Confidence ${c}%. Below 60% a person decides; 60 to 90% check; 90% and above recommended.` },
      el("div", { class: "jv-zones" }, el("span", { class: "z person" }, "person decides"), el("span", { class: "z check" }, "check"), el("span", { class: "z sure" }, "sure")),
      el("i", { class: "jv-mark", style: `left:${Math.min(99, Math.max(1, c))}%` }),
      el("div", { class: "jv-ticks small muted" }, el("span", { style: "left:60%" }, "60%"), el("span", { style: "left:90%" }, "90%"))),
    el("div", { class: "small jv-what " + zone[0] }, zone[1]),
    // where its belief went
    el("div", { class: "jv-sec small muted" }, "How Jev split its answer across our jobs"),
    top.map(([k, v]) => el("div", { class: "jv-bar" + (k === j.choice ? " on" : "") },
      el("span", {}, k === "REVIEW" ? "Needs a person" : k === "OTHER" ? "Not a tested job" : laneLabel(k)),
      el("div", { class: "meter" }, el("i", { style: `width:${Math.max(1, pct(v))}%` })), el("b", {}, `${pct(v)}%`))),
    rest > 0 ? el("div", { class: "small muted" }, `${rest} other option${rest > 1 ? "s" : ""} at 0%`) : null,
    // checks in plain words
    el("div", { class: "jv-checks" },
      multi != null ? el("span", { class: "jv-chip " + (multi >= 50 ? "warn" : "ok") }, multi >= 50 ? `⚠ Might need two jobs (${multi}%)` : `✓ One job is enough (${multi}% chance of two)`) : null,
      agree != null ? el("span", { class: "jv-chip " + (agree ? "ok" : "warn") }, agree ? `✓ Second model agrees: ${laneLabel(r.chat_choice)}` : `⚠ Second model read it as ${laneLabel(r.chat_choice)}`) : null,
      j.seconds ? el("span", { class: "jv-chip" }, `⏱ ${j.seconds}s`) : null),
    el("details", { class: "small jv-raw" }, el("summary", {}, "What Jev actually sent back"),
      el("pre", {}, JSON.stringify({ choice: j.choice, confidence: j.confidence, probabilities: j.probabilities, needs_two_jobs: j.multi, model: j.model }, null, 1)),
      el("div", { class: "muted" }, "That's all Jev returns: a choice and numbers, never sentences. Every sentence on this page is from our rules or from " + writer(r) + ".")));
}
function renderAdvice(r, historyId, humanJobs) {
  const box = $("#advice");
  if (r.error) { fill(box, el("p", { class: "fail" }, r.error)); return; }
  if (r.blocked) {
    fill(box, el("div", { class: "card advice" },
      el("div", { class: "big" }, "Not sent: remove the sensitive part"),
      ...r.warnings.map((w) => el("div", { class: "warn" }, w)),
      el("p", { class: "muted small" }, "Nothing left your computer. Describe the job in general words (for example \"extract emails from signatures\") and try again.")));
    return;
  }
  // answers saved before the Jev decision policy existed
  const tier = r.tier || (r.recommendation ? (r.recommendation.basis === "tested" ? "check" : "untested") : "review");
  const T = TIERS[tier];
  const recs = r.recommendations || (r.recommendation ? [r.recommendation] : []);
  const copyBtn = (text) => el("button", { class: "btn btn-ghost", type: "button", onclick: async (e) => {
    try { await navigator.clipboard.writeText(text); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy the text"; }
  } }, "Copy prompt");
  const j = r.jev && r.jev.probabilities ? r.jev : null;
  fill(box, el("div", { class: "card advice tier-" + T.cls },
    el("div", { class: "advice-head" }, el("span", { class: "tag tier " + T.cls }, T.badge), el("strong", {}, T.head)),
    r.decision_why ? el("p", { style: "margin:0" }, r.decision_why) : null,
    j ? jevCard(j, r) : null,
    tier === "review" ? el("p", { class: "small muted", style: "margin:0" }, "Pick the job below and the hub shows the tested model for it straight away.") : null,
    recs.map((rec) => recCard(rec, tier === "split" ? "Step: " + rec.job_label : tier === "review" ? "If you must start now" : null)),
    tier === "split" && r.monthly_total_usd != null ? el("p", { class: "small" }, el("strong", {}, `Both steps: ${money(r.monthly_total_usd, 2)} a month`), " at this volume.") : null,
    recs.length ? el("p", { class: "small muted", style: "margin:0" }, "Cost uses the benchmark's measured cost per task (short tasks). Long documents cost more; check in the Cost calculator.") : null,
    el("div", { id: "corrected", class: "stack-sm" }),
    ...(r.cautions || []).map((c) => el("div", { class: "warn" }, el("strong", {}, "Careful: "), c)),
    r.starter_prompt ? [el("h3", {}, "Starter prompt ", el("span", { class: "small muted", style: "font-weight:400" }, `written by ${writer(r)}, not Jev`)),
      el("pre", { class: "prompt" }, r.starter_prompt),
      el("div", { class: "links" }, copyBtn(r.starter_prompt),
        recs[0] ? el("button", { class: "btn btn-ghost", type: "button", onclick: () => { location.hash = "#cost"; const m = state.models.find((x) => x.id === recs[0].model); if (m) costFor(m); } }, "Estimate cost") : null,
        recs[0] ? el("button", { class: "btn btn-ghost", type: "button", onclick: () => openModel(recs[0].model) }, "Open model details") : null)] : null,
    r.tips ? el("p", {}, el("strong", {}, "Tip: "), r.tips) : null,
    r.jev && r.jev.error ? el("div", { class: "unsure" }, `Jev couldn't answer (${r.jev.error}), so an ordinary model routed this and the answer is marked "check".`) : null,
    r.reason ? el("p", { class: "small muted", style: "margin:0" }, `${writer(r)}'s reading (text, not Jev): ${r.reason}`) : null,
    j ? el("div", { class: "unsure small" }, el("strong", {}, "Who did what: "),
      `Jev (${j.model || "typesafe/jev-1.14"}) chose the job and gave the percentages; it only returns a choice and probabilities, never sentences. `,
      `The job's model and cost come from our benchmark table. The starter prompt, tip and reading were written by ${writer(r)}.`) : null,
    labelBox(r, historyId, humanJobs),
    tier === "untested" || tier === "review" ? el("div", { class: "links" },
      el("button", { class: "btn btn-ghost", type: "button", onclick: async (e) => {
        await api("/api/queue", { kind: "job", model: recs[0]?.model || "to be chosen", by: $("#n-by").value, why: "Requested from advisor: " + $("#task").value.slice(0, 200) });
        e.target.textContent = "Requested: the AI team will add test tasks"; e.target.disabled = true; loadNotes(); } }, "Ask for this kind of job to be tested")) : null,
    el("p", { class: "small muted", style: "margin:0" }, `Advice by ${r.advisor_model} in ${r.seconds}s${r.advisor_cost_usd != null ? `, cost ${money(r.advisor_cost_usd, 5)}` : ""}.`)));
}

// ---------- cost (the calculator itself lives in costcalc.js) ----------
function fillSelects() {
  const all = state.models.map((m) => m.id).sort();
  const cur = $("#n-model").value;
  $("#n-model").replaceChildren(...all.map((id) => el("option", { value: id }, id)));
  if (cur) $("#n-model").value = cur;
  const lanes = (state.overview?.lanes || []).map((l) => l.label);
  $("#n-lane").replaceChildren(...[...lanes, "Other real work"].map((l) => el("option", { value: l }, l)));
  window.drawCost?.();
}
function costFor(m) { window.costPreset?.(m); }

// ---------- notes ----------
let stars = 0;
$("#n-stars").replaceChildren(...[1, 2, 3, 4, 5].map((v) => el("button", { type: "button", role: "radio", "aria-label": `${v} out of 5`,
  onclick: () => { stars = v; $$("#n-stars button").forEach((b, i) => { b.classList.toggle("on", i < v); b.setAttribute("aria-checked", String(i + 1 === v)); }); } }, "★")));
$("#note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await api("/api/feedback", { model: $("#n-model").value, lane: $("#n-lane").value, rating: stars, note: $("#n-note").value, by: $("#n-by").value });
  $("#note-msg").textContent = r.error || "Saved. Thanks, this helps the next person.";
  $("#note-msg").className = "small " + (r.error ? "fail" : "pass");
  if (!r.error) { $("#n-note").value = ""; await loadNotes(); await loadModels(); }
});
async function loadNotes() {
  const [notes, queue] = await Promise.all([api("/api/feedback"), api("/api/queue")]);
  $("#notes-list").replaceChildren(...(notes.length ? [...notes].reverse().slice(0, 30).map((n) => el("div", { class: "note" },
    el("div", { class: "h" }, el("span", {}, `${n.model} · ${n.lane}`), el("span", {}, `${"★".repeat(n.rating)} · ${n.by} · ${n.at.slice(0, 10)}`)),
    n.note ? el("p", { style: "margin:6px 0 0" }, n.note) : null,
    delBtn(async () => { await api("/api/feedback/delete", { ids: [n.id] }); await loadNotes(); await loadModels(); }))) :
    [el("p", { class: "muted" }, "No notes yet. Be the first.")]));
  const STATUS = { requested: "Waiting", running: "Running now…", done: "Done", failed: "Failed" };
  $("#queue-list").replaceChildren(...(queue.length ? [...queue].reverse().map((q) => el("div", { class: "note" },
    el("div", { class: "h" }, el("strong", {}, q.kind === "job" ? "New job to test" : `Test model: ${q.model}`),
      el("span", { class: `tag ${q.status === "done" ? "ok" : q.status === "failed" ? "bad" : ""}` },
        q.kind === "job" ? "Needs test tasks" : q.already_tested ? "Already tested" : STATUS[q.status || "requested"])),
    el("p", { style: "margin:6px 0 0" }, el("span", { class: "muted" }, "Why: "), q.why || "No reason given"),
    el("p", { class: "small muted", style: "margin:4px 0 0" }, `Asked by ${q.by} on ${q.at.slice(0, 10)}`),
    q.result ? el("p", { class: "small", style: "margin:4px 0 0" }, q.result) : null,
    q.kind === "job" ? el("p", { class: "small muted", style: "margin:4px 0 0" },
      "What happens next: the AI team writes test tasks for this job with answers checked by a person, then every model is tested on them. Suggested starting model: " + q.model + ".") : null,
    q.already_tested ? el("a", { href: "#models", onclick: () => setTimeout(() => openModel(q.model), 50) }, "This model already has results: see them") : null,
    q.kind !== "job" && !q.already_tested && ((q.status || "requested") === "requested" || q.status === "failed") ? el("button", { class: "btn btn-primary", type: "button", style: "margin-top:8px",
      onclick: async (e) => {
        e.target.disabled = true; e.target.textContent = "Starting…";
        const r = await api("/api/queue/run", { model: q.model });
        if (r.error) { e.target.textContent = r.error; return; }
        pollQueue();
      } }, `Run benchmark now (up to $${1.5.toFixed(2)})`) : null,
    q.status === "done" ? el("a", { href: "#models", onclick: () => setTimeout(() => openModel(q.model), 50) }, "See its results") : null,
    q.status !== "running" ? delBtn(async () => { const r = await api("/api/queue/delete", { model: q.model, at: q.at }); if (!r.error) await loadNotes(); }) : null)) :
    [el("p", { class: "muted" }, "No requests yet. Request one from any model's page or from Help me choose.")]));
  if (queue.some((q) => q.status === "running")) pollQueue();
}
let polling = null;
function pollQueue() {
  if (polling) return;
  polling = setInterval(async () => {
    const q = await api("/api/queue");
    if (!q.some((x) => x.status === "running")) { clearInterval(polling); polling = null; await boot(); return; }
    await loadNotes();
  }, 5000);
}

// ---------- delete + history ----------
function delBtn(onConfirm) {
  // two-step delete: first click asks, second click deletes (no browser pop-ups)
  const b = el("button", { class: "btn btn-ghost btn-small", type: "button" }, "Delete");
  let armed = false, t = null;
  b.addEventListener("click", async () => {
    if (!armed) { armed = true; b.textContent = "Click again to delete"; b.classList.add("danger"); t = setTimeout(() => { armed = false; b.textContent = "Delete"; b.classList.remove("danger"); }, 4000); return; }
    clearTimeout(t); b.disabled = true; b.textContent = "Deleting…"; await onConfirm();
  });
  return b;
}
async function loadHistory() {
  const raw = await api("/api/history");
  // the same question asked again shows once, newest first, with how many times it was asked
  const seen = new Map();
  for (const x of [...raw].reverse()) { const k = (x.task || "").trim().toLowerCase(); if (seen.has(k)) seen.get(k).times++; else seen.set(k, { ...x, times: 1, ids: [] }); seen.get(k).ids.push(x.id); }
  const h = [...seen.values()].reverse();
  $("#history-clear").hidden = !raw.length;
  const hc = $("#hc-hcount"); if (hc) hc.textContent = raw.length ? `(${h.length})` : "";
  $("#history").replaceChildren(...(h.length ? [...h].reverse().map((x) => el("div", { class: "note" },
    el("div", { class: "h" }, el("span", {}, `${x.at.slice(0, 16).replace("T", " ")}${x.times > 1 ? ` · asked ×${x.times}` : ""}${x.jev ? ` · via ${MODEL_NAME(x.result?.jev?.model || "typesafe/jev-1.14").replace(/ \(.*\)$/, "")}` : ""}`),
      el("span", {}, x.blocked ? "Blocked" : `${x.job} · ${x.model ? short(x.model) : "no model"}${x.monthly_usd != null ? " · " + money(x.monthly_usd, 2) + "/month" : ""}`)),
    el("p", { style: "margin:6px 0" }, x.task),
    x.human_jobs ? el("p", { class: "small pass", style: "margin:0 0 6px" }, "Right job (person): " + x.human_jobs.map(laneLabel).join(" + ")) : null,
    el("div", { class: "links" },
      x.result && !x.blocked ? el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: () => {
        $("#task").value = x.task; $("#volume").value = x.volume ?? 1000; $("#use-jev").checked = !!x.jev; renderAdvice(x.result, x.id, x.human_jobs);
        const jr = $(`#tab-choose [name=hc-jev][value="${x.jev ? 1 : 0}"]`); if (jr) jr.checked = true;
        const vr = [...$$("#tab-choose [name=hc-vol]")].sort((a, b) => Math.abs(Math.log10(+a.value) - Math.log10(+$("#volume").value || 1)) - Math.abs(Math.log10(+b.value) - Math.log10(+$("#volume").value || 1)))[0]; if (vr) vr.checked = true;
        $("#advice").scrollIntoView({ behavior: "smooth", block: "start" }); } }, "Show answer again") : null,
      delBtn(async () => { await api("/api/history/delete", { ids: x.ids || [x.id] }); await loadHistory(); })))) :
    [el("p", { class: "muted" }, "No questions yet.")]));
}
$("#history-clear").addEventListener("click", (() => {
  let armed = false, t = null;
  return async (e) => {
    const b = e.currentTarget;
    if (!armed) { armed = true; b.textContent = "Click again to clear everything"; b.classList.add("danger");
      t = setTimeout(() => { armed = false; b.textContent = "Clear all"; b.classList.remove("danger"); }, 4000); return; }
    clearTimeout(t); armed = false; b.textContent = "Clear all"; b.classList.remove("danger");
    await api("/api/history/delete", { all: true }); await loadHistory();
  };
})());

// ---------- Jev ----------
const BUCKET_NAMES = { semantic_model_error: "Model misread it", ambiguous_rubric: "Options overlap", questionable_gold_label: "Answer key looks wrong",
  missing_context: "Not enough information", review: "A person should look" };
const showInput = (st) => st ? Object.entries(st).map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" · ") : "—";
const fmtAns = (v) => v === true ? "yes" : v === false ? "no" : v == null ? "no answer" : String(v);

function jevRules() {
  return el("div", { class: "card" }, el("h3", {}, "How this hub uses Jev"),
    el("div", { class: "split" },
      el("div", {}, el("p", { class: "small muted", style: "margin:0 0 6px" }, "Jev decides"),
        el("ul", { class: "bullets" },
          el("li", {}, el("strong", {}, "Which tested job is this request? "), "Help me choose asks Jev one fixed question: 8 tested jobs, \"not a tested job\" and \"needs a person\", plus a separate yes/no: \"does this need two jobs?\". A two-step task gets one model per step instead of losing the second step."),
          el("li", {}, el("strong", {}, "Which bucket does a benchmark mistake belong in? "), "A suggestion for the person reviewing the mistake below. It never changes an answer key or a score."))),
      el("div", {}, el("p", { class: "small muted", style: "margin:0 0 6px" }, "Code and people decide"),
        el("ul", { class: "bullets" },
          el("li", {}, "Sensitive data is blocked, and human-only cautions (deleting, sending, payments, patient data) are added, before any confidence is looked at."),
          el("li", {}, "90% or more: \"use this\". 60 to 90%: \"check this\". Below 60%, or \"needs a person\": the person picks the job. Workshop tiers, not yet calibrated on our tasks."),
          el("li", {}, "If Jev and the second model disagree, the answer is never shown as sure. If Jev fails, the answer drops to \"check\" or goes to a person; it never passes by default."),
          el("li", {}, "Jev doesn't write prompts (an ordinary model does), make answer keys, pick a vendor from its own confidence, or compute accuracy. Scores here are computed in code.")))));
}

function jevRouting(R) {
  const card = el("div", { class: "card stack-sm" });
  const head = el("div", { class: "section-head" }, el("h3", {}, "Live: Jev's routing, checked by people"),
    el("span", { class: "small muted" }, `${R.asked} question${R.asked === 1 ? "" : "s"} over ${R.days_active} day${R.days_active === 1 ? "" : "s"} (${R.per_day} a day)`));
  if (!R.jev_labelled) return fill(card, head, el("p", { class: "muted", style: "margin:0" },
    "No labelled questions yet. In Help me choose, ask a question and answer \"Was this the right job?\". Aim for 30 labelled questions written before looking at Jev's answer: 20 to tune the wording, 10 kept back for a fair check."));
  const t = R.tiers;
  const cell = (k) => t[k] ? `${t[k].correct}/${t[k].total}` : "0/0";
  return fill(card, head,
    el("div", { class: "stats" },
      el("div", { class: "stat" }, el("b", {}, `${R.auto.correct}/${R.auto.total}`), el("span", {}, "right when Jev said \"use this\"")),
      el("div", { class: "stat" }, el("b", { class: R.high_conf_errors.length ? "fail" : "" }, String(R.high_conf_errors.length)), el("span", {}, "confident mistakes")),
      el("div", { class: "stat" }, el("b", {}, `${R.review}/${R.jev_labelled}`), el("span", {}, "sent to a person")),
      el("div", { class: "stat" }, el("b", {}, R.median_s != null ? `${R.median_s}s` : "—"), el("span", {}, `Jev time, median (p95 ${R.p95_s ?? "—"}s)`))),
    el("p", { class: "small", style: "margin:0" },
      `By tier: use this ${cell("confident")} · check ${cell("check")} · two jobs ${cell("split")} · not tested ${cell("untested")} · sent to a person ${t.review ? t.review.total : 0}. ` +
      `The second model picked the right single job ${R.chat.correct}/${R.chat.total} times and disagreed with Jev ${R.disagreements} times.`),
    R.high_conf_errors.length ? el("ul", { class: "bullets small" }, R.high_conf_errors.map((e) =>
      el("li", { class: "fail" }, `${e.at}: "${e.task}" — Jev said ${e.said.map(laneLabel).join(" + ")} at ${Math.round(e.confidence * 100)}%, person said ${e.person.map(laneLabel).join(" + ")}`))) : null,
    el("p", { class: "small muted", style: "margin:0" }, `${R.jev_labelled} labelled question${R.jev_labelled === 1 ? "" : "s"}, labelled by the people who asked. Fewer than 30 is a smoke test, not a calibration.`));
}

const BUCKET_ICON = { semantic_model_error: "🤖", ambiguous_rubric: "⇆", questionable_gold_label: "✎", missing_context: "?", review: "👤" };
let caseFilter = "all";
function jevCases(s) {
  const cases = s.cases || [];
  if (!cases.length) return null;
  const nm = (m) => m === "jev" ? "Jev 1.14" : m === "rule" ? "Rules" : short(m.replace(/^(llm|dm):/, ""));
  const nMethods = Math.max(...cases.map((c) => c.n_methods || 0), 1);
  const root = el("div", { class: "card stack-sm cases" });
  const head = el("div");
  const list = el("div", { class: "case-list" });

  // input: record pairs as a side-by-side diff, everything else as labelled fields
  const inputView = (inp) => {
    if (inp?.record_a && inp?.record_b) {
      const A = inp.record_a.split(" | "), B = inp.record_b.split(" | ");
      const labels = ["Name", "Company", "Title", "Email", "Phone"];
      return el("div", { class: "pair" }, el("div", { class: "pair-h" }, el("span"), el("b", {}, "Record A"), el("b", {}, "Record B")),
        A.map((v, i) => el("div", { class: "pair-r" + (v !== B[i] ? " diff" : "") }, el("span", { class: "muted" }, labels[i] || ""), el("span", {}, v), el("span", {}, B[i] || "—"))));
    }
    return el("div", { class: "fields" }, Object.entries(inp || {}).map(([k, v]) => el("div", {}, el("span", { class: "muted small" }, k.replace(/_/g, " ")), el("strong", {}, typeof v === "string" ? v : JSON.stringify(v)))));
  };

  // wrong answers grouped by what they said
  const wrongView = (c) => {
    const g = {};
    c.wrong.forEach((w) => { const k = fmtAns(w.pred); (g[k] = g[k] || new Map()); const prev = g[k].get(w.method); g[k].set(w.method, Math.max(prev ?? 0, w.conf ?? 0)); });
    return Object.entries(g).sort((x, y) => y[1].size - x[1].size).map(([ans, ms]) => el("div", { class: "wrong-grp" },
      el("div", { class: "wrong-head" }, el("span", { class: "ans bad" }, ans), el("span", { class: "small muted" }, `${ms.size} model${ms.size > 1 ? "s" : ""} said this`)),
      el("div", { class: "chips" }, [...ms].map(([m, conf]) => el("span", { class: "chip" + (m === "jev" ? " jev" : ""), title: conf ? `${Math.round(conf * 100)}% sure` : "" },
        nm(m), conf ? el("i", { style: `--p:${Math.round(conf * 100)}%` }) : null)))));
  };

  const card = (c, i) => {
    const t = c.triage, missed = new Set(c.wrong.map((w) => w.method)).size;
    const tri = el("div", { class: "bucket-pick" });
    const status = el("span", { class: "case-status" });
    const renderTri = () => {
      const t = c.triage;
      status.className = "case-status " + (t?.human ? "done" : t ? "wait" : "new");
      status.textContent = t?.human ? "✓ Reviewed" : t ? "Waiting for a person" : "Not looked at";
      const probs = t?.probabilities || {};
      fill(tri,
        el("div", { class: "small muted" }, t ? (t.human ? "Why did this go wrong? (click to change)" : "Why did this go wrong? Jev made a guess; click the right one to confirm") : "Why did this go wrong? Pick one, or ask Jev to guess first"),
        el("div", { class: "buckets" }, Object.keys(s.buckets).map((k) => el("button", {
          type: "button", class: "bucket" + (t?.human === k ? " chosen" : "") + (t?.suggestion === k ? " jevpick" : ""), title: s.buckets[k],
          style: probs[k] != null ? `--p:${Math.round(probs[k] * 100)}%` : "",
          onclick: async (e) => {
            let tr = c.triage;
            if (!tr) { e.currentTarget.disabled = true; tr = await api("/api/jev/triage", { record: c.record, question: c.question }); if (tr.error) { toast(tr.error); renderTri(); return; } c.triage = tr; }
            const r = await api("/api/jev/triage/review", { id: tr.id, bucket: k, by: $("#n-by").value });
            if (r.error) return toast(r.error);
            tr.human = k; renderTri(); renderHead(); applyFilter();
          } },
          el("span", { class: "b-ic", "aria-hidden": "true" }, BUCKET_ICON[k] || "•"), el("span", {}, BUCKET_NAMES[k] || k),
          t?.suggestion === k ? el("em", {}, `Jev ${Math.round((t.confidence || 0) * 100)}%`) : null))),
        !t ? el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: async (e) => {
          e.target.disabled = true; e.target.textContent = "Asking Jev…";
          const r = await api("/api/jev/triage", { record: c.record, question: c.question });
          if (r.error) { e.target.textContent = r.error; return; }
          c.triage = r; renderTri(); renderHead(); applyFilter();
        } }, "Ask Jev to guess") : null);
    };
    renderTri();
    const node = el("article", { class: "case", style: `--i:${i}`, "data-q": c.question },
      el("header", { class: "case-top" },
        el("div", {}, el("span", { class: "eyebrow muted" }, c.question.replace(/_/g, " ")), el("h4", {}, c.record)),
        el("div", { class: "miss", title: `${missed} of ${c.n_methods || nMethods} methods got it wrong` },
          el("span", { class: "miss-bar" }, el("i", { style: `--w:${100 * missed / (c.n_methods || nMethods)}%` })),
          el("span", { class: "small" }, el("strong", {}, `${missed}/${c.n_methods || nMethods}`), " models wrong")),
        status),
      el("div", { class: "case-body" },
        el("div", { class: "case-input" }, el("span", { class: "lbl" }, "Input"), inputView(c.input)),
        el("div", { class: "case-ans" },
          el("span", { class: "lbl" }, "Answer key"), el("span", { class: "ans ok" }, fmtAns(c.gold)),
          c.gold_reason ? el("p", { class: "small muted" }, c.gold_reason) : null,
          el("span", { class: "lbl" }, "What the models said instead"), wrongView(c))),
      c.shared ? el("p", { class: "case-hint small" }, "Most models missed this. That usually means the answer key or the option wording needs a second look, not that the models failed.") : null,
      tri);
    node._c = c;
    return node;
  };

  const nodes = cases.map(card);
  const FILTERS = [["all", "All", () => true], ["shared", "Most models missed", (c) => c.shared],
    ["todo", "Needs a person", (c) => !c.triage?.human], ["done", "Reviewed", (c) => c.triage?.human]];
  function applyFilter() {
    const f = FILTERS.find((x) => x[0] === caseFilter)[2];
    const shown = nodes.filter((n) => f(n._c));
    fill(list, shown.length ? shown : el("p", { class: "muted" }, caseFilter === "todo" ? "All done: every mistake has a confirmed bucket." : "Nothing here."));
  }
  function renderHead() {
    const done = cases.filter((c) => c.triage?.human), agree = done.filter((c) => c.triage.human === c.triage.suggestion).length;
    const todo = cases.filter((c) => !c.triage);
    fill(head,
      el("div", { class: "section-head" },
        el("div", {}, el("h3", { style: "margin:0" }, "Mistakes to review"),
          el("p", { class: "small muted", style: "margin:4px 0 0" }, `From the Jev benchmark run on made-up test records (${s.at ? s.at.slice(0, 10) : "latest run"}). Real company examples replace these once the data team supplies labelled ones.`)),
        todo.length ? el("button", { class: "btn btn-primary btn-small", type: "button", onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          for (const [k, c] of todo.entries()) { b.textContent = `Jev is guessing ${k + 1} of ${todo.length}…`;
            const r = await api("/api/jev/triage", { record: c.record, question: c.question }); if (!r.error) c.triage = r; }
          nodes.forEach((n) => { const fresh = card(n._c, 0); n.replaceWith(fresh); nodes[nodes.indexOf(n)] = fresh; });
          renderHead(); applyFilter();
        } }, `Ask Jev to guess all ${todo.length}`) : null),
      el("div", { class: "review-progress" },
        el("div", { class: "rp-bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": cases.length, "aria-valuenow": done.length },
          el("i", { style: `--w:${100 * done.length / cases.length}%` })),
        el("span", { class: "small" }, el("strong", {}, `${done.length} of ${cases.length}`), " reviewed",
          done.length ? ` · Jev's guess matched the person on ${agree} of ${done.length}` : "")),
      el("div", { class: "chips filters", role: "tablist" }, FILTERS.map(([k, label, f]) => el("button", {
        type: "button", role: "tab", class: "chip" + (caseFilter === k ? " on" : ""), "aria-selected": String(caseFilter === k),
        onclick: () => { caseFilter = k; renderHead(); applyFilter(); } }, label, el("b", {}, String(cases.filter(f).length))))));
  }
  renderHead(); applyFilter();
  return fill(root, head, list,
    el("p", { class: "small muted", style: "margin:0" }, "Jev's guess is only a suggestion; a person's click is what counts. Fixing an answer key is done by hand, and the old label is kept."));
}

function toast(msg) { const t = el("div", { class: "toast", role: "status" }, msg); document.body.append(t); setTimeout(() => t.remove(), 3500); }

function jevProposal(s) {
  const u = state.overview?.usage || {};
  const perDay = u.total_requests ? Math.round(u.total_requests / 30).toLocaleString("en-US") : "?";
  const R = s.routing || {};
  const titles = (s.methods || []).find((m) => m.method === "jev")?.families?.["Job title"];
  const test = (q, a, ok) => el("div", { class: "test" }, el("span", { class: "tag " + (ok === true ? "ok" : ok === false ? "bad" : "") }, ok === true ? "Yes" : ok === false ? "No" : "Unknown"), el("div", {}, el("strong", {}, q + " "), a));
  const cand = (title, verdict, cls, body) => el("div", { class: "card stack-sm" }, el("div", { class: "advice-head" }, el("span", { class: "tag tier " + cls }, verdict), el("strong", {}, title)), body);
  return el("details", { class: "card how" }, el("summary", {}, "Reply to Deep's Jev 101 worksheet: three use cases, one to investigate, one to reject"),
    el("div", { class: "stack-sm", style: "margin-top:12px" },
      el("p", { class: "small muted", style: "margin:0" }, "Draft for review. Names marked \"to name\" and volumes marked \"unknown\" need a real answer before this goes to Deep; nothing here is invented to fill them."),
      cand("1 · Contact-record cleanup: job-title seniority", "Investigate", "ok", [
        el("p", { style: "margin:0" }, el("strong", {}, "Where in the workflow: "), "cleaning contact records before they go into a data product or campaign list (the Efficient parser job). ",
          el("strong", {}, "State: "), "one job title string. ", el("strong", {}, "Atomic question: "), "\"What seniority level is this job title?\" ",
          el("strong", {}, "Choices: "), "C-Level, VP, Director, Manager, Individual Contributor, plus a new \"review\" option for titles the definitions don't settle."),
        test("Fixed options?", "Yes, once the data team signs off the five definitions and a tie rule (for example: is a Controller a Manager or a Director?).", true),
        test("Hundreds a day?", `Unknown. The team made about ${perDay} OpenRouter requests a day in the last 30 days, but nothing shows how many are title decisions. Ask the data team for a real daily count.`, null),
        test("Reviewer and correction path?", "To name: a data-team QA owner. A wrong seniority mis-targets a campaign, so low-confidence and \"review\" answers go to that person, and corrections are stored with the original.", null),
        el("p", { class: "small", style: "margin:0" }, el("strong", {}, "Why not just a rule: "), "rules handle \"VP\" and \"Chief\" but not \"Head of Growth (EMEA)\" or \"Lead\" titles; in the synthetic run the rules were written after seeing the examples, so their perfect score isn't fair yet.",
          titles ? ` On the synthetic set Jev got ${titles.correct}/${titles.total} title decisions right, and its misses were low-confidence.` : ""),
        el("p", { class: "small", style: "margin:0" }, el("strong", {}, "Smallest experiment: "), "30 approved, redacted titles from real work, labelled by the named owner with a reason before any model call. 20 to tune the wording, 10 held back. Compare the current rule, Jev and one approved ordinary model on the same inputs, with options shuffled. Report correct/total per level, confident mistakes, how many go to review, cost per decision, median and p95 time. Ten held-back items is a smoke test, not a production gate.")]),
      cand("2 · My own idea: routing questions in this hub", "Running as a small pilot", "check", [
        el("p", { style: "margin:0" }, el("strong", {}, "State: "), "a staff member's description of a task. ", el("strong", {}, "Atomic question: "), "\"Which tested job is this?\" ",
          el("strong", {}, "Choices: "), "the 8 tested jobs, not a tested job, needs a person; plus a yes/no for two-job tasks so a second request is never dropped."),
        test("Fixed options?", "Yes: defined in code, with an explicit \"needs a person\" option.", true),
        test("Hundreds a day?", `No. Measured: ${R.asked ?? 0} questions over ${R.days_active ?? 0} days. Useful for learning, not a volume case.`, false),
        test("Reviewer and correction path?", "Yes. The person asking sees the job and corrects it in one click; a wrong answer costs a bad suggestion, not an action. Corrections feed the scorecard above.", true),
        el("p", { class: "small", style: "margin:0" }, "Two yeses: human review for uncertain cases, which is how it is built.")]),
      cand("3 · Homey categorisation pilot", "Reject for now", "review", [
        el("p", { style: "margin:0" }, "Blocked: I can't confirm the pilot is still active, the current category list and tie rules aren't available, and no data permission is in place. Without approved categories there is no fixed option list, and inventing one would mean inventing the answer key. Revisit only if the pilot owner confirms all three."),
        test("Fixed options?", "Unknown until the category list is supplied.", null),
        test("Hundreds a day?", "Unknown until the pilot owner gives the real volume.", null),
        test("Reviewer and correction path?", "To name: the category owner.", null)]),
      el("p", { class: "small muted", style: "margin:0" }, "Also tried, as support tooling: Jev suggesting a triage bucket for benchmark mistakes (above). Kept as a suggestion only, and checked for whether it excuses one model's errors as bad labels.")));
}

function decisionBoard(s) {
  const R = s.rankings || {};
  if (!R.models || !R.models.length) return null;
  const byModel = {};
  for (const m of s.methods || []) {
    if (m.method === "jev") byModel["typesafe/jev-1.14"] = m;
    else if (m.method.startsWith("dm:")) byModel[m.method.slice(3)] = m;
  }
  const tested = R.models.filter((r) => byModel[r.model]);
  // "Best on our test": fewest confident mistakes, then most right, then least review load
  const score = (m) => [m.policy ? m.policy.high_conf_errors.length : 99, -m.correct, m.policy ? m.policy.review : 999];
  const cmp = (a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  const best = tested.map((r) => byModel[r.model]).sort(cmp)[0];
  return el("div", { class: "stack-sm" },
    el("div", { class: "section-head" }, el("h3", {}, "OpenRouter's decision-model leaderboard vs our test"),
      el("span", { class: "small muted" }, el("a", { href: R.source, target: "_blank", rel: "noopener" }, "openrouter.ai/rankings/decisions"),
        R.week ? ` · week of ${R.week}` : "", R.at ? ` · fetched ${R.at.slice(0, 10)}` : "")),
    el("p", { class: "small muted", style: "margin:0" }, "Popularity is how many requests the whole world sends each model, not how well it does our work. The right-hand columns are our own synthetic decisions (titles, industries, reply intent, same person, lead fit and more), each asked in two option orders. Scores are computed in code against our answer key."),
    el("div", { class: "table-wrap" }, el("table", { class: "table" },
      el("thead", {}, el("tr", {}, el("th", { class: "num" }, "#"), el("th", {}, "Decision model"), el("th", { class: "num" }, "Requests / week"),
        el("th", { class: "num" }, "Change"), el("th", { class: "num" }, "Correct"), el("th", { class: "num" }, "Right at 90%+ sure"),
        el("th", { class: "num" }, "Confident mistakes"), el("th", { class: "num" }, "Sent to a person"), el("th", { class: "num" }, "Same when shuffled"),
        el("th", { class: "num" }, "$ / 1k decisions"), el("th", { class: "num" }, "Median s"))),
      el("tbody", {}, R.models.map((r) => {
        const m = byModel[r.model], p = m && m.policy;
        return el("tr", {},
          el("td", { class: "num" }, String(r.rank)),
          el("td", {}, el("a", { href: `https://openrouter.ai/${r.model}`, target: "_blank", rel: "noopener" }, r.name), m && m === best ? " ★" : "",
            r.model === "typesafe/jev-1.14" ? el("span", { class: "small muted" }, " (used by this hub)") : null),
          el("td", { class: "num" }, r.requests || "—"),
          el("td", { class: "num " + (/^-/.test(r.change || "") ? "fail" : /^\+/.test(r.change || "") ? "pass" : "") }, r.change || "—"),
          ...(m ? [
            el("td", { class: "num" }, `${m.correct}/${m.decisions}`),
            el("td", { class: "num" }, p ? `${p.auto.correct}/${p.auto.total}` : "—"),
            el("td", { class: "num " + (p && p.high_conf_errors.length ? "fail" : "") }, p ? String(p.high_conf_errors.length) : "—"),
            el("td", { class: "num" }, p ? String(p.review) : "—"),
            el("td", { class: "num" }, `${m.order_agreement.same}/${m.order_agreement.pairs}`),
            el("td", { class: "num" }, m.cost_usd ? money(m.cost_per_decision * 1000, 4) : "$0 reported"),
            el("td", { class: "num" }, String(m.median_s))]
            : [el("td", { class: "muted", colspan: 7 }, "Not in our test yet")]));
      })))),
    el("p", { class: "small muted", style: "margin:0" }, "★ best on our test: fewest confident mistakes, then most correct, then fewest sent to a person. \"Confident mistakes\" means wrong while 90%+ sure, the error that would slip past a person. Each model's confidence means something different, so the 90% line is the workshop's, not calibrated per model."));
}

async function loadJev() {
  const s = await api("/api/jev");
  const body = $("#jev-body");
  if (!s.methods) { fill(body, jevRules(), s.routing ? jevRouting(s.routing) : null, el("p", { class: "muted" }, "No Jev benchmark results yet. Run: python3 jev/jev_bench.py run, then report.")); return; }
  $("#jev-at").textContent = `Benchmark run ${s.at}`;
  const rk = Object.fromEntries(((s.rankings || {}).models || []).map((r) => [r.model, r.name]));
  const name = (m) => m === "jev" ? "Jev 1.14" : m === "rule" ? "Simple rules" : m.startsWith("dm:") ? (rk[m.slice(3)] || short(m.slice(3))) : short(m.replace("llm:", ""));
  const jev = s.methods.find((m) => m.method === "jev");
  const p = jev && jev.policy;
  fill(body,
    jevRules(),
    jevRouting(s.routing),
    decisionBoard(s),
    el("div", { class: "section-head" }, el("h3", {}, "Every method, side by side: rules, decision models, ordinary AI models"),
      el("span", { class: "small muted" }, "Synthetic records, labelled by one person")),
    p ? el("div", { class: "stats" },
      el("div", { class: "stat" }, el("b", {}, `${p.auto.correct}/${p.auto.total}`), el("span", {}, "right when Jev was 90%+ sure")),
      el("div", { class: "stat" }, el("b", {}, String(p.high_conf_errors.length)), el("span", {}, "confident mistakes")),
      el("div", { class: "stat" }, el("b", {}, `${p.review}`), el("span", {}, `of ${jev.decisions} decisions sent to a person`)),
      el("div", { class: "stat" }, el("b", {}, `${jev.median_s}s`), el("span", {}, "typical time per record"))) : null,
    el("div", { class: "card" }, el("h3", {}, "What this shows"),
      el("ul", { class: "bullets" },
        el("li", {}, "All methods got nearly every decision right. The difference is that Jev says how sure it is: every answer it gave at 90% or more was right, and its few mistakes all came with low confidence, so they would have gone to a person."),
        el("li", {}, "The ordinary AI models made a similar number of mistakes but gave no signal about which answers to check."),
        el("li", {}, "Several mistakes are shared by every method, which suggests the answer key or the option wording may be wrong there. See \"Mistakes to look at\" below."),
        el("li", {}, "The simple rules scored perfectly only where a rule exists, and they were written after seeing these examples, so that score isn't a fair comparison yet."),
        el("li", {}, "OpenRouter reported $0 for Jev's calls during this alpha, so its real price isn't measured yet."))),
    el("div", { class: "table-wrap" }, el("table", { class: "table" },
      el("thead", {}, el("tr", {}, el("th", {}, "Method"), el("th", { class: "num" }, "Correct"), el("th", { class: "num" }, "Same answer when options shuffled"),
        el("th", { class: "num" }, "$ per decision"), el("th", { class: "num" }, "Median s"), el("th", { class: "num" }, "p95 s"))),
      el("tbody", {}, s.methods.map((m) => el("tr", {},
        el("td", {}, name(m.method)), el("td", { class: "num" }, `${m.correct}/${m.decisions}`),
        el("td", { class: "num" }, `${m.order_agreement.same}/${m.order_agreement.pairs}`),
        el("td", { class: "num" }, m.method !== "rule" && !m.cost_usd ? "$0 reported" : money(m.cost_per_decision, 6)),
        el("td", { class: "num" }, String(m.median_s)), el("td", { class: "num" }, String(m.p95_s))))))),
    el("div", { class: "table-wrap" }, el("table", { class: "table" },
      el("thead", {}, el("tr", {}, el("th", {}, "Decision"), ...s.methods.map((m) => el("th", { class: "num" }, name(m.method))))),
      el("tbody", {}, s.families.map((f) => el("tr", {}, el("td", {}, f), ...s.methods.map((m) => {
        const x = m.families[f]; return el("td", { class: "num " + (x && x.correct < x.total ? "fail" : "") }, x ? `${x.correct}/${x.total}` : "—"); })))))),
    jevCases(s),
    jevProposal(s),
    el("p", { class: "small muted" }, s.labels_note + " " + s.policy_note));
}

// ---------- sync ----------
$("#sync-btn").addEventListener("click", async () => {
  const b = $("#sync-btn"); b.disabled = true; b.textContent = "Updating…";
  try { const s = await api("/api/refresh"); $("#sync-text").textContent = s.usage?.startsWith("ok") ? "Usage updated just now" : `Update problem: ${s.usage}`; await boot(); }
  finally { b.disabled = false; b.textContent = "Update now"; }
});

// ---------- motion (skipped entirely when the system asks for reduced motion) ----------
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
function countUp(root) {
  if (calm) return;
  $$("b", root).forEach((b) => {
    const m = /^(\D*)([\d,]+(?:\.\d+)?)(.*)$/.exec(b.textContent.trim());
    if (!m) return;
    const target = Number(m[2].replace(/,/g, "")), dec = (m[2].split(".")[1] || "").length, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 900), v = target * (1 - (1 - k) ** 3);
      b.textContent = m[1] + v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) + m[3];
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
const revealer = calm || !("IntersectionObserver" in window) ? null :
  new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); revealer.unobserve(e.target); } }), { threshold: 0.08 });
function reveal() {
  if (!revealer) return;
  $$("#tab-overview .card, #tab-overview .lane, #tab-overview .stat, #tab-jev .card, #tab-jev .table-wrap").forEach((n, i) => {
    if (n.classList.contains("in") || n.classList.contains("reveal")) return;
    n.classList.add("reveal"); n.style.setProperty("--d", `${(i % 6) * 60}ms`); revealer.observe(n);
  });
}

async function boot() {
  const [o, m, q, hot] = await Promise.all([api("/api/overview"), api("/api/models"), api("/api/queue"), api("/api/hot")]);
  state.overview = o; state.queue = q; state.hot = hot; startHotLive(); loadVision(); loadMarket(); loadPlanning(); loadVideo(); loadBigPlan(); loadFrontend();
  setInterval(async () => { const o2 = await api("/api/overview").catch(() => null); if (o2 && !o2.error) { state.overview = o2; drawWatch(o2); } }, 5 * 60 * 1000);
  api("/api/meta").then((m) => {
    if (!m || m.error) return;
    $$(".m-jev").forEach((n) => { n.textContent = MODEL_NAME(m.jev_model).replace(/ \(.*\)$/, ""); });
    $$(".m-jev-id").forEach((n) => { n.textContent = m.jev_model; });
    $$(".m-jev-build").forEach((n) => { n.textContent = m.jev_build ? `last answer came from build ${m.jev_build.split("-").pop().replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")}` : ""; });
    $$(".m-adv").forEach((n) => { n.textContent = MODEL_NAME(m.advisor_model).replace(/ \(.*\)$/, ""); });
    $$(".m-adv-id").forEach((n) => { n.textContent = m.advisor_model; });
  }).catch(() => {});
  if (q.some((x) => x.status === "running")) startBenchPoll();
  await loadModels(m);
  await loadOverview(o);
  fillSelects();
  await loadNotes();
  await loadHistory();
  await loadJev();
  booted = true;
  countUp($("#hero-kpis"));
  reveal();
}
show();
// load the hub only once we know the person is signed in (or the server has no accounts)
Promise.resolve().then(async () => { const st = await loadAuth(); if (!st || st.auth !== "on" || st.user) boot(); });

// ---------- Champ: ask-anything bot, bottom-right corner ----------
(function champ() {

  // AI-agent avatar: robot head with headset, Champions orange; eyes blink
  function botAv(big) {
    const w = el("span", { class: "champ-av bot" + (big ? " big" : ""), "aria-hidden": "true" });
    w.innerHTML = `<svg viewBox="0 0 48 48" width="100%" height="100%">
      <circle cx="24" cy="24" r="24" fill="#fff"/>
      <line x1="24" y1="7" x2="24" y2="12" stroke="#f26b1d" stroke-width="2.4" stroke-linecap="round"/>
      <circle class="ant" cx="24" cy="6" r="2.6" fill="#f26b1d"/>
      <rect x="11" y="12" width="26" height="22" rx="8" fill="#f26b1d"/>
      <rect x="14.5" y="16.5" width="19" height="10.5" rx="5.2" fill="#1b1b1f"/>
      <g class="eyes" fill="#7df9ff"><ellipse cx="20" cy="21.8" rx="2.3" ry="2.6"/><ellipse cx="28" cy="21.8" rx="2.3" ry="2.6"/></g>
      <path d="M20.5 30.2q3.5 2 7 0" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <path d="M9 24a15 15 0 0 1 30 0" stroke="#1b1b1f" stroke-width="2.2" fill="none"/>
      <rect x="6.5" y="21" width="5" height="9" rx="2.5" fill="#1b1b1f"/><rect x="36.5" y="21" width="5" height="9" rx="2.5" fill="#1b1b1f"/>
      <path d="M39 29.5q0 7-9 7.5" stroke="#1b1b1f" stroke-width="1.8" fill="none" stroke-linecap="round"/><circle cx="29.5" cy="37" r="1.9" fill="#1b1b1f"/>
      <path d="M16 34h16l-2.5 6h-11z" fill="#d9560f"/></svg>`;
    return w;
  }
  const LS = { chat: "champ_chat_v1", mute: "champ_mute", fav: "champ_fav_v1" };
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let msgs = load(LS.chat, []);            // [{role: "user"|"assistant", content}]
  let muted = false; try { localStorage.removeItem(LS.mute); } catch {}
  const fav = load(LS.fav, {});            // question -> times asked, on this browser only

  const LIBRARY = [
    ["Save money", ["Which model should we switch first, and how much do we save?", "Where are we wasting the most money on AI?",
      "What is our total AI spend this month and what could we save?", "Which of our models have a cheaper option that passed the same tests?"]],
    ["Pick a model", ["What's the cheapest model for writing sales emails?", "Which model is best for scraping data from web pages?",
      "Which model should I use for research and summaries?", "Which model is best for parsing messy data into JSON?"]],
    ["Data team", ["What should the data team use for audio calls?", "Which model can read PDFs and scanned documents best?",
      "Which model can handle video?", "Is ChatGPT (gpt-4o-mini) good enough for the data team?", "Which one model can handle every kind of data?"]],
    ["New & trending", ["Which new model is worth testing this week?", "What are the most popular models in the world right now?",
      "Which popular models are we not using yet?", "Is there a newer version of a model we already pay for?"]],
    ["Our benchmark", ["How do we test models?", "Is gpt-4o-mini still a good choice?", "Which models passed all 7 jobs?", "How much does Claude Opus cost compared to the cheapest passing model?"]],
  ];

  // ---- sounds: synthesised with Web Audio, no files ----
  let ac = null, pending = [];   // sounds waiting for the first click: ALL of them play, in order
  const ctx = () => (ac ||= new (window.AudioContext || window.webkitAudioContext)());
  function tone(notes, type = "sine", vol = 0.08) {
    if (muted) return;
    const run = () => {
      const c = ctx(), t0 = c.currentTime;
      notes.forEach(([f, at, dur]) => {
        const o = c.createOscillator(), g = c.createGain();
        o.type = type; o.frequency.setValueAtTime(f, t0 + at);
        g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(vol, t0 + at + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
        o.connect(g).connect(c.destination); o.start(t0 + at); o.stop(t0 + at + dur + 0.05);
      });
    };
    try {
      if (ctx().state === "running") run();
      else { pending.push(run); ctx().resume().then(() => { if (ctx().state === "running") flush(); }).catch(() => {}); }
    } catch {}
  }
  const SND = {
    arrive: () => tone([[660, 0, .18], [880, .12, .18], [1320, .24, .35]], "sine", .07),
    send: () => tone([[520, 0, .08], [780, .05, .12]], "triangle", .06),
    reply: () => tone([[990, 0, .12], [740, .09, .2]], "sine", .06),
    mic: () => tone([[880, 0, .1]], "sine", .05),
    // page tips (not Champ): a low, soft two-note "bloop" so it never sounds like Champ's rising chime
    tip: () => tone([[392, 0, .14], [523, .1, .22]], "triangle", .07),
  };
  window.hubSound = SND;   // other pages reuse Champ's chimes (and its mute switch)
  // play every waiting sound, spaced out so two chimes never land on top of each other
  function flush() { const q = pending.splice(0); q.forEach((fn, i) => setTimeout(fn, i * 650)); }
  // browsers block sound until the first click/tap; play the waiting chimes then
  ["pointerdown", "keydown"].forEach((ev) => window.addEventListener(ev, () => { if (pending.length && ac) ac.resume().then(flush); }, { once: true, capture: true }));

  // ---- UI ----
  const log = el("div", { class: "champ-log", role: "log", "aria-live": "polite" });
  const input = el("textarea", { class: "champ-in", rows: 1, placeholder: "Ask Champ anything…", "aria-label": "Ask Champ" });
  const send = el("button", { class: "champ-send", type: "submit", "aria-label": "Send" }, "➤");
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = SR ? el("button", { class: "champ-mic", type: "button", "aria-label": "Speak your question", title: "Speak your question", onclick: () => listen() }, micIcon()) : null;
  const muteBtn = el("button", { class: "champ-ic", type: "button", onclick: () => { muted = !muted; save(LS.mute, muted); setMute(); if (!muted) SND.reply(); } });
  const setMute = () => { muteBtn.textContent = muted ? "🔇" : "🔊"; muteBtn.title = muteBtn.ariaLabel = muted ? "Turn sound on" : "Turn sound off"; };
  setMute();
  const lib = el("div", { class: "champ-lib", hidden: true });
  const libBtn = el("button", { class: "champ-ic", type: "button", title: "Popular questions", "aria-label": "Popular questions", onclick: () => showLib(lib.hidden) }, "💡");
  const clearBtn = el("button", { class: "champ-ic", type: "button", title: "Clear chat", "aria-label": "Clear chat", onclick: () => { msgs = []; save(LS.chat, msgs); fill(log); greet(false); showLib(true); } }, "🗑");
  const ctxBoxSlot = el("div", { class: "champ-ctx-slot" });
  const panel = el("div", { class: "champ-panel", role: "dialog", "aria-label": "Ask Champ", hidden: true },
    el("div", { class: "champ-head" }, botAv(),
      el("div", {}, el("strong", {}, "Champ"), el("div", { class: "small" }, el("span", { class: "champ-on" }), "Online · answers from our live data")),
      el("div", { class: "champ-tools" },
        el("button", { class: "champ-ic champ-x", type: "button", "aria-label": "Close", onclick: () => toggle(false) }, "×"))),
    log, lib, ctxBoxSlot,
    el("form", { class: "champ-form", onsubmit: (e) => { e.preventDefault(); ask(input.value); } }, input, mic, send),
    el("div", { class: "champ-note" }, "Champ sees what you open and click on this site, and sends it only when you ask. Chat stays in this browser."));
  const badge = el("span", { class: "champ-badge", hidden: true }, "1");
  const fab = el("button", { class: "champ-fab", type: "button", "aria-label": "Ask Champ", onclick: () => toggle() },
    botAv(), el("span", { class: "champ-fab-t" }, "Ask Champ"), badge);
  // the "arrival" card that pops up on every open/refresh
  const peek = el("div", { class: "champ-peek", role: "status", hidden: true },
    el("button", { class: "champ-peek-x", type: "button", "aria-label": "Dismiss", onclick: () => { peek.hidden = true; } }, "×"),
    el("div", { class: "champ-peek-h" }, botAv(), el("div", {}, el("strong", {}, "Hi, I'm Champ 👋"),
      el("div", { class: "small" }, "Ask me anything about our AI models, spend and benchmarks."))),
    el("div", { class: "champ-peek-q" }, ...topQs(3).map((q) => el("button", { type: "button", class: "champ-chip", onclick: () => { toggle(true); ask(q); } }, q))),
    el("button", { type: "button", class: "champ-peek-go", onclick: () => toggle(true) }, "Start a chat →"));

  function micIcon() {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", "18"); s.setAttribute("height", "18"); s.setAttribute("aria-hidden", "true");
    s.innerHTML = '<path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/>';
    return s;
  }
  function topQs(n) {  // this browser's most-asked first, then the house favourites
    const mine = Object.entries(fav).sort((a, b) => b[1] - a[1]).map(([q]) => q);
    const house = LIBRARY.map(([, qs]) => qs[0]);
    return [...new Set([...mine, ...house])].slice(0, n);
  }
  function showLib(open) {
    lib.hidden = !open; libBtn.classList.toggle("on", open);
    if (!open) return;
    const mine = Object.entries(fav).sort((a, b) => b[1] - a[1]).slice(0, 4);
    fill(lib,
      mine.length ? el("div", { class: "champ-cat" }, el("h5", {}, "⭐ Your favourites"),
        el("div", { class: "champ-chips" }, mine.map(([q, n]) => el("button", { type: "button", class: "champ-chip fav", onclick: () => ask(q) }, q, el("span", { class: "champ-n" }, `×${n}`))))) : null,
      LIBRARY.map(([cat, qs]) => el("div", { class: "champ-cat" }, el("h5", {}, cat),
        el("div", { class: "champ-chips" }, qs.map((q) => el("button", { type: "button", class: "champ-chip", onclick: () => ask(q) }, q))))));
  }
  const bubble = (role, text, animate = true) => {
    const b = el("div", { class: "champ-msg " + role + (animate ? "" : " still") });
    text.split(/\n+/).forEach((line) => {
      const li = /^\s*([-*•]|\d+\.)\s+/.test(line);
      const p = el(li ? "div" : "p", { class: li ? "champ-li" : "" });
      line.replace(/^\s*([-*•]|\d+\.)\s+/, "").replace(/^#+\s*/, "").split(/(\*\*[^*]+\*\*)/).forEach((part) =>
        p.append(part.startsWith("**") && part.endsWith("**") ? el("b", {}, part.slice(2, -2)) : document.createTextNode(part)));
      b.append(p);
    });
    log.append(b); log.scrollTop = log.scrollHeight; return b;
  };
  function greet(sound) {
    bubble("bot", "Hi, I'm Champ. Ask me which AI model to use, where we're overspending, or what the benchmarks show. Pick a question below, type, or tap 🎤 to speak.", sound);
  }
  function toggle(open = panel.hidden) {
    panel.hidden = !open; fab.classList.toggle("on", open); peek.hidden = true; badge.hidden = true;
    if (open) { if (!log.children.length) restore(); if (!ctxBoxSlot.firstChild) ctxBoxSlot.append(ctxBox); paintCtx(); input.focus(); }
    else stopMic();
  }
  function restore() {
    greet(false);
    msgs.forEach((m) => bubble(m.role === "user" ? "me" : "bot", m.content, false));
    if (!msgs.length) showLib(true);
  }


  // ---- Champ watches what you do on the hub (kept in this browser; sent only with a question) ----
  const act = { recent: [] };
  const SECT = [["#board", "Benchmark board"], ["#uc-grid", "Use cases"], [".mf-compact", "AI spend"], ["#bench-requests", "Hot right now"],
    ["#vision", "Multimodal benchmark (data team)"], [".watch", "Quantized options"], ["#market", "AI model market"]];
  const TABN = { overview: "Overview", models: "Models", choose: "Help me choose", jev: "Decision models", cost: "Cost calculator", notes: "Team notes" };
  const note = (what) => { act.recent.push({ at: new Date().toTimeString().slice(0, 5), what }); act.recent = act.recent.slice(-10); paintCtx(); };
  const tabNow = () => TABN[(location.hash || "#overview").slice(1)] || "Overview";
  addEventListener("hashchange", () => { act.section = null; note(`opened the ${tabNow()} tab`); });
  const seen = new Map();
  const io = new IntersectionObserver((es) => {
    es.forEach((e) => seen.set(e.target, e.intersectionRatio));
    let best = null, r = 0.15; seen.forEach((v, k) => { if (v > r && !k.closest("[hidden]")) { r = v; best = k; } });
    const name = best && SECT.find(([sel]) => best.matches(sel))?.[1];
    if (name && name !== act.section) { act.section = name; paintCtx(); }
  }, { threshold: [0, .15, .35, .6] });
  setTimeout(() => SECT.forEach(([sel]) => { const n = $(sel); if (n) io.observe(n); }), 1500);
  // wrap the hub's own functions so Champ knows the model, use case and advice on screen
  const _open = openModel;
  openModel = function (id, ...a) { act.model = id; note(`opened model details: ${id}`); return _open.call(this, id, ...a); };
  const _close = closeDrawer;
  closeDrawer = function (...a) { if (act.model) note(`closed ${act.model}`); act.model = null; return _close.apply(this, a); };
  const _bb = drawBenchBoard;
  drawBenchBoard = function (o, ...a) { if (bbJob !== act.useCase) { act.useCase = bbJob; if (bbJob) note(`ranked the benchmark board by ${laneLabel(bbJob)}`); } return _bb.call(this, o, ...a); };
  const _adv = renderAdvice;
  renderAdvice = function (r, ...a) {
    if (r && !r.error && !r.blocked) {
      const j = r.jev?.probabilities ? r.jev : null;
      const recs = (r.recommendations || (r.recommendation ? [r.recommendation] : [])).map((x) => `${x.job_label || "general"} → ${x.model} ($${x.monthly_usd}/month)`);
      act.advice = { task: ($("#task")?.value || "").slice(0, 200), outcome: r.tier, why: r.decision_why,
        jev: j ? { choice: j.choice, confidence: j.confidence, two_jobs_chance: j.multi, top: Object.entries(j.probabilities).sort((x, y) => y[1] - x[1]).slice(0, 3) } : null,
        second_model_read: r.chat_choice, recommended: recs, decided_by: j?.model || (r.router === "jev" ? "typesafe/jev-1.14" : null),
        written_by: writerId(r) || null };
      note(`got a Help-me-choose answer for "${act.advice.task.slice(0, 60)}"`);
    }
    return _adv.call(this, r, ...a);
  };
  // clicks on buttons, links, rows and tabs (just their visible label)
  document.addEventListener("click", (e) => {
    if (e.target.closest(".champ-panel, .champ-fab, .champ-peek")) return;
    const t = e.target.closest("button, a, summary, [role=listitem], tr, .uc, .vrow, .seg i");
    if (!t) return;
    const label = (t.getAttribute("aria-label") || t.innerText || "").replace(/\s+/g, " ").trim().slice(0, 70);
    if (!label) return;
    const where = SECT.find(([sel]) => t.closest(sel))?.[1] || tabNow();
    note(`clicked "${label}" in ${where}`);
  }, true);
  document.addEventListener("selectionchange", () => {
    const sel = String(getSelection() || "").trim();
    if (sel.length > 3 && !getSelection().anchorNode?.parentElement?.closest(".champ-panel")) { act.selected = sel.slice(0, 300); paintCtx(); }
  });
  function pageContext() {
    return { tab: tabNow(), section_in_view: act.section, model_open: act.model, board_ranked_by: act.useCase ? laneLabel(act.useCase) : null,
      selected_text: act.selected || null, last_help_me_choose: act.advice || null, recent_actions: act.recent };
  }
  function ctxQuestions() {
    const q = [];
    if (act.selected) q.push(`Explain this: "${act.selected.slice(0, 80)}${act.selected.length > 80 ? "…" : ""}"`);
    if (act.model) q.push(`Should we use ${short(act.model)}?`, `Where does ${short(act.model)} fail?`);
    if (tabNow() === "Help me choose" && act.advice) {
      const jj = act.advice.jev; q.push(jj ? `Why did Jev pick ${jj.choice === "REVIEW" ? "'needs a person'" : laneLabel(jj.choice)} here?` : "Why this recommendation?", "Is there a cheaper model for this task?");
    }
    if (act.useCase) q.push(`Which model is best for ${laneLabel(act.useCase)}, and why?`);
    const sec = { "AI model market": "Which models should we switch, and why?", "Multimodal benchmark (data team)": "What should the data team use instead of ChatGPT?",
      "Hot right now": "Which of these hot models is worth testing first?", "AI spend": "Where is our AI money going?", "Quantized options": "Should we pin any model to 8-bit?",
      "Benchmark board": "Which model should we switch first?", "Use cases": "Which use case has the fewest passing models?" }[act.section];
    if (sec) q.push(sec);
    if (tabNow() === "Decision models") q.push("Which decision model should we use for routing?");
    return [...new Set(q)].slice(0, 3);
  }
  const ctxBox = el("div", { class: "champ-ctx", hidden: true });
  function paintCtx() {
    if (!ctxBox || panel.hidden) return;
    const where = [tabNow(), act.section, act.model ? short(act.model) : null, act.useCase ? laneLabel(act.useCase) : null].filter(Boolean);
    const qs = ctxQuestions();
    ctxBox.hidden = false;
    fill(ctxBox, el("div", { class: "champ-ctx-h" }, el("span", { "aria-hidden": "true" }, "👀"), el("span", {}, "I can see: ", el("b", {}, [...new Set(where)].join(" · ")))),
      qs.length ? el("div", { class: "champ-chips" }, qs.map((q) => el("button", { type: "button", class: "champ-chip ctx", onclick: () => ask(q) }, q))) : null);
  }
  // ---- answer extras: action buttons and how the answer was made ----
  const SECTION_SEL = { board: "#board", use_cases: "#uc-grid", multimodal: "#vision", market: "#market", hot: "#bench-requests", spend: ".mf-compact" };
  const SECTION_TAB = { choose: "#choose", cost: "#cost", decision: "#jev" };
  function go(a) {
    if (a.model && !SECTION_SEL[a.section]) { location.hash = "#models"; setTimeout(() => openModel(a.model), 120); return; }
    if (a.section === "hot") { location.hash = "#models"; setTimeout(() => document.getElementById("ml-newpill")?.click(), 300); return; }
    if (SECTION_TAB[a.section]) { location.hash = SECTION_TAB[a.section]; return; }
    if (location.hash && location.hash !== "#overview") location.hash = "#overview";
    setTimeout(() => {
      const t = $(SECTION_SEL[a.section] || "#board"); if (!t) return;
      t.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
      t.classList.add("champ-flash"); setTimeout(() => t.classList.toggle("champ-flash", false), 2200);
      if (a.model) setTimeout(() => openModel(a.model), 600);
    }, 150);
  }
  function actionBtn(a) {
    if (a.type === "benchmark") return el("div", { class: "champ-act-b" }, el("div", { class: "small" }, a.label), benchControl(a.model, a.why, { compact: true }));
    if (a.type === "switch") {
      let armed = false;
      const b = el("button", { type: "button", class: "champ-act", onclick: async () => {
        if (!armed) { armed = true; b.textContent = "Click again to confirm"; b.classList.add("arm"); return; }
        b.disabled = true;
        const r = await api("/api/market/action", { model: a.model, action: "switch", to: a.to, save_month: a.save_month, by: "Champ" });
        b.textContent = r.error ? r.error : "Switch requested on the market board";
        if (!r.error && typeof loadMarket === "function") loadMarket();
      } }, a.label + (a.save_month ? ` · save $${Math.round(a.save_month)}/mo` : ""));
      return b;
    }
    return el("button", { type: "button", class: "champ-act", onclick: () => go(a) }, a.label + " →");
  }
  const TOOL_NAME = { get_model: "model details", compare: "comparison", cost_calc: "cost calculator", best_for: "benchmark ranking",
    test_details: "test answers", spend: "spend data", hot_models: "new releases", market: "world market", overview: "overview" };
  function meta(r) {
    const used = [...new Set((r.tools || []).map((t) => TOOL_NAME[t]).filter(Boolean))];
    const ck = r.check || {};
    const ok = !(ck.unverified || []).length;
    return el("div", { class: "champ-meta" },
      r.route?.model ? el("span", { title: `Question type: ${r.route.intent} (${Math.round(100 * (r.route.confidence || 0))}% sure)` }, `🧭 routed by ${MODEL_NAME(r.route.model)}`) : null,
      r.model ? el("span", {}, `✍ answered by ${MODEL_NAME(r.model)}`) : null,
      r.focus ? el("span", { title: r.focus }, "👀 used what you're viewing") : null,
      used.length ? el("span", {}, "🔎 " + used.join(", ")) : null,
      r.fresh?.refreshed?.length ? el("span", {}, "⟳ refreshed " + r.fresh.refreshed.join(" + ")) : null,
      ck.figures ? el("span", { class: ok ? "ok" : "warn", title: ok ? "Every figure was found in our data" : "Not found in our data: " + ck.unverified.join(", ") },
        ok ? `✓ ${ck.figures} figure${ck.figures > 1 ? "s" : ""} checked` : `⚠ unverified: ${ck.unverified.join(", ")}`) : null);
  }
  async function ask(q) {
    q = (q || "").trim(); if (!q || send.disabled) return;
    if (panel.hidden) toggle(true);
    stopMic(); showLib(false); input.value = ""; autosize();
    bubble("me", q); SND.send();
    fav[q] = (fav[q] || 0) + 1; save(LS.fav, fav);
    const wait = el("div", { class: "champ-msg bot typing" }, el("i"), el("i"), el("i")); log.append(wait); log.scrollTop = log.scrollHeight;
    send.disabled = true;
    let r; try { r = await api("/api/champ", { q, history: msgs.slice(-6), page: pageContext() }); } catch (e) { r = { error: "Couldn't reach the server." }; }
    wait.remove(); send.disabled = false;
    const a = r.answer || r.error || "No answer.";
    const bb = bubble(r.error ? "bot err" : "bot", a); SND.reply();
    if (r.actions?.length) bb.append(el("div", { class: "champ-acts" }, r.actions.map(actionBtn)));
    if (r.answer && !r.blocked) bb.append(meta(r));
    if (r.answer && !r.blocked) { msgs.push({ role: "user", content: q }, { role: "assistant", content: a }); msgs = msgs.slice(-30); save(LS.chat, msgs); }
    if (panel.hidden) badge.hidden = false;
    input.focus();
  }
  // ---- mic: speech to text in the browser; the question is sent when you stop talking ----
  let rec = null;
  function stopMic() { if (rec) { try { rec.abort(); } catch {} rec = null; } mic?.classList.remove("live"); input.placeholder = "Ask Champ anything…"; }
  function listen() {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = navigator.language || "en-IN"; rec.interimResults = true; rec.continuous = false;
    let finalText = "";
    rec.onstart = () => { mic.classList.add("live"); input.placeholder = "Listening… speak now"; SND.mic(); };
    rec.onresult = (e) => {
      let t = ""; for (const r of e.results) { t += r[0].transcript; if (r.isFinal) finalText = t; }
      input.value = t; autosize();
    };
    rec.onerror = (e) => { const m = e.error === "not-allowed" ? "Microphone blocked: allow it in the browser's address bar." : e.error === "no-speech" ? "" : "Mic error: " + e.error; if (m) toast(m); };
    rec.onend = () => { const t = (finalText || input.value).trim(); rec = null; mic.classList.remove("live"); input.placeholder = "Ask Champ anything…"; if (t) ask(t); };
    try { rec.start(); } catch { rec = null; }
  }
  const autosize = () => { input.style.height = "auto"; input.style.height = Math.min(110, input.scrollHeight) + "px"; };
  input.addEventListener("input", autosize);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!panel.hidden) toggle(false); else peek.hidden = true; } });
  document.body.append(peek, panel, fab);
  // arrives on every open / refresh
  setTimeout(() => { if (!panel.hidden) return; peek.hidden = false; badge.hidden = false; SND.arrive();
    setTimeout(() => { peek.classList.add("leaving"); setTimeout(() => { peek.hidden = true; peek.classList.remove("leaving"); }, 350); }, 8000); }, 1200);
  setTimeout(() => { peek.classList.add("fade"); }, 14000);
})();

// ---------- AI spend: small tile that opens a movable popup ----------
(() => {
  const start = () => {
    const pop = $("#spend-pop"), open = $("#sp-open"), team = $("#rank-team");
    if (!pop || !open || !team) return;
    pop.classList.add("mf-compact"); document.body.append(pop); // out of the section so it floats above everything
    const mini = () => {
      const h = team.querySelector(".mf-head"), b = team.querySelector(".mf-bar");
      if (h) fill($("#sp-mini-head"), h.cloneNode(true));
      if (b) fill($("#sp-mini-bar"), b.cloneNode(true));
    };
    new MutationObserver(mini).observe(team, { childList: true, subtree: true }); mini();
    let dx = 0, dy = 0;
    const place = () => { pop.style.setProperty("--dx", dx + "px"); pop.style.setProperty("--dy", dy + "px"); };
    const show = () => {
      const r = open.getBoundingClientRect();
      pop.style.setProperty("--ox", `${r.left + r.width / 2}px`); pop.style.setProperty("--oy", `${r.top + r.height / 2}px`);
      dx = dy = 0; place(); const d = team.querySelector("details"); if (d) d.open = true; pop.hidden = false; pop.classList.remove("out"); document.body.classList.add("sp-open");
      requestAnimationFrame(() => pop.classList.add("in")); $("#sp-close").focus({ preventScroll: true });
    };
    const hide = () => {
      if (pop.hidden) return; pop.classList.remove("in"); pop.classList.add("out"); document.body.classList.remove("sp-open");
      setTimeout(() => { pop.hidden = true; pop.classList.remove("out"); }, 220); open.focus({ preventScroll: true });
    };
    open.addEventListener("click", show);
    pop.addEventListener("click", (e) => { if (e.target.closest(".mf-row, a[href='#models']")) hide(); }, true);
    $("#sp-close").addEventListener("click", hide);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
    document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !pop.contains(e.target) && !open.contains(e.target) && !e.target.closest(".model-dlg, dialog")) hide(); });
    // drag by the title bar
    const bar = $("#sp-drag"); let drag = null;
    bar.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; drag = { x: e.clientX - dx, y: e.clientY - dy }; bar.setPointerCapture(e.pointerId); pop.classList.add("dragging"); });
    bar.addEventListener("pointermove", (e) => { if (!drag) return;
      const r = pop.getBoundingClientRect(), nx = e.clientX - drag.x, ny = e.clientY - drag.y;
      const mx = (innerWidth - r.width) / 2 + 40, my = (innerHeight - r.height) / 2 + 40;
      dx = Math.max(-mx, Math.min(mx, nx)); dy = Math.max(-my, Math.min(my, ny)); place(); });
    const end = () => { drag = null; pop.classList.remove("dragging"); };
    bar.addEventListener("pointerup", end); bar.addEventListener("pointercancel", end);
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();

// ---------- market as a film: opening titles, count-up, self-drawing trends, spotlight reel ----------
const mkReel = { M: null, manual: false, timer: null, played: false, every: 6000 };
const calmMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function mkAfterDraw() {
  const sec = $("#market"); if (!sec) return;
  mkRace(mkReel.M);
  mkLiveDots();
  $$("#mk-book tbody tr").forEach((tr) => { if (tr.__linked || !tr.__model) return; tr.__linked = true;
    tr.addEventListener("pointerenter", () => mkLink(tr.__model, true)); tr.addEventListener("pointerleave", () => mkLink(tr.__model, false)); });
  // trend lines draw themselves (only the first time the section plays, so refreshes don't flicker)
  if (!mkReel.played) $$("#mk-book .tb-spark polyline").forEach((p, i) => { const L = p.getTotalLength?.() || 120; p.style.setProperty("--len", L); p.style.setProperty("--d", `${0.5 + i * 0.07}s`); });
  else $("#mk-book")?.classList.add("settled");
  // spotlight panel crossfades on every change
  const side = $("#mk-side");
  if (side && side.dataset.model !== mkSel) {
    side.dataset.model = mkSel || "";
    side.classList.remove("swap"); void side.offsetWidth; side.classList.add("swap");
    if (!mkReel.manual && !calmMotion()) { const bar = el("i", { class: "mk-reel", style: `--t:${mkReel.every}ms` }); side.prepend(bar); }
  }
}
function mkCountUp(node) {
  const b = node.querySelector("b"); if (!b || calmMotion()) return;
  const txt = b.textContent, m = txt.match(/-?[\d,]*\.?\d+/); if (!m) return;
  const target = parseFloat(m[0].replace(/,/g, "")), dec = (m[0].split(".")[1] || "").length, t0 = performance.now(), dur = 1400;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    b.textContent = txt.replace(m[0], (target * e).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }));
    if (k < 1) requestAnimationFrame(step); else b.textContent = txt; };
  requestAnimationFrame(step);
}
function mkNext() {
  const M = mkReel.M, sec = $("#market");
  if (!M || mkReel.manual || document.hidden || !sec || sec.matches(":hover") || sec.contains(document.activeElement)) return;
  const r = sec.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) return;
  const ids = $$("#mk-book tbody tr").map((tr) => tr.__model).filter(Boolean);
  const all = (M.rows || []).map((x) => x.model), list = ids.length ? ids : all.slice(0, 8);
  if (!list.length) return;
  mkSel = list[(list.indexOf(mkSel) + 1) % list.length];
  drawMarket(M);
}
(() => {
  const start = () => {
    const sec = $("#market"); if (!sec) return;
    sec.classList.add("film");
    sec.append(el("i", { class: "mk-lb t", "aria-hidden": "true" }), el("i", { class: "mk-lb b", "aria-hidden": "true" }));
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting || mkReel.played) return;
      mkReel.played = true; io.disconnect();
      sec.classList.add("rolling");
      setTimeout(() => $$("#mk-stats .tb-kpi").forEach((k, i) => setTimeout(() => mkCountUp(k), i * 120)), 450);
      setTimeout(() => { sec.classList.add("rolled"); $("#mk-book")?.classList.add("settled"); }, 4200);
      if (!calmMotion()) mkReel.timer = setInterval(mkNext, mkReel.every);
    }), { threshold: 0, rootMargin: "0px 0px -50% 0px" });
    io.observe(sec);
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();

// ---------- Planning & architecture tab (its own job, its own tests) ----------
function drawPlanningTab() {
  const host = $("#planning-body"); if (!host) return;
  if (!state.bigplan) { loadBigPlan().then(drawPlanningTab); return; }
  drawBigPlan(host);
  if (!$("#pl-tests")) host.append(el("p", { id: "pl-tests", class: "small" }, el("a", { href: "#tests/planning/P01" }, "Open every plan each model wrote, with the judges' notes →")));
}

// ---------- Tests tab ----------
async function openTests(parts) {
  const host = $("#tests-body"); if (!host) return;
  if (!TS.idx) { fill(host, el("p", { class: "muted" }, "Loading the tests…")); TS.idx = await api("/api/tests"); }
  if (parts[0]) TS.suite = parts[0];
  const S = TS.idx.suites.find((s) => s.id === TS.suite) || TS.idx.suites[0];
  TS.suite = S.id;
  TS.task = parts[1] ? decodeURIComponent(parts[1]) : (TS.task && S.tasks.some((t) => t.id === TS.task) ? TS.task : S.tasks.find((t) => t.outputs)?.id || S.tasks[0]?.id);
  drawTests();
}
function tsGo(suite, task) { location.hash = `#tests/${suite}/${encodeURIComponent(task)}`; }
async function drawTests() {
  const host = $("#tests-body");
  const S = TS.idx.suites.find((s) => s.id === TS.suite);
  const q = TS.q.toLowerCase();
  const tasks = S.tasks.filter((t) => !q || `${t.id} ${t.title} ${t.group}`.toLowerCase().includes(q));
  const groups = [...new Set(tasks.map((t) => t.group))];
  const list = el("div", { class: "ts-list", role: "listbox", "aria-label": "Test cases" },
    groups.flatMap((g) => [el("div", { class: "ts-g" }, g), ...tasks.filter((t) => t.group === g).map((t) =>
      el("button", { type: "button", role: "option", "aria-selected": String(t.id === TS.task), class: "ts-t" + (t.id === TS.task ? " on" : ""), onclick: () => tsGo(S.id, t.id) },
        el("b", {}, t.id), el("span", {}, t.title), el("small", {}, `${t.outputs} outputs`)))]));
  const detail = el("div", { class: "ts-detail", id: "ts-detail" }, el("p", { class: "muted" }, "Loading…"));
  const nCases = TS.idx.suites.reduce((x, s) => x + s.tasks.length, 0), nOut = TS.idx.suites.reduce((x, s) => x + s.tasks.reduce((y, t) => y + t.outputs, 0), 0);
  fill(host,
    el("header", { class: "ts-hero" },
      el("div", {}, el("span", { class: "ts-kicker" }, "Test library"), el("h2", { class: "ts-title" }, "Tests"),
        el("p", { class: "ts-lede" }, "Every test case, its expected answer, and each model's actual output, with the model and provider that really answered.")),
      el("div", { class: "ts-stats" }, [[nCases, "test cases"], [nOut, "model answers"], [TS.idx.suites.length, "test groups"]].map(([n, t]) =>
        el("div", {}, el("b", {}, Number(n).toLocaleString("en-US")), el("span", {}, t))))),
    el("div", { class: "ts-suites", role: "tablist", "aria-label": "Test groups" }, TS.idx.suites.map((s) => el("button", { type: "button", role: "tab", "aria-selected": String(s.id === S.id),
      class: "ts-tab" + (s.id === S.id ? " on" : ""), onclick: () => { TS.task = null; TS.model = ""; location.hash = `#tests/${s.id}`; } },
      s.name, el("small", {}, String(s.tasks.length))))),
    el("p", { class: "ts-about" }, S.about),
    el("div", { class: "ts-grid" },
      el("div", { class: "ts-side" }, el("input", { class: "input", type: "search", placeholder: "Search tests", value: TS.q,
        oninput: (e) => { TS.q = e.target.value; const pos = e.target.selectionStart; drawTests().then(() => { const i = $(".ts-side input"); i.focus(); i.setSelectionRange(pos, pos); }); } }), list),
      detail));
  if (!TS.task) return;
  const key = `${S.id}/${TS.task}`;
  const D = TS.cache.get(key) || await api(`/api/tests/${S.id}/${encodeURIComponent(TS.task)}`);
  TS.cache.set(key, D);
  drawTestDetail(D);
}
function drawTestDetail(D) {
  const box = $("#ts-detail"); if (!box) return;
  if (D.error) return fill(box, el("p", { class: "fail" }, D.error));
  const T = D.task, runs = D.runs || [];
  const models = [...new Set(runs.map((r) => r.model))];
  const best = (m) => Math.max(...runs.filter((r) => r.model === m).map((r) => r.score ?? -1));
  models.sort((a, b) => best(b) - best(a) || a.localeCompare(b));
  if (TS.model && !models.includes(TS.model)) TS.model = "";
  const shown = runs.filter((r) => !TS.model || r.model === TS.model).sort((a, b) => models.indexOf(a.model) - models.indexOf(b.model) || a.run - b.run);
  const pct = (s) => s == null ? "—" : `${Math.round(100 * s)}%`;
  const scoreCls = (s) => s == null ? "" : s >= 0.8 ? "ok" : s >= 0.5 ? "mid" : "bad";
  const ident = (r) => {
    const sameId = r.answered ? r.answered.split("-20")[0] === r.model.split(":")[0] || r.answered.startsWith(r.model.split(":")[0]) : null;
    return el("span", { class: "ts-id " + (r.answered == null ? "na" : sameId ? "ok" : "bad"), title: "The model name OpenRouter returned with the answer" },
      r.answered == null ? "answering model not recorded" : sameId ? `✓ answered by ${r.answered}` : `✗ answered by ${r.answered}`,
      r.provider ? ` · via ${r.provider}` : " · provider not recorded");
  };
  const body = (r) => {
    if (D.suite === "decision") {
      const A = r.answers || {}, K = r.key || {};
      const row = (q, label) => { const a = A[q] || {}; const v = q === "guard" ? (a.answer === true ? "yes" : a.answer === false ? "no" : "—") : a.answer ?? "—";
        const k = q === "guard" ? (K.guard ? "yes" : "no") : K[q]; const right = String(v) === String(k);
        return el("tr", {}, el("th", {}, label), el("td", { class: right ? "ok" : "bad" }, `${v} ${right ? "✓" : "✗"}`), el("td", {}, String(k ?? "—")),
          el("td", {}, q === "guard" ? (a.p_true != null ? `p(yes) ${a.p_true}` : "—") : a.confidence != null ? `${Math.round(100 * a.confidence)}%` : "—")); };
      return [el("div", { class: "small muted" }, "Structured choice (what the model returned). Decision models give no explanation text; nothing here is written by another model."),
        el("table", { class: "ts-ans" }, el("thead", {}, el("tr", {}, ["Question", "Answer", "Right answer (this run)", "Confidence"].map((h) => el("th", {}, h)))),
          el("tbody", {}, row("design", "Design"), row("risk", "Main risk"), row("guard", "Hard-limit check"))),
        r.error ? el("div", { class: "fail small" }, r.error) : null];
    }
    if (D.suite === "frontend") return feRunBody(D, r);
    const out = [];
    if (D.suite === "planning" && r.checks?.length) out.push(el("ul", { class: "ts-checks" }, T.expected.map((c, i) => el("li", { class: r.checks[i] === 1 ? "ok" : r.checks[i] === 0 ? "bad" : "mid" },
      r.checks[i] === 1 ? "✓ " : r.checks[i] === 0 ? "✗ " : "½ ", c))), ...(r.judges || []).map((j) => el("p", { class: "small" }, el("b", {}, short(j.judge) + ": "), j.note || "")));
    if (D.suite === "usecases" && r.checks?.length) out.push(el("div", { class: "small muted" }, `Checks passed: ${r.checks.filter(Boolean).length} of ${r.checks.length}`,
      el("span", { class: "ts-dots" }, r.checks.map((c, i) => el("i", { class: c ? "ok" : "bad", title: T.expected[i] })))));
    out.push(el("pre", { class: "ts-out" }, r.output || (r.status === "ok" ? "(empty answer)" : `(no output: ${r.status})`)));
    return out;
  };
  fill(box,
    el("div", { class: "ts-head" }, el("span", { class: "small muted" }, `${T.group}${T.tier ? ` · tier ${T.tier}` : ""} · ${T.id}`), el("h3", {}, T.title),
      el("a", { class: "small", href: `#tests/${D.suite}/${encodeURIComponent(T.id)}`, onclick: async (e) => { e.preventDefault(); try { await navigator.clipboard.writeText(location.href); e.target.textContent = "Link copied"; } catch {} } }, "Copy link to this test")),
    el("details", { class: "ts-prompt", open: true }, el("summary", {}, D.suite === "planning" ? "Brief given to every model" : "Prompt given to every model"), el("pre", {}, T.prompt),
      T.options ? el("div", { class: "ts-opts" }, Object.entries(T.options).map(([q, o]) => el("div", {}, el("b", {}, q === "guard" ? "Hard-limit question" : q === "design" ? "Design options" : "Risk options"),
        typeof o === "string" ? el("p", {}, o) : el("ul", {}, Object.entries(o).map(([k, v]) => el("li", {}, el("b", {}, k + ": "), v)))))) : null,
      T.file ? el("div", { class: "ts-file" }, /\.(png|jpg)$/.test(T.file) ? el("img", { src: `/vision-img/${T.file}`, alt: "Test file", loading: "lazy" })
        : /\.wav$/.test(T.file) ? el("audio", { controls: true, src: `/vision-img/${T.file}` }) : /\.mp4$/.test(T.file) ? el("video", { controls: true, src: `/vision-img/${T.file}` })
        : el("a", { href: `/vision-img/${T.file}`, target: "_blank" }, `Open ${T.file}`)) : null),
    el("details", { class: "ts-exp" }, el("summary", {}, D.suite === "planning" ? "Checklist and hard limits" : D.suite === "frontend" ? "Checklist the judges use" : "Expected answer (scored by code)"),
      el("ul", {}, (T.expected || []).map((x) => el("li", {}, el("code", {}, x)))), T.constraints ? el("ul", {}, T.constraints.map((c) => el("li", {}, el("b", {}, "Hard limit: "), c))) : null,
      T.note ? el("p", { class: "small muted" }, T.note) : null),
    el("div", { class: "ts-filter" }, el("label", { class: "small", for: "ts-model" }, "Model "),
      el("select", { id: "ts-model", class: "input", onchange: (e) => { TS.model = e.target.value; drawTestDetail(D); } },
        el("option", { value: "" }, `All ${models.length} models (${runs.length} outputs)`), models.map((m) => el("option", { value: m, selected: m === TS.model }, m)))),
    shown.length ? shown.map((r, i) => el("details", { class: "ts-run", open: i < 2 || !!TS.model },
      el("summary", {}, el("b", {}, short(r.model)), el("span", { class: "small muted" }, ` run ${r.run}`),
        el("span", { class: "ts-score " + scoreCls(r.score) }, pct(r.score)), ident(r),
        el("span", { class: "small muted" }, `${r.cost != null ? money(r.cost, 4) : ""}${r.secs != null ? ` · ${r.secs}s` : ""}${r.time ? ` · ${r.time.slice(0, 10)}` : ""}`)),
      body(r))) : el("p", { class: "muted" }, "No model has run this test yet."));
}

// Planning & architecture selected: the board becomes the planning ranking only (no paid-model rows underneath)
function bpMode(o) {
  const on = bbJob === "BIGPLAN", board = $("#board"); if (!board) return;
  board.classList.toggle("bp-mode", on);
  $("#board .board-title").textContent = on ? "Planning & architecture: models ranked" : "Benchmark board: the models we pay for";
  if (on) {
    $("#race-note").textContent = "Ranked by plans passed, then checklist score, then cost. Click any square to read the plan itself.";
    fill($("#bb-tools"), el("a", { class: "bb-tool", href: "#tests/planning/P01" }, "Read every plan →"),
      el("button", { type: "button", class: "bb-tool job", onclick: () => { bbJob = null; drawBenchBoard(o); } }, "Planning & architecture ✕"));
  }
}

// ---------- use-case ranking sheet: grows out of the tile, shrinks back into it ----------
function ucSheet(lane, tile) {
  document.querySelector(".ucs-back")?.remove();
  const o = state.overview, fe = lane === "FRONTEND", big = lane === "BIGPLAN" || fe;
  const L = big ? null : (o.lanes || []).find((l) => l.lane === lane);
  const spend = new Map(state.models.filter((m) => m.usage).map((m) => [m.id, m.usage.usd]));
  const body = el("div", { class: "ucs-body" });
  if (lane === "FRONTEND") feSheetBody(body);
  else if (big) { body.append(bpVerdict()); drawBigPlan(body); }
  else {
    const ms = [...L.models].filter((m) => !m.reference).sort((a, b) => (b.passed - a.passed) || (a.usd_per_task - b.usd_per_task));
    const pass = ms.filter((m) => m.passed), maxC = Math.max(...pass.map((m) => m.usd_per_task), 1e-9);
    const row = (m, i) => el("button", { type: "button", class: "ucs-r" + (m.passed ? "" : " fail") + (i === 0 && m.passed ? " lead" : ""), style: `--i:${Math.min(i, 14)}`,
        onclick: () => { state.models.find((x) => x.id === m.model) && openModel(m.model); } },
      el("span", { class: "ucs-n" }, !m.passed ? "—" : i === 0 ? "★" : String(i + 1)),
      el("span", { class: "ucs-m" }, el("b", {}, short(m.model)), el("small", {}, m.model.split("/")[0] + (spend.get(m.model) >= 0.01 ? ` · we spend ${money(spend.get(m.model), 2)}/mo` : ""))),
      el("span", { class: "pips big", title: m.passed ? "Passed levels 1, 2 and 3" : `Failed level ${m.failed.join(", ")}` }, [1, 2, 3].map((n) => el("i", { class: m.failed.map(String).includes(String(n)) ? "x" : "" }))),
      el("span", { class: "ucs-bar" }, m.passed ? el("i", { style: `--w:${Math.max(6, 100 * Math.log10(1 + 50000 * m.usd_per_task) / Math.log10(1 + 50000 * maxC))}%` }) : null),
      el("span", { class: "ucs-c" }, `${money(1000 * m.usd_per_task, 3)}`, el("small", {}, "/1k")));
    fill(body,
      el("p", { class: "small muted ucs-about" }, L.about),
      el("div", { class: "ucs-cols small", "aria-hidden": "true" }, el("span", {}, "#"), el("span", {}, "Model"), el("span", {}, "Levels"), el("span", {}, "Cost"), el("span", {}, "per 1,000 tasks")),
      el("div", { class: "ucs-list" }, ms.map(row)),
      el("p", { class: "small muted" }, `${pass.length} of ${ms.length} models pass all 3 levels. Ranked: passes first, then cheapest. Click a model for details.`));
  }
  const panel = el("div", { class: "ucs", role: "dialog", "aria-modal": "true", "aria-label": fe ? "Frontend design ranking" : big ? "Planning & architecture ranking" : `${L.label} ranking` },
    el("div", { class: "ucs-head" },
      el("div", {}, el("span", { class: "uc-grp" }, fe ? "Engineering · Design" : big ? "Leadership · HR · Managers" : (UC_GROUP[lane] || "Use case")), el("h2", {}, fe ? "Frontend design" : big ? "Planning & architecture" : L.label)),
      el("div", { class: "ucs-tools" },
        el("a", { class: "bb-tool", href: fe ? "#tests/frontend/F1" : big ? "#tests/planning/P01" : `#tests/usecases/${(TS.idx?.suites[0].tasks.find((t) => t.group === L.label) || {}).id || ""}`, onclick: () => close(true) }, fe ? "See every page →" : big ? "Read every plan →" : "See the tests →"),
        el("button", { type: "button", class: "ucs-x", "aria-label": "Close", onclick: () => leaveSheet() }, "✕"))),
    body);
  const back = el("div", { class: "ucs-back", "data-lane": lane, onclick: (e) => { if (e.target === back) leaveSheet(); } }, panel);
  document.body.append(back);
  document.documentElement.classList.add("ucs-open");
  // FLIP: start at the tile's box, animate to the panel's own box
  const from = tile.getBoundingClientRect(), to = panel.getBoundingClientRect();
  const inv = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!still) {
    panel.animate([{ transform: inv, opacity: .4, borderRadius: "18px" }, { transform: "none", opacity: 1 }], { duration: 520, easing: "cubic-bezier(.2,.9,.2,1)" });
    back.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: "ease-out" });
    tile.animate([{ opacity: 1 }, { opacity: .25 }], { duration: 200, fill: "forwards" });
  }
  panel.querySelector(".ucs-x").focus({ preventScroll: true });
  const esc = (e) => { if (e.key === "Escape") leaveSheet(); };
  ucSheet.closeCurrent = (nav) => close(nav);
  addEventListener("keydown", esc);
  let closing = false;
  function close(nav) {
    if (closing) return; closing = true;
    removeEventListener("keydown", esc);
    const done = () => { back.remove(); document.documentElement.classList.remove("ucs-open"); tile.getAnimations().forEach((a) => a.cancel()); if (!nav) tile.focus({ preventScroll: true }); };
    if (still || nav) return done();
    const f = tile.getBoundingClientRect(), t = panel.getBoundingClientRect();
    panel.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${f.left - t.left}px, ${f.top - t.top}px) scale(${f.width / t.width}, ${f.height / t.height})`, opacity: 0 }],
      { duration: 360, easing: "cubic-bezier(.4,0,.6,1)", fill: "forwards" });
    back.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 360, fill: "forwards" }).onfinish = done;
  }
}

// ---------- Leaderboard (its own section; use-case tiles never change it) ----------
var LB = { view: "usage", all: false, cat: {} };
function lbAuthor(id) { return id.split("/")[0]; }
function lbWeeks(n) {
  const U = state.overview?.usage || {}, models = (state.usageModels || {});
  const day = (s) => new Date(s + "T00:00:00Z");
  const monday = (d) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
  const end = (U.daily || []).map((d) => d.date).sort().pop() || new Date().toISOString().slice(0, 10);
  const weeks = [];
  for (let i = n - 1; i >= 0; i--) { const d = day(monday(day(end))); d.setUTCDate(d.getUTCDate() - 7 * i); weeks.push(d.toISOString().slice(0, 10)); }
  const per = {};
  for (const [id, m] of Object.entries(models)) for (const [d, usd] of Object.entries(m.by_day || {})) {
    const w = monday(day(d)); if (!weeks.includes(w)) continue;
    (per[id] ||= {})[w] = (per[id][w] || 0) + usd;
  }
  return { weeks, per, end };
}
function lbChange(a, b) { if (!b) return a ? { t: "new", c: "up" } : null; const p = Math.round(100 * (a - b) / b); return { t: `${p > 0 ? "▲" : p < 0 ? "▼" : ""} ${Math.abs(p)}%`, c: p > 0 ? "up" : p < 0 ? "down" : "" }; }

async function drawLB() {
  const host = $("#lb"); if (!host || !state.overview) return;
  if (!state.usageModels) { try { state.usageModels = (await api("/api/usage/models")) || {}; } catch { state.usageModels = {}; } }
  const o = state.overview, lanes = (o.lanes || []).filter((l) => l.lane !== "DESIGN");
  const stack = new Map((o.stack?.rows || []).map((r) => [r.model, r]));
  const SER = 7;
  // ----- rows per view
  let rows = [], chart = null, caption = "", unit = "";
  if (LB.view === "usage") {
    const W = lbWeeks(6), um = state.usageModels;
    const ids = Object.keys(um).filter((id) => (um[id].usd || 0) >= 0.01).sort((a, b) => um[b].usd - um[a].usd);
    const last7 = (id, off) => { const t = new Date(W.end + "T00:00:00Z"); let s = 0; for (let i = 0; i < 7; i++) { const d = new Date(t); d.setUTCDate(t.getUTCDate() - i - off); s += um[id].by_day?.[d.toISOString().slice(0, 10)] || 0; } return s; };
    rows = ids.map((id, i) => { const st = stack.get(id) || {};
      return { id, val: money(um[id].usd, um[id].usd < 10 ? 2 : 0), sub: `${(um[id].requests || 0).toLocaleString()} requests`, chg: lbChange(last7(id, 0), last7(id, 7)), series: i < SER ? i : null,
        chip: st.verdict === "switch" && st.cheaper ? ["switch", `Switch → ${short(st.cheaper.model)} · save ${money(st.cheaper.save_month, 0)}/mo`] : st.verdict === "keep" ? ["keep", "Keep"] : st.benchmarked === false ? ["test", "Not tested"] : null }; });
    chart = { W, ids: ids.slice(0, SER), um };
    caption = "What Champions Group spent on each model, by week. Change compares the last 7 days with the 7 before.";
    unit = "Spend, 30 days";
  } else if (LB.view === "tests") {
    const res = new Map();
    lanes.forEach((L) => L.models.forEach((m) => { if (!m.reference) (res.get(m.model) || res.set(m.model, {}).get(m.model))[L.lane] = m; }));
    const opus = lanes[0]?.opus_usd_per_task;
    rows = [...res.entries()].map(([id, x]) => { const ms = Object.values(x), pass = ms.filter((m) => m.passed).length;
      const c = ms.filter((m) => m.usd_per_task > 0).reduce((a, m, _, A) => a + 1000 * m.usd_per_task / A.length, 0);
      return { id, pass, c, val: `${pass}/${lanes.length}`, sub: `${money(c, 3)} per 1,000 tasks`, chg: null,
        chip: opus && c ? ["test", `${Math.max(1, Math.round(1000 * opus / c))}× cheaper than Opus`] : null }; })
      .sort((a, b) => b.pass - a.pass || a.c - b.c);
    caption = `Every model we have tested on our ${lanes.length} real jobs. Most jobs passed first, then cheapest per task.`;
    unit = "Use cases passed";
  } else {
    const ours = new Set(Object.keys(state.usageModels || {}));
    const wr = o.stack?.world || [];
    const n = (s) => { const m = String(s).match(/([\d.]+)\s*([KMBT]?)/i); return m ? +m[1] * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2].toUpperCase()] || 1) : 0; };
    const max = Math.max(...wr.map((r) => n(r.requests)), 1);
    rows = wr.map((r) => ({ id: r.model, name: r.name, val: `${r.requests} tokens`, bar: n(r.requests) / max,
      chg: r.change ? { t: `${r.change.startsWith("-") ? "▼" : "▲"} ${r.change.replace(/^[+-]/, "")}`, c: r.change.startsWith("-") ? "down" : "up" } : null,
      chip: ours.has(r.model) ? ["keep", "We use it"] : null }));
    caption = `What the whole world runs on OpenRouter, week of ${o.stack?.world_week || "this week"}. Tokens per week; change is week over week.`;
    unit = "Tokens / week";
  }
  // ----- chart (stacked weekly bars)
  const chartEl = () => {
    if (!chart) return null;
    const { W, ids, um } = chart;
    const tot = W.weeks.map((w) => Object.values(W.per).reduce((a, p) => a + (p[w] || 0), 0));
    const max = Math.max(...tot, 1e-9), step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => max / s <= 4) || 100, top = Math.ceil(max / step) * step;
    const tip = el("div", { class: "lbx-tip", hidden: true });
    const cols = W.weeks.map((w, wi) => {
      const parts = ids.map((id, i) => ({ id, i, v: W.per[id]?.[w] || 0 }));
      const other = tot[wi] - parts.reduce((a, p) => a + p.v, 0);
      const segs = [...parts, { id: "Other", i: "o", v: Math.max(0, other) }].filter((p) => p.v > 0);
      const lbl = new Date(w + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
      return el("div", { class: "lbx-col", tabindex: 0, "aria-label": `Week of ${lbl}: ${money(tot[wi], 2)}`,
        onpointerenter: (e) => { fill(tip, el("b", {}, `Week of ${lbl}${wi === W.weeks.length - 1 ? " (so far)" : ""}`), el("div", { class: "lbx-tt" }, money(tot[wi], 2)),
            segs.slice().reverse().map((p) => el("div", { class: "lbx-tr" }, el("i", { class: "sw", style: `--c:var(--s${p.i})` }), el("span", {}, p.id === "Other" ? "Other models" : short(p.id)), el("b", {}, money(p.v, 2)))));
          tip.hidden = false; const b = e.currentTarget.parentElement.getBoundingClientRect(), r = e.currentTarget.getBoundingClientRect();
          tip.style.left = `${Math.min(r.left - b.left + r.width + 8, b.width - 230)}px`; },
        onfocus: (e) => e.currentTarget.dispatchEvent(new PointerEvent("pointerenter")), onpointerleave: () => { tip.hidden = true; }, onblur: () => { tip.hidden = true; } },
        el("div", { class: "lbx-stack", style: `--h:${100 * tot[wi] / top}%` }, segs.map((p) => el("i", { style: `--c:var(--s${p.i});flex-grow:${p.v}` }))),
        el("small", {}, lbl));
    });
    return el("div", { class: "lbx-chart" },
      el("div", { class: "lbx-legend small" }, ids.map((id, i) => el("span", {}, el("i", { class: "sw", style: `--c:var(--s${i})` }), short(id))), el("span", {}, el("i", { class: "sw", style: "--c:var(--so)" }), "Other")),
      el("div", { class: "lbx-plot" },
        el("div", { class: "lbx-grid", "aria-hidden": "true" }, [4, 3, 2, 1, 0].map((k) => el("span", { style: `--y:${k * step / top}` }, el("small", {}, money(k * step, 0))))),
        el("div", { class: "lbx-cols" }, cols), tip));
  };
  // ----- list
  const shown = LB.all ? rows : rows.slice(0, 10);
  const half = Math.ceil(shown.length / 2);
  const rowEl = (r, i) => el("button", { type: "button", class: "lbx-r", style: `--i:${i % 10}`, onclick: () => state.models.find((m) => m.id === r.id) && openModel(r.id) },
    el("span", { class: "lbx-n" }, `${i + 1}.`),
    r.series != null ? el("i", { class: "sw", style: `--c:var(--s${r.series})` }) : el("i", { class: "sw none" }),
    el("span", { class: "lbx-m" }, el("b", {}, r.name || short(r.id)), el("small", {}, "by ", el("u", {}, lbAuthor(r.id)), r.chip ? el("em", { class: "lbx-chip " + r.chip[0] }, r.chip[1]) : null)),
    el("span", { class: "lbx-v" }, el("b", {}, r.val), r.chg ? el("small", { class: "lbx-chg " + r.chg.c }, r.chg.t) : r.sub ? el("small", {}, r.sub) : null,
      r.bar != null ? el("span", { class: "lbx-bar" }, el("i", { style: `--w:${Math.max(3, 100 * r.bar)}%` })) : null));
  // ----- top models by category
  const cats = [...lanes.map((L) => ({ key: L.lane, title: L.label, sub: `${L.models.filter((m) => m.passed && !m.reference).length} of ${L.models.filter((m) => !m.reference).length} pass`,
      list: L.models.filter((m) => !m.reference).sort((a, b) => (b.passed - a.passed) || (a.usd_per_task - b.usd_per_task)).map((m) => ({ id: m.model, ok: m.passed, v: `${money(1000 * m.usd_per_task, 3)}/1k` })) }))];
  const BP = state.bigplan?.models?.filter((m) => m.graded);
  if (BP?.length) cats.push({ key: "BIGPLAN", title: "Planning & architecture", sub: `${BP.filter((m) => m.passed === m.tasks).length} of ${BP.length} pass all plans`,
    list: BP.map((m) => ({ id: m.model, ok: m.passed === m.tasks, v: `${m.passed}/${m.tasks} plans` })) });
  const catEl = (C) => { const open = LB.cat[C.key];
    return el("div", { class: "lbx-cat" }, el("div", { class: "lbx-cat-h" }, el("b", {}, C.title), el("small", {}, C.sub)),
      el("ol", {}, (open ? C.list : C.list.slice(0, 5)).map((x, i) => el("li", { class: x.ok ? "" : "fail" }, el("span", { class: "lbx-n" }, `${i + 1}`),
        el("span", { class: "lbx-m" }, el("b", {}, short(x.id)), el("small", {}, "by " + lbAuthor(x.id))), el("span", { class: "lbx-cv" }, x.ok ? x.v : "fails")))),
      C.list.length > 5 ? el("button", { type: "button", class: "lbx-more", onclick: () => { LB.cat[C.key] = !open; drawLB(); } }, open ? "Show less" : `Show all ${C.list.length}`) : null); };
  const views = [["usage", "Our usage"], ["tests", "Our tests"], ["world", "World"]];
  fill(host,
    el("div", { class: "lbx-head" },
      el("div", {}, el("p", { class: "tb-eyebrow" }, "LEADERBOARD"), el("h2", { id: "lbx-title" }, "Model rankings"), el("p", { class: "small muted" }, caption)),
      el("div", { class: "lbx-seg", role: "tablist", "aria-label": "Rank by" }, views.map(([k, t]) => el("button", { type: "button", role: "tab", "aria-selected": String(LB.view === k), class: LB.view === k ? "on" : "",
        onclick: () => { LB.view = k; LB.all = false; drawLB(); } }, t)))),
    chartEl(),
    el("div", { class: "lbx-listh small" }, el("span", {}, LB.view === "usage" ? "Models we pay for, biggest spend first" : LB.view === "tests" ? "Tested models, best first" : "World top models"), el("span", {}, unit)),
    el("div", { class: "lbx-list" }, el("div", {}, shown.slice(0, half).map((r, i) => rowEl(r, i))), el("div", {}, shown.slice(half).map((r, i) => rowEl(r, i + half)))),
    rows.length > 10 ? el("button", { type: "button", class: "lbx-more big", onclick: () => { LB.all = !LB.all; drawLB(); } }, LB.all ? "Show less" : `Show all ${rows.length}`) : null);
}

// ---------- Frontend design (pages built from our skills) ----------
async function loadFrontend() {
  state.frontend = await api("/api/frontend").catch(() => null);
  const g = $("#uc-grid"); const old = g?.querySelector(".uc-fe"); if (old) old.replaceWith(feCard());
  const sh = $(".ucs-body .fe-sheet"); if (sh) feSheetBody(sh.parentElement);
  clearTimeout(loadFrontend.t); if (state.frontend?.running) loadFrontend.t = setTimeout(loadFrontend, 20000);
}
function feRows() { return (state.frontend?.models || []).filter((m) => m.graded); }
function feCard() {
  const F = state.frontend, R = feRows(), P = F?.progress || {};
  const head = [el("span", { class: "uc-art", "aria-hidden": "true", style: "--h:200" }), el("span", { class: "uc-grp" }, "Engineering · Design"), el("strong", { class: "uc-t" }, "Frontend design")];
  const click = () => openSheet("FRONTEND");
  if (!R.length || F?.running) return el("button", { type: "button", class: "uc uc-big uc-fe", onclick: click }, ...head,
    el("span", { class: "uc-a" }, "Pages built with our own frontend-design and brand skills: LakeB2B, Lakestream and the ESS portal (React). We use Gemini 3.5 Flash and DeepSeek V4.1 Flash today."),
    el("span", { class: "uc-pass" }, el("span", { class: "uc-meter" }, el("i", { style: `--w:${P.pages_total ? 100 * P.pages_done / P.pages_total : 0}%` })),
      F?.running ? `Testing now · ${P.pages_done || 0} of ${P.pages_total || "?"} pages built · $${(P.spent || 0).toFixed(2)} spent` : "Not benchmarked yet"),
    el("span", { class: "uc-go" }, "See the line-up →"));
  const best = R[0], maxP = Math.max(...R.slice(0, 4).map((m) => m.usd_per_page || 0), 1e-9);
  const cur = R.filter((m) => m.current);
  return el("button", { type: "button", class: "uc uc-big uc-fe", onclick: click }, ...head,
    el("span", { class: "uc-pass" }, el("span", { class: "uc-meter" }, el("i", { style: `--w:${100 * best.passed / best.tasks}%` })),
      `${R.filter((m) => m.passed === m.tasks).length}/${R.length} models pass all ${best.tasks} pages`),
    el("span", { class: "uc-best small" }, "Best: ", el("b", {}, short(best.model)), ` · ${best.passed}/${best.tasks} pages · ${Math.round(100 * best.score)}% · ${money(best.usd_per_page, 3)} a page`),
    el("span", { class: "uc-top" }, R.slice(0, 4).map((m, j) => el("span", { class: "uc-r" }, el("em", {}, String(j + 1)), el("b", {}, short(m.model)),
      el("i", { style: `--w:${100 * (m.usd_per_page || 0) / maxP}%` }), el("small", {}, `${m.passed}/${m.tasks}`)))),
    cur.length ? el("span", { class: "uc-best small" }, "We use today: ", cur.map((m) => `${short(m.model)} #${R.indexOf(m) + 1} (${m.passed}/${m.tasks})`).join(" · ")) : null,
    el("span", { class: "uc-go" }, "See every page, ranked →"));
}
function feSheetBody(body) {
  const F = state.frontend, R = feRows(), P = F?.progress || {};
  if (!F) return fill(body, el("div", { class: "fe-sheet" }, el("p", { class: "muted" }, "Loading the frontend results…")));   // redrawn by loadFrontend
  const lineup = F?.lineup || [];
  if (R.length < Math.max(5, lineup.length / 2)) return fill(body, el("div", { class: "fe-sheet" },
    el("div", { class: "bv-wrap" }, el("div", { class: "bv budget" }, el("span", { class: "bv-k" }, F?.running ? "Testing now" : "Paused, not ranked yet"),
      el("b", { class: "bv-t" }, `${P.pages_done || 0} of ${P.pages_total || "?"} pages built · ${R.length} of ${lineup.length} models graded`),
      el("p", {}, F?.running ? "The ranking appears when the judges finish." : "The OpenRouter test key reached its weekly spending limit, so the bigger models and the judges were refused. Ranking a handful of models now would be misleading. It resumes where it stopped once the limit is raised."),
      el("p", {}, `Spent so far: $${(P.spent || 0).toFixed(2)}. Pages already built can be opened in Tests.`))),
    fePrelim(F)));
  const maxC = Math.max(...R.map((m) => m.usd_per_page || 0), 1e-9);
  const cell = (m, t) => { const x = m.per_task.find((p) => p.task === t.id) || {};
    const cls = x.passed ? "ok" : x.status === "graded" ? (x.score >= 0.65 ? "mid" : "bad") : "na";
    const tip = `${t.site}: ${t.title}\n` + (x.status === "graded" ? `${Math.round(100 * x.score)}% (judges ${Math.round(100 * x.checklist)}%, checks ${Math.round(100 * x.auto)}%)${x.missed?.length ? "\nMissed: " + x.missed.join("; ") : ""}` : x.status || "not run");
    return el("a", { class: "bp-c " + cls, title: tip + "\nClick to see the page", href: `#tests/frontend/${t.id}`, onclick: () => { TS.model = m.model; } }); };
  fill(body, el("div", { class: "fe-sheet" },
    el("p", { class: "small muted ucs-about" }, `Each model built the same ${F.tasks.length} pages from our frontend-design + brand skills: 2 LakeB2B, 2 Lakestream, 2 ESS portal screens in React. A page passes at 80%: two judges grade desktop and phone screenshots (60%), and code checks it renders, fits a phone, is accessible, uses the brand, is safe and its main button or form works (40%).`),
    el("div", { class: "ucs-cols small fe-cols", "aria-hidden": "true" }, el("span", {}, "#"), el("span", {}, "Model"), el("span", {}, F.tasks.map((t) => t.id).join(" · ")), el("span", {}, "Score"), el("span", {}, "Cost / page")),
    el("div", { class: "ucs-list" }, R.map((m, i) => el("div", { class: "ucs-r fe-r" + (i === 0 ? " lead" : "") + (m.current ? " cur" : ""), style: `--i:${Math.min(i, 14)}` },
      el("span", { class: "ucs-n" }, i === 0 ? "★" : String(i + 1)),
      el("span", { class: "ucs-m" }, el("b", {}, short(m.model)), el("small", {}, `${m.model.split("/")[0]}${m.current ? " · we use it today" : ""} · ${m.passed}/${m.tasks} pages pass`)),
      el("span", { class: "bp-cells" }, F.tasks.map((t) => cell(m, t))),
      el("span", { class: "ucs-c" }, m.score != null ? `${Math.round(100 * m.score)}%` : "—"),
      el("span", { class: "ucs-c" }, money(m.usd_per_page || 0, 3), el("small", {}, "/page"))))),
    el("p", { class: "small muted" }, `Judges: ${(F.judges || []).map(short).join(" and ")} (different labs). One run per model so far; the top few get 3 runs before any switch. Spent: $${F.spent}. ${F.note || ""}`)));
}
function feRunBody(D, r) {
  const x = r.fe || {};
  if (!x.has_shots) return [el("p", { class: "fail small" }, r.output || "No page.")];
  const base = `/fe/${x.slug}/${D.task.id}/`;
  const P = x.parts || {};
  const chk = (ok, label, why) => el("li", { class: ok === true || ok === 1 ? "ok" : ok === 0.5 ? "mid" : "bad" }, (ok === true || ok === 1 ? "✓ " : ok === 0.5 ? "½ " : "✗ ") + label + (why ? ` (${why})` : ""));
  return [
    el("div", { class: "fe-shots" },
      el("figure", {}, el("img", { src: base + "desk.jpg", alt: `Desktop screenshot of ${short(r.model)}'s page`, loading: "lazy" }), el("figcaption", { class: "small muted" }, "Desktop, 1440px")),
      el("figure", { class: "ph" }, el("img", { src: base + "phone.jpg", alt: `Phone screenshot of ${short(r.model)}'s page`, loading: "lazy" }), el("figcaption", { class: "small muted" }, "Phone, 390px")),
      x.has_after ? el("figure", {}, el("img", { src: base + "after.jpg", alt: "Screenshot after the main interaction", loading: "lazy" }), el("figcaption", { class: "small muted" }, "After the main click")) : null),
    el("div", { class: "fe-meta" },
      el("ul", { class: "ts-checks" },
        chk(P.renders, "Renders without script errors", x.errors?.length ? x.errors[0] : ""),
        chk(P.phone_fits, "Fits a phone with no sideways scroll", x.overflow ? `${x.overflow}px too wide` : ""),
        chk(P.accessible, "Accessibility (axe, WCAG A/AA)", x.axe != null ? `${x.axe} serious or critical issue${x.axe === 1 ? "" : "s"}` : ""),
        chk(P.brand, "Uses the brand colours"), chk(P.safe, "No unsafe code (innerHTML, eval…)"),
        chk(P.interaction, "Main interaction works", x.probe?.why)),
      x.missed?.length ? el("div", { class: "small" }, el("b", {}, "Judges say it missed: "), x.missed.join(" · ")) : el("div", { class: "small ok" }, "Judges: every checklist item met"),
      (x.notes || []).filter(Boolean).map((n) => el("p", { class: "small muted" }, n)),
      el("a", { class: "bb-tool", href: base + "page.html", target: "_blank", rel: "noopener" }, "Open the live page ↗"))];
}

// ---------- Data team picks: the best all-rounder, what the team really uses, and Deep's current comparison ----------
function drawVisPicks() {
  const C = state.visCtx; if (!C || !$("#vis-picks")) return;
  const { ms, allRound, times, used, v } = C;
  const D = state.datateam || { live: [], manual: [] };
  const find = (id) => ms.find((m) => m.model === id) || ms.find((m) => m.model.split(":")[0] === id.split(":")[0]);
  const passN = (m) => VIS_TYPES.filter(({ k }) => m.T[k]?.passed).length;
  const SHORT = { docs: "Docs", screens: "Screens", pdf: "PDF", audio: "Calls", video: "Video", photos: "Photos", sheets: "Sheets" };
  const chips = (m) => el("div", { class: "vq-chips", role: "list", "aria-label": "Kinds of data" }, VIS_TYPES.map(({ k, label }, i) => {
    const t = m?.T[k], st = !m ? "na" : !t ? "cant" : t.passed ? "ok" : "bad";
    return el("span", { class: "vq-c " + st, role: "listitem", style: `--i:${i}`, title: `${label}: ${!m ? "not tested" : !t ? "can't take this kind of file" : t.passed ? "passed every level" : "made mistakes"}` },
      el("b", { "aria-hidden": "true" }, st === "ok" ? "✓" : st === "bad" ? "✗" : "–"), SHORT[k]); }));
  const price = (m) => m ? el("div", { class: "vq-price" }, el("b", {}, money(m.usd_per_1k, 2)), el("span", {}, "per 1,000 files")) : el("div", { class: "vq-price" }, el("b", {}, "—"), el("span", {}, "not tested yet"));
  const tile = (cls, kicker, title, sub, body, foot) => el("article", { class: "vq " + cls },
    el("header", {}, el("span", { class: "vq-k" }, kicker), el("h3", { class: "vq-t" }, title), sub ? el("p", { class: "vq-sub" }, sub) : null),
    el("div", { class: "vq-body" }, body), el("footer", { class: "vq-foot" }, foot));
  const day = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });

  // 1) best all-rounder
  const H = v.pick_history || [], cur = H[0];
  const t1 = tile("win", `Best for all ${VIS_TYPES.length} kinds of data`, allRound ? short(allRound.model) : "None yet",
    allRound ? (used.has(allRound.model) ? "✓ The team already pays for it" : "Not used by the team yet") : "No model passes every kind yet",
    [chips(allRound), price(allRound)],
    cur ? (cur.was ? `New pick since ${day(cur.at)} · replaced ${short(cur.was)}` : `Pick since ${day(cur.at)} · updates itself when a cheaper model passes everything`) : "");

  // 2) what the data team uses
  const items = [...(D.live || []).map((x) => ({ ...x, src: "key" })), ...(D.manual || []).filter((x) => !(D.live || []).some((l) => l.model === x.model)).map((x) => ({ ...x, src: "manual" }))];
  const main = items[0], M = main && find(main.model);
  const old = main?.src === "manual" && (Date.now() - new Date(main.confirmed)) / 864e5 > 30;
  const sub2 = !main ? "Not set yet" : main.src === "key" ? `via OpenRouter · ${money(main.usd || 0, 2)} in 30 days` : `via ${main.via || "outside OpenRouter"} · confirmed ${day(main.confirmed)}${old ? " · re-check" : ""}`;
  const better = allRound && M && allRound.model !== M.model;
  const t2 = tile("chat" + (old ? " stale" : ""), "What the data team uses today", main ? short(main.model) : "Not set", sub2,
    [chips(M), price(M), items.length > 1 ? el("p", { class: "vq-more" }, `+ ${items.slice(1).map((x) => short(x.model)).join(", ")}`) : null],
    [better ? el("span", { class: "vq-verdict" }, `Switch → ${short(allRound.model)}: ${VIS_TYPES.length - passN(M)} more kinds, ${times(M.usd_per_1k, allRound.usd_per_1k)} ${M.usd_per_1k > allRound.usd_per_1k ? "cheaper" : "pricier"}`) : el("span", {}, M ? "Already the best pick" : "Not tested on our files yet"),
      el("button", { type: "button", class: "vq-edit", onclick: dtEdit, title: D.keys?.length ? `Tracked from keys: ${D.keys.join(", ")}` : "No OpenRouter key is marked as the data team's yet" }, "Update")]);

  // 3) Deep's latest comparison (follows his watchlist)
  const W = (state.overview?.watch?.watch || []).filter((w) => w.b).sort((a, b) => String(b.added).localeCompare(String(a.added)));
  const isMM = (c) => (c?.input || []).some((x) => x === "audio" || x === "video");
  const w = W.find((x) => isMM(x.a) || isMM(x.b) || find(x.model)) || W[0];
  let t3 = null;
  if (w) {
    const A = find(w.model), B = find(w.compare);
    const nm = (c, id) => (c?.name || short(id)).replace(/^(Google|Anthropic|OpenAI):\s*/, "");
    const win = A && B ? (passN(A) !== passN(B) ? (passN(A) > passN(B) ? A : B) : (A.usd_per_1k <= B.usd_per_1k ? A : B)) : null;
    const side = (m, id, c) => el("div", { class: "vq-side" + (m && m === win ? " won" : "") },
      el("b", { class: "vq-sn" }, m && m === win ? "★ " : "", nm(c, id)), chips(m), price(m));
    const cheaper = allRound && win && ![w.model, w.compare].includes(allRound.model);
    t3 = tile("neon", `${w.by || "Deep"}'s question · ${day(w.added)}`, "New tech vs new tech", null,
      el("div", { class: "vq-vs" }, side(A, w.model, w.a), el("span", { class: "vq-x", "aria-hidden": "true" }, "vs"), side(B, w.compare, w.b)),
      [cheaper ? el("span", { class: "vq-verdict" }, `${short(allRound.model)} does it for ${times(win.usd_per_1k, allRound.usd_per_1k)} less`) : el("span", {}, W.length > 1 ? `${W.length - 1} earlier comparisons` : ""),
        w.source_url ? el("a", { class: "vq-edit", href: w.source_url, target: "_blank", rel: "noopener" }, "Outside view ↗") : null]);
  }
  fill($("#vis-picks"), t1, t2, t3);
}
function dtEdit() {
  const D = state.datateam || { keys: [], manual: [], key_names: [] };
  const man = (D.manual || []).map((m) => ({ ...m }));
  const all = (state.models || []).map((m) => m.id).sort();
  const dlg = el("dialog", { class: "vis-dlg dt-dlg", "aria-label": "What the data team uses" });
  const draw = () => fill(dlg,
    el("div", { class: "vis-dlg-head" }, el("h3", {}, "What does the data team use today?"), el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => dlg.close() }, "Close")),
    el("fieldset", { class: "dt-keys" }, el("legend", {}, "Their OpenRouter keys (tracked automatically: models, spend, last used)"),
      (D.key_names || []).map((k) => el("label", {}, el("input", { type: "checkbox", value: k, checked: D.keys.includes(k) }), " ", k))),
    el("fieldset", {}, el("legend", {}, "Tools they use outside OpenRouter (a person confirms these)"),
      man.map((m, i) => el("div", { class: "dt-row" },
        el("select", { class: "input", "aria-label": "Model", onchange: (e) => { m.model = e.target.value; } }, [...new Set([m.model, ...all])].map((id) => el("option", { value: id, selected: id === m.model }, id))),
        el("input", { class: "input", value: m.via || "", placeholder: "Used through (e.g. ChatGPT)", "aria-label": "Used through", oninput: (e) => { m.via = e.target.value; } }),
        el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => { man.splice(i, 1); draw(); } }, "Remove"))),
      el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => { man.push({ model: all[0], via: "" }); draw(); } }, "+ Add a tool")),
    el("label", { class: "small" }, "Your name ", el("input", { class: "input", id: "dt-by", value: $("#n-by")?.value || "" })),
    el("div", { class: "links" }, el("button", { type: "button", class: "btn", onclick: async () => {
      const keys = [...dlg.querySelectorAll(".dt-keys input:checked")].map((x) => x.value);
      const by = dlg.querySelector("#dt-by").value;
      state.datateam = await api("/api/datateam", { keys, by, manual: man.map((m) => ({ ...m, confirmed: new Date().toISOString().slice(0, 10), by })) });
      dlg.close(); drawVisPicks(); } }, "Save and mark as confirmed today")));
  draw();
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}

// ---------- Planning: the answer first (which model, a cheaper option, best per area), the table second ----------
function bpVerdict() {
  const B = state.bigplan || {}, R = (B.models || []).filter((m) => m.graded);
  if (!R.length) return el("div");
  const titles = B.task_titles || {}, areas = B.task_areas || {};
  const same = (a, b) => a.passed === b.passed && a.score === b.score;
  const top = R.filter((m) => same(m, R[0])).sort((a, b) => a.usd_per_plan - b.usd_per_plan);
  const use = top[0], also = top.slice(1);
  const budget = R.filter((m) => !top.includes(m) && m.passed >= m.tasks - 1 && m.usd_per_plan < use.usd_per_plan).sort((a, b) => a.usd_per_plan - b.usd_per_plan)[0];
  const weak = R.filter((m) => m.passed < m.tasks / 2);
  const miss = (m) => (m.per_task || []).filter((t) => !t.passed).map((t) => `${titles[t.task] || t.task}${t.broken?.length ? " (broke a hard limit)" : ""}`);
  // best per area: highest average checklist on that area's plans, all of them passed; ties go to the cheaper model
  const byArea = [...new Set(Object.values(areas))].filter(Boolean).map((a) => {
    const ids = Object.keys(areas).filter((k) => areas[k] === a);
    const cand = R.map((m) => { const ts = (m.per_task || []).filter((t) => ids.includes(t.task));
      return { m, ok: ts.every((t) => t.passed), avg: ts.reduce((x, t) => x + (t.score || 0), 0) / Math.max(1, ts.length) }; })
      .filter((x) => x.ok).sort((x, y) => y.avg - x.avg || x.m.usd_per_plan - y.m.usd_per_plan);
    return { a, n: ids.length, best: cand[0] };
  });
  const card = (cls, k, name, lines) => el("div", { class: "bv " + cls }, el("span", { class: "bv-k" }, k), el("b", { class: "bv-t" }, name), lines.filter(Boolean).map((l) => el("p", {}, l)));
  return el("div", { class: "bv-wrap" },
    el("div", { class: "bv-grid" },
      card("use", "Use this", short(use.model), [`${use.passed}/${use.tasks} plans passed · ${Math.round(100 * use.score)}% of the checklist`, `${money(use.usd_per_plan, 3)} a plan · about ${Math.round(use.median_s || 0)}s to write`]),
      also.length ? card("also", "Equally good", also.map((m) => short(m.model)).join(", "), also.map((m) => `${money(m.usd_per_plan, 3)} a plan (${(m.usd_per_plan / use.usd_per_plan).toFixed(1)}× the price), ${m.median_words || "?"} words`)) : null,
      budget ? card("budget", "Cheaper, one slip", short(budget.model), [`${budget.passed}/${budget.tasks} plans · ${money(budget.usd_per_plan, 3)} a plan`, `Missed: ${miss(budget).join("; ")}. Have a person check that kind of plan.`]) : null,
      weak.length ? card("weak", "Not for planning", weak.map((m) => short(m.model)).join(", "), [`Passed only ${weak.map((m) => m.passed).join(" and ")} of ${weak[0].tasks} plans. Fine for small tasks, not for plans.`]) : null),
    el("div", { class: "bv-areas" }, el("span", { class: "bv-k" }, "Best by kind of plan"),
      el("div", { class: "bv-chips" }, byArea.map((x) => el("span", { class: "bv-chip" + (x.best ? "" : " none") },
        el("small", {}, `${x.a} · ${x.n} plan${x.n > 1 ? "s" : ""}`), el("b", {}, x.best ? short(x.best.m.model) : "no model passed all"),
        x.best ? el("em", {}, `${Math.round(100 * x.best.avg)}% · ${money(x.best.m.usd_per_plan, 3)}`) : null)))),
    el("p", { class: "small muted bv-foot" }, "One run per model so far. Before a team relies on it, the top three get 3 runs each (about $20)."));
}

// ---------- Live market chart: the world top 10 as racing bars, replaying every snapshot we've recorded ----------
const RACE = { frames: [], i: -1, timer: null, sig: "", vals: new Map() };
const tokNum = (v) => { const m = String(v || "").match(/([\d.]+)\s*([KMBT]?)/i); return m ? +m[1] * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2].toUpperCase()] || 1) : 0; };
const tokFmt = (n) => n >= 1e12 ? (n / 1e12).toFixed(n >= 1e13 ? 1 : 2) + "T" : n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : String(Math.round(n));
function mkRace(M) {
  const stats = $("#mk-stats"); if (!M || !stats || !(M.history || []).length) return;
  const sig = JSON.stringify(M.history.map((h) => h.at));
  let box = $("#mk-race");
  if (!box) {
    box = el("figure", { id: "mk-race", class: "wrace", "aria-label": "World top 10 models by weekly tokens, replaying recent updates" },
      el("div", { class: "race-head" },
        el("div", {}, el("b", {}, "Who the world runs on"), el("small", {}, "World top 10 on OpenRouter · tokens per week · ", el("span", { class: "race-k ours" }, "we use it"), " ", el("span", { class: "race-k world" }, "we don't"))),
        el("div", { class: "race-stamp" }, el("span", { class: "race-date" }), el("span", { class: "race-dots" }))),
      el("div", { class: "race-plot" }));
    ($("#market .tb-grid") || stats).after(box);
    box.addEventListener("pointerenter", () => box.classList.add("held"));
    box.addEventListener("pointerleave", () => box.classList.remove("held"));
  }
  if (sig === RACE.sig) return;
  RACE.sig = sig;
  RACE.frames = M.history.map((h) => ({ at: h.at, top: h.top.slice(0, 10).map(([rank, model, tok, chg]) => ({ rank, model, tok: tokNum(tok), chg })) }));
  const spend = new Map((M.rows || []).filter((r) => r.usd > 0).map((r) => [r.model, r.usd]));
  const base = (m) => m.replace(/:.*$/, "").replace(/-\d{4}$/, "");
  RACE.ours = (m) => { const k = [m, base(m), ...[...spend.keys()].filter((x) => base(x) === base(m))].find((x) => spend.has(x)); return k ? spend.get(k) : null; };
  fill(box.querySelector(".race-dots"), RACE.frames.map((_, i) => el("i", { "data-i": i })));
  clearTimeout(RACE.timer);
  if (calmMotion()) { raceFrame(RACE.frames.length - 1, true); return; }
  RACE.i = -1; raceTick();
}
function raceTick() {
  const box = $("#mk-race"); if (!box) return;
  const r = box.getBoundingClientRect(), visible = r.bottom > 0 && r.top < innerHeight;
  if (document.hidden || !visible || box.classList.contains("held")) { RACE.timer = setTimeout(raceTick, 600); return; }
  const n = RACE.frames.length, next = (RACE.i + 1) % n;
  raceFrame(next, false);
  RACE.timer = setTimeout(raceTick, next === n - 1 ? 6000 : 2400);   // hold on "now", then replay
}
function raceFrame(i, still) {
  const box = $("#mk-race"), plot = box?.querySelector(".race-plot"); if (!plot) return;
  RACE.i = i;
  const F = RACE.frames[i], last = i === RACE.frames.length - 1, max = Math.max(...F.top.map((x) => x.tok), 1);
  const d = new Date(F.at);
  fill(box.querySelector(".race-date"), el("b", {}, last ? "Now" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" })),
    el("small", {}, last ? `checked ${agoTxt(F.at)}` : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })));
  $$(".race-dots i", box).forEach((dot, k) => dot.classList.toggle("on", k === i));
  const seen = new Set();
  const stamp = box.querySelector(".race-date"); stamp.classList.remove("flip"); void stamp.offsetWidth; stamp.classList.add("flip");
  F.top.forEach((x) => {
    seen.add(x.model);
    let row = plot.querySelector(`[data-m="${CSS.escape(x.model)}"]`);
    const ours = RACE.ours(x.model);
    if (!row) {
      row = el("div", { class: "race-r" + (ours ? " ours" : ""), "data-m": x.model, style: `--y:${10}` },
        el("span", { class: "race-n" }), el("span", { class: "race-name" }, short(x.model), el("small", {}, x.model.split("/")[0])),
        el("span", { class: "race-track" }, el("i", { class: "race-bar" }), el("b", { class: "race-v" })),
        el("span", { class: "race-chg" }), ours ? el("span", { class: "race-ours" }, `we use it · ${money(ours, ours < 10 ? 2 : 0)}`) : el("span"));
      row.style.setProperty("--k", plot.children.length);
      row.tabIndex = 0; row.setAttribute("role", "button"); row.setAttribute("aria-label", `${short(x.model)}: show in the table`);
      const pick = () => { const M = mkReel.M; if (!M) return; const id = mkMatch(x.model, (M.rows || []).map((r) => r.model)); if (!id) return; mkSel = id; mkReel.manual = true; drawMarket(M); };
      row.addEventListener("click", pick); row.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      row.addEventListener("pointerenter", () => mkLink(x.model, true)); row.addEventListener("pointerleave", () => mkLink(x.model, false));
      plot.append(row);
      void row.offsetWidth;
    }
    row.classList.remove("gone");
    const before = +row.style.getPropertyValue("--y");
    if (!still && row.dataset.shown && before !== x.rank - 1) { const cls = x.rank - 1 < before ? "climb" : "drop"; row.classList.remove("climb", "drop"); void row.offsetWidth; row.classList.add(cls); }
    row.dataset.shown = "1";
    row.style.setProperty("--y", x.rank - 1);
    row.querySelector(".race-n").textContent = "#" + x.rank;
    row.querySelector(".race-bar").style.width = `${Math.max(1.5, (85 * x.tok) / max)}%`;
    const up = String(x.chg || "").startsWith("+");
    const c = row.querySelector(".race-chg"); c.textContent = x.chg ? `${up ? "▲" : "▼"} ${x.chg.replace(/^[+-]/, "")}` : ""; c.className = "race-chg " + (up ? "up" : "down") + (still ? "" : " nudge");
    raceCount(row.querySelector(".race-v"), RACE.vals.get(x.model) ?? 0, x.tok, still);
    RACE.vals.set(x.model, x.tok);
  });
  // models that left the top 10 fade out, then are removed so they can never overlap anything
  $$(".race-r", plot).forEach((row) => { if (seen.has(row.dataset.m) || row.classList.contains("gone")) return;
    row.classList.add("gone"); row.style.setProperty("--y", 9); RACE.vals.delete(row.dataset.m); setTimeout(() => { if (row.classList.contains("gone")) row.remove(); }, 600); });
}
function raceCount(node, from, to, still) {
  if (still || calmMotion()) { node.textContent = tokFmt(to); return; }
  const t0 = performance.now(), dur = 900;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); node.textContent = tokFmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
// a pulsing "live" dot at the newest point of every trend line
function mkLiveDots() {
  $$("#mk-book svg.tb-spark").forEach((svg) => {
    if (svg.querySelector(".spark-dot")) return;
    const pl = svg.querySelector("polyline"); if (!pl) return;
    const pts = (pl.getAttribute("points") || "").trim().split(/\s+/); const lastPt = pts[pts.length - 1]; if (!lastPt) return;
    const [x, y] = lastPt.split(",").map(Number);
    const NS = "http://www.w3.org/2000/svg";
    const ring = document.createElementNS(NS, "circle"), dot = document.createElementNS(NS, "circle");
    ring.setAttribute("class", "spark-ring"); dot.setAttribute("class", "spark-dot");
    [ring, dot].forEach((c) => { c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", 2.6); c.setAttribute("fill", getComputedStyle(pl).stroke || "currentColor"); });
    svg.append(ring, dot);
  });
}

// link a model across the table and the race chart (same model, possibly a dated variant id)
const mkBase = (m) => String(m || "").replace(/:.*$/, "").replace(/-\d{4}$/, "");
function mkMatch(id, ids) { return ids.find((x) => x === id) || ids.find((x) => mkBase(x) === mkBase(id)) || null; }
function mkLink(model, on) {
  const plot = $("#mk-race .race-plot"), rows = $$("#mk-race .race-r"), trs = $$("#mk-book tbody tr");
  const r = rows.find((x) => x.dataset.m === model) || rows.find((x) => mkBase(x.dataset.m) === mkBase(model));
  const t = trs.find((x) => x.__model === model) || trs.find((x) => mkBase(x.__model) === mkBase(model));
  plot?.classList.toggle("dim", on && !!r);
  r?.classList.toggle("hl", on); t?.classList.toggle("hl", on);
}

// Preliminary view while the judges haven't run: every model in the line-up, what it built, and its automatic code checks.
function fePrelim(F) {
  const tasks = F.tasks || [], byModel = new Map((F.models || []).map((m) => [m.model, m]));
  const rows = (F.lineup || []).map((id) => {
    const m = byModel.get(id), per = new Map((m?.per_task || []).map((p) => [p.task, p]));
    const cells = tasks.map((t) => { const p = per.get(t.id);
      const st = !p || p.status === "not run" ? "wait" : p.status === "error" ? "wait" : p.status === "truncated" || p.status === "empty" ? "cut" : p.auto == null ? "wait" : p.auto >= 0.9 ? "ok" : p.auto >= 0.7 ? "mid" : "bad";
      const tip = `${t.site}: ${t.title}\n` + (st === "wait" ? (p?.status === "error" ? "Not run yet (test key limit)" : "Not run yet") : st === "cut" ? "Cut off: the model ran out of room before finishing the page" : `Code checks ${Math.round(100 * p.auto)}%` + (p.passed ? " · passed" : ""));
      return { t, p, st, tip }; });
    const built = cells.filter((c) => c.p && c.p.auto != null);
    return { id, m, cells, built: built.length, cut: cells.filter((c) => c.st === "cut").length,
      auto: built.length ? built.reduce((a, c) => a + c.p.auto, 0) / built.length : null, usd: m?.usd_per_page };
  }).sort((a, b) => b.built - a.built || (b.auto ?? -1) - (a.auto ?? -1) || (a.usd ?? 9) - (b.usd ?? 9));
  const current = new Set(["google/gemini-3.5-flash", "deepseek/deepseek-v4.1-flash"]);
  return el("div", { class: "fp" },
    el("div", { class: "fp-h" }, el("b", {}, "Every model so far"), el("small", {}, "Preliminary: automatic code checks only (renders, fits a phone, accessibility, brand colours, safe code, main button works). The judges' design score is still missing, so this is not the final ranking.")),
    el("div", { class: "fp-cols small", "aria-hidden": "true" }, el("span", {}, "Model"), el("span", {}, tasks.map((t) => t.id).join("  ")), el("span", {}, "Built"), el("span", {}, "Code checks"), el("span", {}, "Cost / page")),
    el("ol", { class: "fp-list" }, rows.map((r, i) => el("li", { class: r.built ? "" : "none", style: `--i:${Math.min(i, 20)}` },
      el("span", { class: "fp-m" }, el("b", {}, short(r.id)), el("small", {}, r.id.split("/")[0] + (current.has(r.id) ? " · we use it today" : "") + (/codex|coder|codestral/.test(r.id) ? " · coding model" : ""))),
      el("span", { class: "fp-cells" }, r.cells.map((c) => el("a", { class: "fp-c " + c.st, title: c.tip, href: `#tests/frontend/${c.t.id}`, onclick: () => { TS.model = r.id; } }))),
      el("span", { class: "fp-n" }, r.built ? `${r.built}/6` : "—", r.cut ? el("small", { class: "fp-cut" }, ` · ${r.cut} cut off`) : null),
      el("span", { class: "fp-a" }, r.auto != null ? el("span", { class: "fp-bar" }, el("i", { style: `width:${Math.round(100 * r.auto)}%` })) : null, el("b", {}, r.auto != null ? `${Math.round(100 * r.auto)}%` : "waiting")),
      el("span", { class: "fp-u" }, r.usd != null ? money(r.usd, 3) : "—")))),
    el("div", { class: "fp-legend small" }, [["ok", "Code checks 90%+"], ["mid", "70–89%"], ["bad", "under 70%"], ["cut", "Cut off (failed)"], ["wait", "Not run yet"]].map(([k, l]) => el("span", {}, el("i", { class: "fp-c " + k }), l))));
}

// ---------- "new version" notice: open tabs learn about updates without anyone telling people to refresh ----------
(() => {
  let mine = null;
  const check = async () => {
    try {
      const { v } = await (await fetch("/api/version", { cache: "no-store" })).json();
      if (mine === null) { mine = v; return; }
      if (v !== mine && !document.getElementById("upd")) {
        document.body.append(el("div", { id: "upd", class: "upd", role: "status" }, el("span", {}, "A new version of the hub is ready."),
          el("button", { type: "button", class: "upd-go", onclick: () => location.reload() }, "Reload"),
          el("button", { type: "button", class: "upd-x", "aria-label": "Later", onclick: (e) => e.target.closest(".upd").remove() }, "✕")));
      }
    } catch { /* offline: try again later */ }
  };
  check(); setInterval(check, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
})();

// ---------- test budget: checked on load and every 5 minutes; shown in the header and on every test button ----------
async function loadBudget() {
  try { state.budget = await api("/api/testbudget"); } catch { return; }
  const B = state.budget; let chip = $("#budget-chip");
  if (!B?.known) { chip?.remove(); return; }
  if (!chip) { chip = el("span", { id: "budget-chip", class: "budget-chip" }); $(".top-inner")?.insertBefore(chip, $(".top-inner > :last-child")); }
  chip.classList.toggle("out", !!B.blocked);
  fill(chip, el("i", { "aria-hidden": "true" }), B.blocked ? "Budget used up" : `Budget $${(B.left ?? 0).toFixed(0)}`);
  chip.title = `Testing key: $${B.used_week} spent this week of the $${B.limit} weekly limit${B.resets_at ? `; resets ${new Date(B.resets_at).toLocaleString()}` : ""}.`;
  if (typeof refreshBenchControls === "function") refreshBenchControls();
}
function refreshBenchControls() { benchWidgets.forEach((w) => { try { w.render(); } catch {} }); }
loadBudget(); setInterval(loadBudget, 300_000);

// ======================================================================== accounts: sign-in, account menu, settings
const AUTH = { state: null };
// any request the server refuses for "please sign in" brings up the sign-in screen
const _fetch = window.fetch.bind(window);
window.fetch = async (...a) => {
  const r = await _fetch(...a);
  if (r.status === 401 && String(a[0]).startsWith("/") && !String(a[0]).startsWith("/api/auth/")) {
    r.clone().json().then((j) => { if (j?.auth === "required") showAuth(); }).catch(() => {});
  }
  return r;
};
const post = async (path, body) => { const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`); return j; };

async function loadAuth() {
  try { const r = await _fetch("/api/auth/state", { cache: "no-store" }); if (!r.ok) return null; AUTH.state = await r.json(); } catch { return null; }
  if (AUTH.state.auth === "on" && !AUTH.state.user) showAuth(); else drawAccountButton();
  return AUTH.state;
}

async function showAuth() {
  if ($("#auth") || showAuth.busy) return;
  showAuth.busy = true;
  // always ask the server first: a fresh hub needs "Set up", not "Sign in"
  if (!AUTH.state || AUTH.state.user) { try { AUTH.state = await (await _fetch("/api/auth/state", { cache: "no-store" })).json(); } catch { /* server restarting */ } }
  showAuth.busy = false;
  if ($("#auth")) return;
  const S = AUTH.state || {}, setup = !!S.setup_needed, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const msg = el("p", { class: "au-err", role: "alert", "aria-live": "assertive" });
  const field = (label, attrs, extra) => {
    const id = "au-" + attrs.name;
    return el("div", { class: "au-f" }, el("input", { id, class: "au-in", placeholder: " ", required: true, ...attrs }), el("label", { for: id }, label), extra || null);
  };
  const eye = (forName) => el("button", { type: "button", class: "au-eye", "aria-label": "Show password", onclick: (e) => {
    const inp = e.currentTarget.parentElement.querySelector("input"); const show = inp.type === "password";
    inp.type = show ? "text" : "password"; e.currentTarget.setAttribute("aria-label", show ? "Hide password" : "Show password"); e.currentTarget.classList.toggle("on", show); } },
    eyeIcon());
  const caps = el("p", { class: "au-caps", hidden: true }, "Caps Lock is on");
  const btn = el("button", { class: "au-go", type: "submit", disabled: setup && !S.setup_allowed_here }, el("span", { class: "au-go-t" }, setup ? "Create admin account" : "Sign in"), el("i", { class: "au-spin", "aria-hidden": "true" }));
  const form = el("form", { class: "au-form", novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); msg.textContent = ""; const f = new FormData(e.target);
    if (!e.target.checkValidity()) { msg.textContent = setup ? "Fill in every field (password: at least 10 characters)." : "Enter your email and password."; card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake"); return; }
    btn.classList.add("busy"); btn.disabled = true;
    try {
      if (setup) { if (f.get("password") !== f.get("password2")) throw new Error("The two passwords don't match."); await post("/api/auth/setup", { name: f.get("name"), email: f.get("email"), password: f.get("password") }); }
      else await post("/api/auth/login", { email: f.get("email"), password: f.get("password") });
      wrap.classList.add("done"); wrap.__warp?.(); setTimeout(() => location.reload(), calm ? 0 : 900);
    } catch (err) {
      msg.textContent = err.message; btn.classList.remove("busy"); btn.disabled = false;
      card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake");
    }
  } },
    el("div", { class: "au-brand" }, el("img", { src: "/cg-logo-crop.png", alt: "Champions Group" }), el("span", {}, "AI Model Hub")),
    el("h1", {}, setup ? "Set up the hub" : "Welcome back"),
    el("p", { class: "au-sub" }, setup ? (S.setup_allowed_here ? "Create the first admin account. You'll add the rest of the team in Settings." : "The first admin account has to be created on the computer running the hub.") : "Sign in to see which AI model to use for every job, and to run benchmarks."),
    setup ? field("Your name", { name: "name", autocomplete: "name", maxlength: 80 }) : null,
    field("Work email", { name: "email", type: "email", autocomplete: "username" }),
    field("Password", { name: "password", type: "password", autocomplete: setup ? "new-password" : "current-password", minlength: setup ? 10 : 1 }, eye()),
    setup ? field("Password again", { name: "password2", type: "password", autocomplete: "new-password", minlength: 10 }, eye()) : null,
    caps, msg, btn,
    setup ? el("p", { class: "au-foot" }, "At least 10 characters. Stored only as a secure hash.")
      : el("p", { class: "au-foot" }, "No account? ", el("button", { type: "button", class: "au-link", onclick: () => renderRequest(card) }, "Request access")));
  form.addEventListener("keyup", (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState("CapsLock"); });

  // the AI world: a living network of models behind a glass panel (decorative; public model names only)
  const canvas = el("canvas", { class: "au-net", "aria-hidden": "true" });
  const card = el("div", { class: "au-card" }, form);
  const wrap = el("div", { id: "auth", class: "au", role: "dialog", "aria-modal": "true", "aria-label": setup ? "Set up the hub" : "Sign in" },
    canvas, el("div", { class: "au-vignette", "aria-hidden": "true" }),
    el("div", { class: "au-tag", "aria-hidden": "true" }, el("span", {}, "Champions Group · AI Model Hub"), el("b", {}, "Every model, tested on our own work.")),
    card);
  document.body.append(wrap);
  document.documentElement.classList.add("auth-open");
  const net = aiWorld(canvas, calm);
  if (!setup) _fetch("/api/auth/request/status", { cache: "no-store" }).then((r) => r.json()).then((st) => { if (st.status === "pending") renderWaiting(card, st); }).catch(() => {});
  form.addEventListener("input", () => net.pulse());
  form.addEventListener("focusin", () => net.pulse());
  wrap.__warp = () => net.warp();
  form.querySelector("input")?.focus();
}

function drawAccountButton() {
  const u = AUTH.state?.user; $("#acct")?.remove();
  if (!u) return;
  const initials = u.name.split(/\s+/).map((x) => x[0]).join("").slice(0, 2).toUpperCase();
  const face = () => u.avatar ? el("img", { src: u.avatar, alt: "", class: "acct-img" }) : initials;
  const menu = el("div", { class: "acct-menu", role: "menu", hidden: true },
    el("div", { class: "acct-who" }, el("span", { class: "acct-big" }, face()), el("div", {}, el("b", {}, u.name), el("small", {}, u.email), el("span", { class: "acct-role " + u.role }, u.role === "admin" ? "Admin" : "Member"))),
    el("a", { href: "#account/profile", role: "menuitem", onclick: () => { menu.hidden = true; } }, "My account"),
    el("a", { href: "#account/keys", role: "menuitem", onclick: () => { menu.hidden = true; } }, "API keys"),
    u.role === "admin" ? el("a", { href: "#admin/dashboard", role: "menuitem", onclick: () => { menu.hidden = true; } }, "Admin console") : null,
    el("button", { type: "button", role: "menuitem", class: "acct-out", onclick: async () => { await post("/api/auth/logout"); location.reload(); } }, "Sign out"));
  const btn = el("button", { type: "button", class: "acct-btn", "aria-haspopup": "menu", "aria-label": `Account: ${u.name}`, onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } }, face());
  const wrap = el("div", { id: "acct", class: "acct" }, btn, menu);
  $(".top-inner")?.append(wrap);
  document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) menu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu.hidden = true; });
  // the start page the person chose (only when they arrive without a specific address)
  if (!location.hash && u.prefs?.landing && u.prefs.landing !== "overview") location.replace("#" + u.prefs.landing);
}

// ---------- Settings page
async function drawSettings() {
  const host = $("#settings-body"); if (!host) return;
  if (!AUTH.state) await loadAuth();
  const u = AUTH.state?.user;
  if (!u) return fill(host, el("p", { class: "muted" }, AUTH.state?.auth === "off" ? "Accounts are switched off on this server." : "Sign in to see your settings."));
  const admin = u.role === "admin";
  const sec = (id, title, sub, ...body) => el("section", { class: "card set-sec", id }, el("div", { class: "set-h" }, el("h2", {}, title), sub ? el("p", { class: "muted small" }, sub) : null), ...body);
  const msgBox = () => el("p", { class: "set-msg small", role: "status" });
  const flash = (box, text, ok = true) => { box.textContent = text; box.className = "set-msg small " + (ok ? "ok" : "bad"); };

  // my account
  const pwMsg = msgBox();
  const mine = sec("set-me", "My account", null,
    el("div", { class: "set-grid" }, el("div", {}, el("small", { class: "muted" }, "Name"), el("b", {}, u.name)), el("div", {}, el("small", { class: "muted" }, "Email"), el("b", {}, u.email)),
      el("div", {}, el("small", { class: "muted" }, "Role"), el("span", { class: "acct-role " + u.role }, admin ? "Admin" : "Member")), el("div", {}, el("small", { class: "muted" }, "Last sign-in"), el("b", {}, u.last_login ? new Date(u.last_login).toLocaleString() : "now"))),
    el("form", { class: "set-row", onsubmit: async (e) => { e.preventDefault(); const f = new FormData(e.target);
      try { await post("/api/auth/password", { current: f.get("current"), new: f.get("new") }); e.target.reset(); flash(pwMsg, "Password changed. Other devices were signed out."); } catch (err) { flash(pwMsg, err.message, false); } } },
      el("input", { class: "input", name: "current", type: "password", placeholder: "Current password", autocomplete: "current-password", required: true }),
      el("input", { class: "input", name: "new", type: "password", placeholder: "New password (10+ characters)", autocomplete: "new-password", minlength: 10, required: true }),
      el("button", { class: "btn btn-ghost", type: "submit" }, "Change password")), pwMsg);

  const blocks = [el("header", { class: "set-top" }, el("span", { class: "ts-kicker" }, "Settings"), el("h2", { class: "ts-title" }, "Account & access"),
    el("p", { class: "ts-lede" }, admin ? "Manage who can use the hub, the API keys programs use, and the OpenRouter keys that pay for benchmarks." : "Your account and the API keys you use for scripts and AI assistants.")), mine];

  // team (admins)
  if (admin) {
    const teamMsg = msgBox(), list = el("div", { class: "set-list" });
    const drawTeam = async () => {
      const us = await api("/api/admin/users");
      fill(list, us.map((x) => el("div", { class: "set-item" + (x.disabled ? " off" : "") },
        el("div", { class: "set-who" }, el("b", {}, x.name), el("small", { class: "muted" }, `${x.email} · ${x.last_login ? "last in " + new Date(x.last_login).toLocaleDateString() : "never signed in"}`)),
        el("select", { class: "input set-sel", "aria-label": `Role of ${x.name}`, disabled: x.id === u.id, onchange: async (e) => { try { await post("/api/admin/users/update", { id: x.id, role: e.target.value }); flash(teamMsg, `${x.name} is now ${e.target.value === "admin" ? "an admin" : "a member"}.`); } catch (err) { flash(teamMsg, err.message, false); drawTeam(); } } },
          el("option", { value: "member", selected: x.role === "member" }, "Member"), el("option", { value: "admin", selected: x.role === "admin" }, "Admin")),
        x.id === u.id ? el("span", { class: "small muted" }, "You") : [
          el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: async () => { const pw = prompt(`New starting password for ${x.name} (10+ characters). Share it with them privately.`); if (!pw) return; try { await post("/api/admin/users/update", { id: x.id, password: pw }); flash(teamMsg, `Password reset for ${x.name}; they were signed out.`); } catch (err) { flash(teamMsg, err.message, false); } } }, "Reset password"),
          el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: async () => { try { await post("/api/admin/users/update", { id: x.id, signout: true }); flash(teamMsg, `${x.name} was signed out everywhere.`); } catch (err) { flash(teamMsg, err.message, false); } } }, "Sign out everywhere"),
          el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: async () => { try { await post("/api/admin/users/update", { id: x.id, disabled: !x.disabled }); drawTeam(); } catch (err) { flash(teamMsg, err.message, false); } } }, x.disabled ? "Enable" : "Disable access"),
          el("button", { class: "btn btn-ghost btn-small danger", type: "button", onclick: async () => { if (!confirm(`Remove ${x.name}'s account? Their API keys stop working too.`)) return; try { await post("/api/admin/users/delete", { id: x.id }); drawTeam(); } catch (err) { flash(teamMsg, err.message, false); } } }, "Remove")])));
    };
    blocks.push(sec("set-team", "Team members", "Everyone who can sign in. Members can use the whole hub and run benchmarks; admins also manage people and keys.", list,
      el("form", { class: "set-row", onsubmit: async (e) => { e.preventDefault(); const f = new FormData(e.target);
        try { await post("/api/admin/users", Object.fromEntries(f)); e.target.reset(); flash(teamMsg, "Account created. Share the starting password privately; they can change it in Settings."); drawTeam(); } catch (err) { flash(teamMsg, err.message, false); } } },
        el("input", { class: "input", name: "name", placeholder: "Name", required: true, maxlength: 80 }),
        el("input", { class: "input", name: "email", type: "email", placeholder: "Work email", required: true }),
        el("input", { class: "input", name: "password", type: "text", placeholder: "Starting password (10+)", minlength: 10, required: true, autocomplete: "off" }),
        el("select", { class: "input set-sel", name: "role" }, el("option", { value: "member" }, "Member"), el("option", { value: "admin" }, "Admin")),
        el("button", { class: "btn btn-primary", type: "submit" }, "Add person")), teamMsg));
    drawTeam();
  }

  if (admin) {
    // access requests: pending first, with approve-as role (only admins can make admins)
    const reqMsg = msgBox(), reqList = el("div", { class: "set-list" });
    const focusId = sessionStorage.getItem("hub.focusReq"); sessionStorage.removeItem("hub.focusReq");
    const drawReqs = async () => {
      const rs = await api("/api/admin/requests"), pend = rs.filter((r) => r.status === "pending");
      $("#set-req .set-badge") && fill($("#set-req .set-badge"), pend.length ? String(pend.length) : "");
      fill(reqList, rs.length ? rs.slice(0, 30).map((r) => el("div", { class: "set-item req " + r.status + (r.id === focusId ? " focus" : ""), id: "req-" + r.id },
        el("div", { class: "set-who" }, el("b", {}, r.name), el("small", { class: "muted" }, `${r.email} · asked ${new Date(r.created_at).toLocaleString()}`),
          r.reason ? el("small", {}, `“${r.reason}”`) : null,
          r.status !== "pending" ? el("small", { class: "muted" }, `${r.status === "approved" ? "Approved" : "Denied"} by ${r.decided_by} · ${new Date(r.decided_at).toLocaleString()}${r.role ? ` · ${r.role}` : ""}`)
            : el("small", { class: r.notify_error ? "bad" : "muted" }, r.notify_error ? `Email not sent: ${r.notify_error}` : r.notified ? `Admins emailed ${new Date(r.notified.split(" to ")[0]).toLocaleTimeString()}` : "Emailing admins…")),
        r.status === "pending" ? [
          el("select", { class: "input set-sel", "aria-label": `Approve ${r.name} as` }, el("option", { value: "member" }, "as Member"), el("option", { value: "admin" }, "as Admin")),
          el("button", { class: "btn btn-primary btn-small", type: "button", onclick: async (e) => { const role = e.target.parentElement.querySelector("select").value;
            try { await post("/api/admin/requests/decide", { id: r.id, decision: "approve", role }); flash(reqMsg, `${r.name} is approved as ${role === "admin" ? "an admin" : "a member"}. If they're waiting, they're already in.`); drawReqs(); } catch (err) { flash(reqMsg, err.message, false); } } }, "Approve"),
          el("button", { class: "btn btn-ghost btn-small danger", type: "button", onclick: async () => { if (!confirm(`Deny ${r.name}'s request?`)) return;
            try { await post("/api/admin/requests/decide", { id: r.id, decision: "deny" }); flash(reqMsg, `${r.name}'s request was denied.`); drawReqs(); } catch (err) { flash(reqMsg, err.message, false); } } }, "Deny")]
          : el("span", { class: "acct-role " + (r.status === "approved" ? "member" : "") }, r.status)))
        : el("p", { class: "muted small" }, "No requests yet. People ask from the sign-in screen (Request access)."));
      if (focusId) document.getElementById("req-" + focusId)?.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    blocks.splice(2, 0, sec("set-req", "Access requests", "People who asked to use the hub. Approving creates their account with the password they chose and signs them in right away.", reqList, reqMsg));
    blocks[2].querySelector("h2").append(el("span", { class: "set-badge" }));
    drawReqs(); setInterval(() => { if (document.body.contains(reqList) && !document.hidden) drawReqs(); }, 15000);

    // people & usage
    const peopleBox = el("div", { class: "set-list" }), detail = el("div", { class: "set-log" });
    const fmtDur = (ms) => ms < 60000 ? (ms ? "<1 min" : "—") : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`;
    api("/api/admin/people").then((ps) => fill(peopleBox, ps.map((x) => el("button", { type: "button", class: "set-item person", onclick: async () => {
      const ev = await api(`/api/admin/people/events?id=${encodeURIComponent(x.id)}`);
      fill(detail, el("b", {}, `${x.name}: recent activity`), ev.length ? ev.map((e) => el("div", { class: "set-log-r" }, el("time", {}, new Date(e.at).toLocaleString()), el("span", {}, e.type === "view" ? "Opened" : "Clicked"), el("small", {}, e.type === "view" ? e.page : `${e.label} · on ${e.page}`))) : el("p", { class: "muted small" }, "No activity recorded yet."));
      detail.scrollIntoView({ block: "nearest", behavior: "smooth" }); } },
      el("div", { class: "set-who" }, el("b", {}, x.name), el("small", { class: "muted" }, `${x.email} · ${x.role}${x.disabled ? " · disabled" : ""}`)),
      el("div", { class: "person-stats" },
        el("span", {}, el("b", {}, x.last_active ? new Date(x.last_active).toLocaleDateString() : "—"), el("small", {}, "last active")),
        el("span", {}, el("b", {}, fmtDur(x.active_ms_week)), el("small", {}, "time this week")),
        el("span", {}, el("b", {}, String(x.views_week)), el("small", {}, "pages viewed")),
        el("span", {}, el("b", {}, String(x.actions_week)), el("small", {}, "actions")),
        el("span", {}, el("b", {}, x.top_pages.map((t) => t.page).join(", ") || "—"), el("small", {}, "most used")))))));
    blocks.push(sec("set-people", "People & usage", "How each person uses the hub (last 7 days). Click someone to see what they opened and clicked.", peopleBox, detail));

    // email settings
    const emMsg = msgBox(), emForm = el("form", { class: "set-em" });
    api("/api/admin/email").then((e) => {
      const fld = (label, name, attrs = {}) => el("label", { class: "set-fl" }, el("span", {}, label), el("input", { class: "input", name, value: e[name] ?? "", ...attrs }));
      fill(emForm,
        el("div", { class: "set-em-grid" },
          fld("Approval emails go to", "notify_to", { placeholder: "e.g. you@company.com (comma-separate several)" }),
          fld("Send from (display)", "from", { placeholder: "AI Model Hub <hub@company.com>" }),
          fld("Mail server (SMTP)", "host", { placeholder: "smtp.gmail.com" }),
          fld("Port", "port", { type: "number", min: 1, max: 65535 }),
          fld("Sign-in user", "user", { placeholder: "the sending mailbox", autocomplete: "off" }),
          fld(e.pass_set ? "Password (saved; type to replace)" : "Password / app password", "pass", { type: "password", autocomplete: "new-password", value: "" }),
          fld("Hub address in emails", "public_url", { placeholder: "e.g. http://localhost:8765" })),
        el("div", { class: "set-row" },
          el("button", { class: "btn btn-primary", type: "submit" }, "Save"),
          el("button", { class: "btn btn-ghost", type: "button", onclick: async () => { flash(emMsg, "Sending a test email…"); try { const r = await post("/api/admin/email/test", {}); flash(emMsg, `Sent to ${r.to.join(", ")}. Check the inbox (and spam).`); } catch (err) { flash(emMsg, err.message, false); } } }, "Send test email"),
          el("span", { class: "small " + (e.ready ? "ok" : "muted") }, e.ready ? "Ready to send" : "Not set up yet")), emMsg);
    });
    emForm.addEventListener("submit", async (ev) => { ev.preventDefault(); const d = Object.fromEntries(new FormData(emForm)); d.port = Number(d.port) || 587; d.secure = d.port === 465;
      try { await post("/api/admin/email", d); flash(emMsg, "Saved."); emForm.querySelector("[name=pass]").value = ""; } catch (err) { flash(emMsg, err.message, false); } });
    blocks.push(sec("set-email", "Email", "Where access requests are sent, and the mailbox the hub sends from. The password is stored on the server only and never shown again.", emForm));
  }

  // API keys
  const keyMsg = msgBox(), keyList = el("div", { class: "set-list" }), reveal = el("div");
  const drawKeys = async () => {
    const ks = await api("/api/keys");
    fill(keyList, ks.length ? ks.map((k) => el("div", { class: "set-item" + (k.revoked_at ? " off" : "") },
      el("div", { class: "set-who" }, el("b", {}, k.name), el("small", { class: "muted" }, `${k.display} · ${k.scopes === "read write" ? "read & write" : "read only"}${admin && k.owner ? ` · ${k.owner.name}` : ""} · ${k.revoked_at ? "revoked " + new Date(k.revoked_at).toLocaleDateString() : k.last_used_at ? "last used " + new Date(k.last_used_at).toLocaleString() : "never used"}`)),
      k.revoked_at ? el("span", { class: "small muted" }, "Revoked") : el("button", { class: "btn btn-ghost btn-small danger", type: "button", onclick: async () => { if (!confirm(`Revoke "${k.name}"? Anything using it stops working immediately.`)) return; await post("/api/keys/revoke", { id: k.id }); drawKeys(); } }, "Revoke")))
      : el("p", { class: "muted small" }, "No API keys yet."));
  };
  blocks.push(sec("set-keys", "API keys", "For scripts, other apps and AI assistants (the MCP connector). A key acts as you; read-only keys can't change anything. The key is shown once.", reveal, keyList,
    el("form", { class: "set-row", onsubmit: async (e) => { e.preventDefault(); const f = new FormData(e.target);
      try { const k = await post("/api/keys", { name: f.get("name"), scopes: f.get("scopes") }); e.target.reset();
        fill(reveal, el("div", { class: "key-once" }, el("b", {}, "Copy this key now. It won't be shown again."), el("code", {}, k.key),
          el("button", { class: "btn btn-primary btn-small", type: "button", onclick: async (ev) => { try { await navigator.clipboard.writeText(k.key); ev.target.textContent = "Copied"; } catch { ev.target.textContent = "Select and copy it"; } } }, "Copy"),
          el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: () => fill(reveal) }, "Done")));
        drawKeys(); } catch (err) { flash(keyMsg, err.message, false); } } },
      el("input", { class: "input", name: "name", placeholder: "What it's for, e.g. Claude connector", required: true, maxlength: 80 }),
      el("select", { class: "input set-sel", name: "scopes" }, el("option", { value: "read" }, "Read only"), el("option", { value: "read write" }, "Read & write")),
      el("button", { class: "btn btn-primary", type: "submit" }, "Create key")), keyMsg));
  drawKeys();

  // OpenRouter keys (admins)
  if (admin) {
    const orBox = el("div", { class: "set-list" });
    const drawOR = async () => {
      const o = await api("/api/admin/openrouter");
      fill(orBox, ["management", "testing"].map((which) => { const k = o[which], m = msgBox(), info = el("div", { class: "small" });
        return el("div", { class: "set-item col" },
          el("div", { class: "set-who" }, el("b", {}, k.label), el("small", { class: "muted" }, k.use),
            el("small", {}, k.set ? `Current: ${k.masked}${k.source === "environment" ? " (set by the server's environment)" : k.updated_at ? ` · saved ${new Date(k.updated_at).toLocaleString()}` : ""}` : "Not set")),
          el("div", { class: "set-row" },
            k.source === "environment" ? null : el("input", { class: "input", type: "password", placeholder: "Paste a new OpenRouter key (sk-or-…)", autocomplete: "off", "aria-label": `New ${k.label}` }),
            k.source === "environment" ? null : el("button", { class: "btn btn-primary btn-small", type: "button", onclick: async (e) => { const inp = e.target.parentElement.querySelector("input");
              try { const r = await post("/api/admin/openrouter", { which, key: inp.value }); inp.value = ""; flash(m, `Saved (${r.masked}).`); drawOR(); loadBudget?.(); } catch (err) { flash(m, err.message, false); } } }, "Save"),
            el("button", { class: "btn btn-ghost btn-small", type: "button", disabled: !k.set, onclick: async () => { info.textContent = "Checking…";
              const r = await post("/api/admin/openrouter/check", { which }).catch((err) => ({ ok: false, error: err.message }));
              info.textContent = r.ok ? `Works · ${r.label || "key"} · ${r.limit != null ? `limit $${r.limit}${r.reset ? " " + r.reset : ""}, $${(r.left ?? 0).toFixed(2)} left` : "no spending limit"} · used this week $${(r.used_week ?? 0).toFixed(2)}` : `Problem: ${r.error}`; } }, "Check")),
          info, m);
      }));
    };
    blocks.push(sec("set-or", "OpenRouter keys", "The company's OpenRouter keys. They are stored on the server only and never shown again in full.", orBox));
    drawOR();

    const act = el("div", { class: "set-log" });
    blocks.push(sec("set-act", "Activity", "Sign-ins, failed attempts, and changes to people and keys.", act));
    api("/api/admin/activity").then((rows) => fill(act, rows.slice(0, 60).map((r) => el("div", { class: "set-log-r" + (/failed/.test(r.action) ? " bad" : "") },
      el("time", {}, new Date(r.at).toLocaleString()), el("b", {}, r.actor), el("span", {}, r.action.replace(/[._]/g, " ")), el("small", { class: "muted" }, [r.email, r.name, r.which, r.masked, r.role].filter(Boolean).join(" · "))))));
  }
  fill(host, blocks);
}

function eyeIcon() {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "18"); svg.setAttribute("height", "18"); svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/>';
  return svg;
}

/** A drifting constellation of AI models: nodes connect to near neighbours, signals travel along the links,
 *  the pointer lights up nearby nodes, typing sends pulses, and signing in warps through it. */
function aiWorld(canvas, calm) {
  const ctx = canvas.getContext("2d"), NAMES = ["Opus 5.5", "Gemini 4 Neon", "GPT-6.2", "Grok 4.7", "DeepSeek V4.1", "Qwen4 Max", "Kimi K3.1", "GLM 5.3", "MiniMax M4", "Gemma 4", "Sonnet 5.5", "Mistral", "Llama", "Jev"];
  let W = 0, H = 0, dpr = 1, nodes = [], sig = [], mx = -1e4, my = -1e4, px = 0, py = 0, warpT = 0, raf = 0, alive = true;
  const rnd = (a, b) => a + Math.random() * (b - a);
  function size() {
    dpr = Math.min(2, window.devicePixelRatio || 1); W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(130, Math.max(50, (W * H) / 15000)));
    nodes = Array.from({ length: n }, (_, i) => ({ x: rnd(0, W), y: rnd(0, H), z: rnd(.35, 1), vx: rnd(-.12, .12), vy: rnd(-.12, .12),
      hot: i % 9 === 0, label: i < NAMES.length * 2 && i % 2 === 0 ? NAMES[(i / 2) % NAMES.length] : null, glow: 0 }));
  }
  const near = (a, b, d) => { const dx = a.x - b.x, dy = a.y - b.y; return dx * dx + dy * dy < d * d; };
  function pulse(from) {
    const a = from ?? nodes[(Math.random() * nodes.length) | 0];
    const nb = nodes.filter((b) => b !== a && near(a, b, 170));
    nb.slice(0, 4).forEach((b) => sig.push({ a, b, t: 0, s: rnd(.012, .024), hot: a.hot || Math.random() < .25 }));
    a.glow = 1;
  }
  function frame() {
    if (!alive) return;
    ctx.clearRect(0, 0, W, H);
    // gentle parallax toward the pointer
    px += ((mx > -1e3 ? (mx - W / 2) / W : 0) * 18 - px) * .04; py += ((my > -1e3 ? (my - H / 2) / H : 0) * 18 - py) * .04;
    const warp = warpT ? Math.min(1, (performance.now() - warpT) / 850) : 0;
    for (const n of nodes) {
      if (!calm) { n.x += n.vx * n.z; n.y += n.vy * n.z; if (n.x < -20) n.x = W + 20; if (n.x > W + 20) n.x = -20; if (n.y < -20) n.y = H + 20; if (n.y > H + 20) n.y = -20; }
      n.glow *= .955;
      const d2 = (n.x - mx) ** 2 + (n.y - my) ** 2; if (d2 < 140 * 140) n.glow = Math.max(n.glow, 1 - Math.sqrt(d2) / 140);
    }
    const P = (n) => { let x = n.x + px * n.z, y = n.y + py * n.z;
      if (warp) { const k = 1 + warp * warp * 6 * n.z; x = W / 2 + (x - W / 2) * k; y = H / 2 + (y - H / 2) * k; } return [x, y]; };
    // links
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy);
      if (d > 150) continue;
      const al = (1 - d / 150) * .22 * Math.min(a.z, b.z) + Math.max(a.glow, b.glow) * .25;
      const [ax, ay] = P(a), [bx, by] = P(b);
      ctx.strokeStyle = `rgba(160,190,255,${al * (1 - warp)})`; ctx.lineWidth = .7; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
    // signals travelling along links
    sig = sig.filter((g) => g.t < 1);
    for (const g of sig) {
      g.t += g.s; const [ax, ay] = P(g.a), [bx, by] = P(g.b), x = ax + (bx - ax) * g.t, y = ay + (by - ay) * g.t;
      const c = g.hot ? "255,133,68" : "140,200,255";
      const grd = ctx.createRadialGradient(x, y, 0, x, y, 9); grd.addColorStop(0, `rgba(${c},.95)`); grd.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill();
      if (g.t >= 1 && Math.random() < .35 && sig.length < 120) pulse(g.b);
    }
    // nodes
    for (const n of nodes) {
      const [x, y] = P(n), r = (n.hot ? 2.6 : 1.8) * n.z + n.glow * 2.4, c = n.hot ? "255,133,68" : "215,228,255";
      const grd = ctx.createRadialGradient(x, y, 0, x, y, r * 5); grd.addColorStop(0, `rgba(${c},${.55 + n.glow * .4})`); grd.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(x, y, r * 5, 0, 7); ctx.fill();
      ctx.fillStyle = `rgba(${c},${.85 * (1 - warp * .5)})`; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      if (n.label && n.z > .55 && !warp) { ctx.font = "500 11px Inter, system-ui, sans-serif"; ctx.fillStyle = `rgba(215,228,255,${.28 + n.glow * .6})`; ctx.fillText(n.label, x + 8, y - 6); }
    }
    if (!calm && Math.random() < .03) pulse();
    raf = requestAnimationFrame(frame);
  }
  size(); addEventListener("resize", size);
  canvas.parentElement?.addEventListener("pointermove", (e) => { mx = e.clientX; my = e.clientY; });
  canvas.parentElement?.addEventListener("pointerleave", () => { mx = my = -1e4; });
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancelAnimationFrame(raf); else if (alive) raf = requestAnimationFrame(frame); });
  if (calm) { frame(); cancelAnimationFrame(raf); } else { for (let i = 0; i < 6; i++) pulse(); raf = requestAnimationFrame(frame); }
  return { pulse: () => { if (!calm) pulse(); }, warp: () => { if (!calm) warpT = performance.now(); }, stop: () => { alive = false; cancelAnimationFrame(raf); } };
}

// scroll reveal for the Overview's sections (refined theme): fade and rise once, as each comes into view
(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("r-in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -12% 0px", threshold: .05 });
  const arm = () => ["#market", "#vision", "#board", "#lb", "#quant-card", "#spend", "#bench-requests"].forEach((id) => {
    const n = document.querySelector(id); if (n && !n.classList.contains("r-reveal")) { n.classList.add("r-reveal"); if (n.getBoundingClientRect().top < innerHeight) n.classList.add("r-in"); else io.observe(n); } });
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", arm) : arm();
  setTimeout(arm, 1500);
})();

// ---------- request access + waiting for approval (inside the sign-in panel)
function renderRequest(card) {
  const msg = el("p", { class: "au-err", role: "alert" });
  const f = (label, attrs, extra) => el("div", { class: "au-f" }, el("input", { id: "rq-" + attrs.name, class: "au-in", placeholder: " ", required: true, ...attrs }), el("label", { for: "rq-" + attrs.name }, label), extra || null);
  const btn = el("button", { class: "au-go", type: "submit" }, el("span", { class: "au-go-t" }, "Send request"), el("i", { class: "au-spin", "aria-hidden": "true" }));
  const form = el("form", { class: "au-form", novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); msg.textContent = ""; const d = new FormData(e.target);
    if (!e.target.checkValidity()) { msg.textContent = "Fill in every field (password: at least 10 characters)."; return; }
    if (d.get("password") !== d.get("password2")) { msg.textContent = "The two passwords don't match."; return; }
    btn.classList.add("busy"); btn.disabled = true;
    try { await post("/api/auth/request", { name: d.get("name"), email: d.get("email"), password: d.get("password"), reason: d.get("reason") }); renderWaiting(card, { name: d.get("name"), email: d.get("email") }); }
    catch (err) { msg.textContent = err.message; btn.classList.remove("busy"); btn.disabled = false; }
  } },
    el("div", { class: "au-brand" }, el("img", { src: "/cg-logo-crop.png", alt: "Champions Group" }), el("span", {}, "AI Model Hub")),
    el("h1", {}, "Request access"),
    el("p", { class: "au-sub" }, "An admin gets your request by email straight away. As soon as they approve it, you're signed in."),
    f("Your name", { name: "name", autocomplete: "name", maxlength: 80 }),
    f("Work email", { name: "email", type: "email", autocomplete: "email" }),
    f("Choose a password", { name: "password", type: "password", autocomplete: "new-password", minlength: 10 }, eyeBtn()),
    f("Password again", { name: "password2", type: "password", autocomplete: "new-password", minlength: 10 }, eyeBtn()),
    el("div", { class: "au-f" }, el("textarea", { id: "rq-reason", name: "reason", class: "au-in au-ta", placeholder: " ", maxlength: 400, rows: 3 }), el("label", { for: "rq-reason" }, "What will you use it for? (optional)")),
    msg, btn,
    el("p", { class: "au-foot" }, "Admins can see how the hub is used (pages and actions), to keep it secure. ", el("button", { type: "button", class: "au-link", onclick: () => { $("#auth")?.remove(); document.documentElement.classList.remove("auth-open"); showAuth(); } }, "Back to sign in")));
  fill(card, form); form.querySelector("input")?.focus();
}
function eyeBtn() {
  return el("button", { type: "button", class: "au-eye", "aria-label": "Show password", onclick: (e) => { const inp = e.currentTarget.parentElement.querySelector("input"); const show = inp.type === "password"; inp.type = show ? "text" : "password"; e.currentTarget.classList.toggle("on", show); } }, eyeIcon());
}
function renderWaiting(card, who) {
  const status = el("p", { class: "au-sub", role: "status", "aria-live": "polite" }, "Waiting for an admin to approve…");
  fill(card, el("div", { class: "au-form au-wait" },
    el("div", { class: "au-brand" }, el("img", { src: "/cg-logo-crop.png", alt: "Champions Group" }), el("span", {}, "AI Model Hub")),
    el("div", { class: "au-orbit", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
    el("h1", {}, "Request sent"),
    el("p", { class: "au-sub" }, `Thanks${who?.name ? ", " + String(who.name).split(" ")[0] : ""}. An admin has been emailed. Keep this page open: the moment they approve, you're in.`),
    status,
    el("p", { class: "au-foot" }, who?.email ? `You'll also get an email at ${who.email}.` : "")));
  const tick = async () => {
    if (!document.body.contains(status)) return;
    try {
      const st = await (await _fetch("/api/auth/request/status", { cache: "no-store" })).json();
      if (st.status === "approved") { fill(status, "Approved. Opening the hub…"); $("#auth")?.__warp?.(); setTimeout(() => location.reload(), 900); return; }
      if (st.status === "denied") { fill(status, "Your request wasn't approved. Contact a hub admin if you think this is a mistake."); return; }
      if (st.status === "none") { fill(status, "This request is no longer active. Send a new one."); return; }
    } catch { /* keep waiting */ }
    setTimeout(tick, 4000);
  };
  setTimeout(tick, 2500);
}

// ---------- usage tracking (signed-in people): pages viewed, key actions, active time
const TRACK = { q: [], last: Date.now(), page: null };
function track(type, page, label, ms) { if (!AUTH.state?.user) return; TRACK.q.push({ at: new Date().toISOString(), type, page, label, ms }); if (TRACK.q.length >= 20) flushTrack(); }
function flushTrack(beacon) {
  if (!TRACK.q.length) return;
  const body = JSON.stringify({ events: TRACK.q.splice(0, 50) });
  if (beacon && navigator.sendBeacon) navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }));
  else fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => {});
}
addEventListener("hashchange", () => { const pg = (location.hash || "#overview").slice(1).split("?")[0] || "overview"; if (pg !== TRACK.page) { TRACK.page = pg; track("view", pg); } });
setTimeout(() => { TRACK.page = (location.hash || "#overview").slice(1) || "overview"; track("view", TRACK.page); }, 1500);
// key actions: anything with a clear purpose (buttons/links inside the hub, not typing)
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a"); if (!t || t.closest("#auth")) return;
  const label = (t.getAttribute("aria-label") || t.innerText || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (label) track("action", TRACK.page || "overview", label);
}, true);
// active time: counted only while the tab is visible and the person did something in the last 2 minutes
let lastInput = Date.now();
["pointermove", "keydown", "scroll", "pointerdown"].forEach((ev) => addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true }));
setInterval(() => { if (!document.hidden && Date.now() - lastInput < 120_000) track("active", TRACK.page || "overview", "", 30_000); }, 30_000);
setInterval(() => flushTrack(), 30_000);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushTrack(true); });
addEventListener("pagehide", () => flushTrack(true));
