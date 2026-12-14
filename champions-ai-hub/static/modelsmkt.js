"use strict";
// ---------- Models tab as a "Model library": report cards, capability filters, compare up to 3 ----------
// (The live market with spend and world rank lives on the Overview; this page is about what each model is and how it tested.)
// Replaces app.js's renderModels(); same data (state.models), same click-through (openModel).
(function () {
  const L = { cap: new Set(), result: "", prov: "", sort: "score", pick: [], shown: 12, view: "cards", page: "library" };
  const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const MODS = [["image", "Images"], ["file", "PDFs"], ["audio", "Audio"], ["video", "Video"]];
  const SVG = {
    image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    audio: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  };
  const ico = (k) => { const s = el("span", { class: "ml-ico m-" + k, "aria-hidden": "true" }); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SVG[k]}</svg>`; return s; };
  const prov = (id) => id.split("/")[0];
  const nice = (p) => ({ openai: "OpenAI", anthropic: "Anthropic", google: "Google", deepseek: "DeepSeek", xiaomi: "Xiaomi", "z-ai": "Z.ai", moonshotai: "Moonshot", qwen: "Qwen", mistralai: "Mistral", "meta-llama": "Meta", meta: "Meta", nvidia: "NVIDIA", liquid: "Liquid AI", typesafe: "Typesafe", thinkingmachines: "Thinking Machines", tencent: "Tencent", "x-ai": "xAI", cloudflare: "Cloudflare", baseten: "Baseten", perplexity: "Perplexity", microsoft: "Microsoft" })[p] || p;
  const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const ctx = (n) => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + "M" : Math.round(n / 1000) + "K";
  const price = (m) => m.in_per_m == null ? "—" : `$${m.in_per_m} / $${m.out_per_m}`;
  const lanes = () => (typeof LANE_ORDER !== "undefined" ? LANE_ORDER : ["SDR", "SCRAPER", "RESEARCH", "REASONING", "PARSER", "DECISION", "VIDEO"]).filter((l) => l !== "DESIGN");
  const result = (m, l) => (m.passes || []).includes(l) ? "pass" : (m.fails || []).some((f) => f.lane === l) ? "fail" : "none";
  const score = (m) => { const ls = lanes(); return ls.filter((l) => result(m, l) === "pass").length * 10 - ls.filter((l) => result(m, l) === "fail").length; };
  const firstLine = (t) => { t = String(t || "").replace(/\s+/g, " ").trim(); const s = t.split(/(?<=[.!?])\s/)[0] || t; return s.length > 140 ? s.slice(0, 137) + "…" : s; };

  function strip(m) {
    return el("span", { class: "ml-strip", role: "img", "aria-label": lanes().map((l) => `${laneLabel(l)}: ${({ pass: "passed", fail: "failed", none: "not tested" })[result(m, l)]}`).join(", ") },
      lanes().map((l, i) => el("i", { class: "ml-sq " + result(m, l), style: `--i:${i}`, title: `${laneLabel(l)}: ${({ pass: "passed every level", fail: "failed", none: "not tested" })[result(m, l)]}` })));
  }

  function card(m, i) {
    const p = prov(m.id), on = L.pick.includes(m.id), passed = (m.passes || []).filter((l) => l !== "DESIGN").length;
    const reads = MODS.filter(([k]) => (m.input || []).includes(k));
    return el("article", { class: "ml-card" + (on ? " picked" : ""), "data-id": m.id, style: `--d:${Math.min(i, 18) * 35}ms` },
      el("button", { type: "button", class: "ml-open", onclick: () => openModel(m.id), "aria-label": `Open ${m.id}` }),
      el("header", { class: "ml-top" },
        el("i", { class: "ml-logo", style: `--h:${hue(p)}` }, nice(p).slice(0, 1)),
        el("div", { class: "ml-nm" }, el("b", {}, m.name && m.name !== m.id ? String(m.name).split(": ").pop() : m.id.split("/").pop()), el("small", {}, nice(p))),
        el("label", { class: "ml-cmp", title: "Add to compare" }, el("input", { type: "checkbox", checked: on ? true : null, onchange: (e) => togglePick(m.id, e.target.checked) }), el("span", {}, "Compare"))),
      el("p", { class: "ml-desc" }, firstLine(m.description) || "No description from the provider."),
      el("div", { class: "ml-rep" }, el("small", {}, m.benchmarked ? `Our tests · passed ${passed} of ${lanes().length} jobs` : "Our tests · not tested yet"), strip(m)),
      el("dl", { class: "ml-facts" },
        el("div", {}, el("dt", {}, "Price in / out"), el("dd", {}, price(m))),
        el("div", {}, el("dt", {}, "Reads at once"), el("dd", {}, ctx(m.context) + (m.context ? " tokens" : ""))),
        el("div", {}, el("dt", {}, "Reads"), el("dd", { class: "ml-reads" }, el("span", {}, "Text"), reads.map(([k]) => ico(k))))),
      el("footer", { class: "ml-tags" },
        (m.best_for || []).slice(0, 2).map((l) => el("span", { class: "ml-pill best" }, "★ Best value: " + laneLabel(l))),
        m.reference ? el("span", { class: "ml-pill ref" }, "Reference") : null,
        m.feedback?.count ? el("span", { class: "ml-pill" }, `Team ${m.feedback.avg}/5`) : null,
        m.status === "needs" ? el("span", { class: "ml-pill warn" }, "Needs a benchmark") : null,
        m.usage ? el("span", { class: "ml-pill dim" }, "We use it") : null));
  }

  function lrow(m, i) {
    const p = prov(m.id), on = L.pick.includes(m.id);
    return el("div", { class: "ml-lrow" + (on ? " picked" : ""), "data-id": m.id, role: "row", style: `--d:${Math.min(i, 30) * 15}ms` },
      el("button", { type: "button", class: "ml-open", onclick: () => openModel(m.id), "aria-label": `Open ${m.id}` }),
      el("span", { class: "ml-lname" }, el("i", { class: "ml-logo sm", style: `--h:${hue(p)}` }, nice(p).slice(0, 1)),
        el("span", {}, el("b", {}, m.name && m.name !== m.id ? String(m.name).split(": ").pop() : m.id.split("/").pop()), el("small", {}, nice(p)))),
      strip(m),
      el("span", { class: "ml-lnum" }, price(m)),
      el("span", { class: "ml-lnum" }, ctx(m.context)),
      el("span", { class: "ml-reads" }, MODS.filter(([k]) => (m.input || []).includes(k)).map(([k]) => ico(k))),
      el("span", { class: "ml-ltags" }, (m.best_for || []).slice(0, 1).map((l) => el("span", { class: "ml-pill best" }, "★ " + laneLabel(l)))),
      el("label", { class: "ml-cmp", title: "Add to compare" }, el("input", { type: "checkbox", checked: on ? true : null, onchange: (e) => togglePick(m.id, e.target.checked), "aria-label": `Compare ${m.id}` })));
  }
  // the answer without scrolling: the best-value model for each job
  function picks() {
    const all = state.models || [];
    return el("section", { class: "ml-picks", "aria-label": "Best for each job" }, el("h3", {}, "Best for each job"),
      el("div", { class: "ml-pgrid" }, lanes().map((l, i) => {
        const m = all.find((x) => (x.best_for || []).includes(l));
        return el("button", { type: "button", class: "ml-pick", style: `--d:${i * 60}ms`, disabled: m ? null : true, onclick: () => m && openModel(m.id) },
          el("small", {}, laneLabel(l)), el("b", {}, m ? (m.name && m.name !== m.id ? String(m.name).split(": ").pop() : m.id.split("/").pop()) : "—"),
          el("span", {}, m ? `${nice(prov(m.id))} · ${price(m)}` : "no winner yet"));
      })));
  }
  function togglePick(id, on) {
    L.pick = on ? [...new Set([...L.pick, id])].slice(-3) : L.pick.filter((x) => x !== id);
    document.querySelectorAll(".ml-card[data-id], .ml-lrow[data-id]").forEach((c) => {
      const p = L.pick.includes(c.dataset.id); c.classList.toggle("picked", p); const box = c.querySelector(".ml-cmp input"); if (box) box.checked = p; });
    tray();
  }
  function tray() {
    let t = $("#ml-tray");
    if (!L.pick.length) { t?.remove(); return; }
    if (!t) { t = el("div", { id: "ml-tray", class: "ml-tray", role: "region", "aria-label": "Compare" }); document.body.append(t); }
    const all = state.models || [];
    fill(t, el("span", { class: "ml-trayh" }, `Compare ${L.pick.length} of 3`),
      L.pick.map((id) => el("span", { class: "ml-chip" }, id.split("/").pop(), el("button", { type: "button", "aria-label": `Remove ${id}`, onclick: () => togglePick(id, false) }, "✕"))),
      el("button", { type: "button", class: "ml-go", disabled: L.pick.length < 2 ? true : null, onclick: () => compare(L.pick.map((id) => all.find((m) => m.id === id)).filter(Boolean)) }, L.pick.length < 2 ? "Pick one more" : "Compare →"),
      el("button", { type: "button", class: "ml-clear", onclick: () => { [...L.pick].forEach((id) => togglePick(id, false)); } }, "Clear"));
  }
  function compare(ms) {
    const row = (label, f) => el("tr", {}, el("th", {}, label), ms.map((m) => el("td", {}, f(m))));
    const dlg = el("dialog", { class: "ml-dlg", "aria-label": "Compare models" },
      el("div", { class: "ml-dlgh" }, el("b", {}, "Side by side"), el("button", { type: "button", class: "ml-x", "aria-label": "Close", onclick: () => dlg.close() }, "✕")),
      el("div", { class: "ml-dlgb" }, el("table", { class: "ml-ctab" },
        el("thead", {}, el("tr", {}, el("th", {}), ms.map((m) => el("th", {}, el("i", { class: "ml-logo sm", style: `--h:${hue(prov(m.id))}` }, nice(prov(m.id)).slice(0, 1)), " ", m.id.split("/").pop())))),
        el("tbody", {},
          row("Company", (m) => nice(prov(m.id))),
          row("Price in / out per 1M", price),
          row("Reads at once", (m) => ctx(m.context)),
          row("Reads", (m) => el("span", { class: "ml-reads" }, "Text", MODS.filter(([k]) => (m.input || []).includes(k)).map(([k]) => ico(k)))),
          lanes().map((l) => row(laneLabel(l), (m) => { const r = result(m, l); return el("span", { class: "ml-res " + r }, ({ pass: "✓ Passed", fail: "✗ Failed", none: "— Not tested" })[r]); })),
          row("Best value for", (m) => (m.best_for || []).map(laneLabel).join(", ") || "—"),
          row("Our spend, 30 days", (m) => m.usage ? money(m.usage.usd, 2) : "Not used")))));
    dlg.addEventListener("close", () => dlg.remove());
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg); dlg.showModal();
  }

  let host = null, grid = null, tools = null;
  function draw() {
    const all = state.models || [], q = (state.search || "").toLowerCase();
    let list = all.filter((m) => {
      if (q && !(m.id.toLowerCase().includes(q) || nice(prov(m.id)).toLowerCase().includes(q) || String(m.name || "").toLowerCase().includes(q))) return false;
      for (const c of L.cap) if (!(m.input || []).includes(c)) return false;
      if (L.prov && prov(m.id) !== L.prov) return false;
      const ls = lanes(), pass = ls.filter((l) => result(m, l) === "pass").length, fail = ls.filter((l) => result(m, l) === "fail").length;
      if (L.result === "all" && !(m.benchmarked && fail === 0 && pass > 0)) return false;
      if (L.result === "some" && !fail) return false;
      if (L.result === "none" && m.benchmarked) return false;
      return true;
    });
    const by = { score: (a, b) => score(b) - score(a) || (a.in_per_m ?? 1e9) - (b.in_per_m ?? 1e9), cheap: (a, b) => (a.in_per_m ?? 1e9) + (a.out_per_m ?? 0) - ((b.in_per_m ?? 1e9) + (b.out_per_m ?? 0)),
      ctx: (a, b) => (b.context || 0) - (a.context || 0), name: (a, b) => a.id.localeCompare(b.id) };
    list.sort(by[L.sort]);
    grid.className = L.view === "list" ? "ml-list" : "ml-grid";
    const head = L.view === "list" ? el("div", { class: "ml-lrow ml-lhead", role: "row" },
      [["Model", "name"], ["Our 7 jobs", "score"], ["Price in / out", "cheap"], ["Reads at once", "ctx"], ["Reads", null], ["", null], ["Compare", null]].map(([t, k]) =>
        k ? el("button", { type: "button", class: "ml-sortb" + (L.sort === k ? " on" : ""), onclick: () => { L.sort = k; drawTools(); draw(); } }, t, L.sort === k ? " ↓" : "") : el("span", {}, t))) : null;
    const shown = L.view === "list" ? list : list.slice(0, L.shown);
    fill(grid, head, shown.map(L.view === "list" ? lrow : card),
      !list.length ? el("p", { class: "ml-empty" }, "No models match these filters.") : null,
      L.view !== "list" && list.length > L.shown ? el("button", { type: "button", class: "ml-more", onclick: () => { L.shown += 12; draw(); } }, `Show more (${list.length - L.shown} left) · or switch to List`) : null);
    const c = $("#ml-count"); if (c) c.textContent = `${list.length} of ${all.length} models`;
  }
  function drawTools() {
    const all = state.models || [];
    const provs = [...new Set(all.map((m) => prov(m.id)))].sort((a, b) => nice(a).localeCompare(nice(b)));
    const chip = (on, label, onclick, extra) => el("button", { type: "button", class: "ml-fchip" + (on ? " on" : ""), onclick }, extra || null, label);
    fill(tools,
      el("input", { class: "ml-search", type: "search", placeholder: "Search a model or company…", value: state.search || "", "aria-label": "Search", oninput: (e) => { state.search = e.target.value; draw(); } }),
      el("div", { class: "ml-fg", role: "group", "aria-label": "Can read" }, el("small", {}, "Can read"),
        MODS.map(([k, t]) => chip(L.cap.has(k), t, () => { L.cap.has(k) ? L.cap.delete(k) : L.cap.add(k); drawTools(); draw(); }, ico(k)))),
      el("div", { class: "ml-fg", role: "group", "aria-label": "Our tests" }, el("small", {}, "Our tests"),
        [["all", "Passed every job"], ["some", "Failed some"], ["none", "Not tested"]].map(([k, t]) => chip(L.result === k, t, () => { L.result = L.result === k ? "" : k; drawTools(); draw(); }))),
      el("div", { class: "ml-fg" },
        el("select", { class: "ml-sel", "aria-label": "Company", onchange: (e) => { L.prov = e.target.value; draw(); } }, el("option", { value: "" }, "All companies"), provs.map((p) => el("option", { value: p, selected: L.prov === p ? true : null }, nice(p)))),
        el("select", { class: "ml-sel", "aria-label": "Sort", onchange: (e) => { L.sort = e.target.value; draw(); } },
          [["score", "Best test results"], ["cheap", "Cheapest"], ["ctx", "Reads the most at once"], ["name", "Name"]].map(([v, t]) => el("option", { value: v, selected: L.sort === v ? true : null }, t))),
        el("span", { id: "ml-count", class: "ml-count" })),
      el("div", { class: "ml-view", role: "group", "aria-label": "View" }, [["cards", "Cards"], ["list", "List"]].map(([k, t]) =>
        el("button", { type: "button", class: "ml-vb" + (L.view === k ? " on" : ""), "aria-pressed": L.view === k ? "true" : "false", onclick: () => { L.view = k; drawTools(); draw(); } }, t))));
  }

  function build() {
    host = $("#models"); if (!host) return;
    tools = el("div", { class: "ml-tools" }); grid = el("div", { class: "ml-grid" });
    fill(host,
      el("div", { class: "ml-bg", "aria-hidden": "true" }, el("i"), el("i")),
      el("header", { class: "ml-head" }, el("h2", {}, "Model library"),
        el("p", {}, "What each model is, what it can read, and how it did on our tests. Tick up to 3 to compare."),
        el("div", { class: "ml-legend", "aria-hidden": "true" }, el("span", {}, el("i", { class: "ml-sq pass" }), "passed"), el("span", {}, el("i", { class: "ml-sq fail" }), "failed"), el("span", {}, el("i", { class: "ml-sq none" }), "not tested"),
          el("span", { class: "ml-lj" }, "squares = our 7 jobs: " + lanes().map(laneLabel).join(" · ")))),
      tools, grid);
    drawTools(); draw(); tray(); newModels();
    tools.style.top = (document.querySelector(".top")?.offsetHeight || 64) + "px";
  }

  // "New models worth testing" lives in a pop-up; closed, it waits as a small pill in the corner.
  function newModels() {
    const sec = document.getElementById("bench-requests"); if (!sec) return;
    let dlg = document.getElementById("ml-newdlg");
    if (!dlg) {
      dlg = el("dialog", { id: "ml-newdlg", class: "ml-newdlg", "aria-label": "New models worth testing" },
        el("button", { type: "button", class: "ml-x ml-newx", "aria-label": "Close (it stays in the corner)", onclick: () => closeNew() }, "✕"));
      dlg.append(sec);
      dlg.addEventListener("cancel", (e) => { e.preventDefault(); closeNew(); });
      dlg.addEventListener("click", (e) => { if (e.target === dlg) closeNew(); });
      document.body.append(dlg);
    }
    pill();
    const seen = sessionStorage.getItem("ml.newSeen") === "1";
    if (!seen && location.hash.startsWith("#models") && !dlg.open) openNew();
  }
  function count() { return document.querySelectorAll("#bench-queue .tq-card").length || (typeof state !== "undefined" && state.hot?.models?.length) || 0; }
  function openNew() {
    const dlg = document.getElementById("ml-newdlg"); if (!dlg || dlg.open) return;
    sessionStorage.setItem("ml.newSeen", "1");
    document.getElementById("ml-newpill")?.classList.add("gone");
    dlg.classList.remove("shrink"); dlg.showModal();
  }
  function closeNew() {
    const dlg = document.getElementById("ml-newdlg"); if (!dlg?.open) return;
    const done = () => { dlg.close(); dlg.classList.remove("shrink"); pill(true); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
    dlg.classList.add("shrink"); setTimeout(done, 380);
  }
  function pill(bump) {
    let p = document.getElementById("ml-newpill");
    if (!p) { p = el("button", { id: "ml-newpill", type: "button", class: "ml-newpill", onclick: openNew }); document.body.append(p); }
    const n = count();
    fill(p, el("span", { class: "ml-newdot", "aria-hidden": "true" }), el("b", {}, "✦ "), n ? `${n} new models to test` : "New models to test");
    p.classList.toggle("gone", !location.hash.startsWith("#models") || !!document.getElementById("ml-newdlg")?.open);
    if (bump) { p.classList.remove("bump"); void p.offsetWidth; p.classList.add("bump"); }
  }
  window.renderModels = function () { if (!$("#models")) return; if (!grid || !document.body.contains(grid)) build(); else { drawTools(); draw(); } };
  if ((typeof state !== "undefined" && state)?.models?.length) build();
  addEventListener("hashchange", () => {
    if (!location.hash.startsWith("#models")) { $("#ml-tray")?.remove(); const d = document.getElementById("ml-newdlg"); if (d?.open) d.close(); }
    else tray();
    if (document.getElementById("bench-requests")) pill();
  });
  setInterval(() => { if (location.hash.startsWith("#models")) pill(); }, 5000);   // keep the count fresh
})();
