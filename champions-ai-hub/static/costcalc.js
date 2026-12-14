"use strict";
// ---------- Cost calculator (#cost): live total, sliders, presets, breakdown, cheaper alternatives ----------
(function () {
  const C = { model: null, req: 10000, tin: 1500, tout: 300, onlyTested: true, shown: 0, inited: false };
  const PRESETS = [
    ["Chat reply", 800, 250], ["Sales email", 1500, 300], ["Tag or sort a record", 300, 20], ["Read an image", 1600, 200],
    ["Summarise a document", 12000, 600], ["Summarise a call transcript", 8000, 500], ["Translate a page", 2000, 2000],
    ["Write code", 3000, 1500], ["Long report", 40000, 1500],
  ];
  // the person's own jobs, kept in this browser
  const MINE_KEY = "hub.costJobs";
  const mine = () => { try { return JSON.parse(localStorage.getItem(MINE_KEY) || "[]"); } catch { return []; } };
  const saveMine = (a) => { try { localStorage.setItem(MINE_KEY, JSON.stringify(a.slice(0, 20))); } catch {} };
  const tokensOf = (t) => Math.max(1, Math.round((t || "").trim().length / 4));   // ~4 characters per token
  // log-scale sliders: position 0..1000 <-> value
  const SL = { req: [10, 10_000_000], tin: [50, 500_000], tout: [10, 50_000] };
  const toPos = (k, v) => { const [a, b] = SL[k]; return Math.round((Math.log(Math.max(a, Math.min(b, v))) - Math.log(a)) / (Math.log(b) - Math.log(a)) * 1000); };
  const fromPos = (k, p) => { const [a, b] = SL[k]; const v = Math.exp(Math.log(a) + (p / 1000) * (Math.log(b) - Math.log(a))); return nice(v); };
  const nice = (v) => { const m = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1); return Math.max(1, Math.round(v / m) * m); };
  const priced = () => ((typeof state !== "undefined" ? state : null)?.models || []).filter((m) => m.in_per_m != null && m.out_per_m != null && (m.in_per_m > 0 || m.out_per_m > 0));
  const costOf = (m) => C.req * (C.tin * m.in_per_m + C.tout * m.out_per_m) / 1e6;
  const words = (t) => t >= 1500 ? `≈ ${int(Math.round(t * 0.75 / 100) * 100)} words` : `≈ ${int(Math.round(t * 0.75))} words`;
  const usd = (v) => v >= 1000 ? "$" + Math.round(v).toLocaleString("en-US") : v >= 1 ? "$" + v.toFixed(2) : v > 0 ? "$" + v.toFixed(v < 0.01 ? 4 : 3) : "$0";
  const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // the number counts from the old total to the new one
  function countTo(node, to) {
    const from = C.shown || 0; C.shown = to;
    if (reduce() || !isFinite(from)) { node.textContent = usd(to); return; }
    const t0 = performance.now(), dur = 450;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - (1 - k) ** 3; node.textContent = usd(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  function slider(k, label, unit, hint) {
    const num = el("input", { class: "cc-num", type: "number", min: SL[k][0], max: SL[k][1], value: C[k], "aria-label": label });
    const rng = el("input", { class: "cc-range", type: "range", min: 0, max: 1000, value: toPos(k, C[k]), "aria-label": label + " (slider)" });
    const sub = el("small", { class: "cc-hint" }, hint ? hint(C[k]) : "");
    const paint = () => rng.style.setProperty("--p", rng.value / 10 + "%");
    rng.addEventListener("input", () => { C[k] = fromPos(k, +rng.value); num.value = C[k]; paint(); sub.textContent = hint ? hint(C[k]) : ""; markCustom(); update(); });
    num.addEventListener("input", () => { const v = Math.max(0, +num.value || 0); C[k] = v; rng.value = toPos(k, v || 1); paint(); sub.textContent = hint ? hint(v) : ""; markCustom(); update(); });
    paint();
    const row = el("div", { class: "cc-sl" }, el("div", { class: "cc-slh" }, el("label", {}, label), el("span", { class: "cc-numwrap" }, num, el("span", {}, unit))), rng, sub);
    row.sync = () => { num.value = C[k]; rng.value = toPos(k, C[k] || 1); paint(); sub.textContent = hint ? hint(C[k]) : ""; };
    return row;
  }

  let els = null;
  function markCustom() { els?.presets.querySelectorAll(".cc-pre").forEach((b) => b.classList.toggle("on", false)); }

  function build() {
    const root = $("#cost-body"); if (!root) return;
    const models = priced().sort((a, b) => (b.usage?.usd || 0) - (a.usage?.usd || 0) || a.id.localeCompare(b.id));
    if (!models.length) { fill(root, el("p", { class: "muted" }, "Loading prices…")); return; }
    if (!C.model || !models.some((m) => m.id === C.model)) {
      const top = models.find((m) => m.usage) || models[0];
      C.model = top.id;
      if (top.usage) { C.req = top.usage.requests || C.req; C.tin = Math.round(top.usage.avg_in_tokens) || C.tin; C.tout = Math.round(top.usage.avg_out_tokens) || C.tout; }
    }
    const pick = el("select", { class: "input cc-pick", "aria-label": "Model" },
      el("optgroup", { label: "Used by the team" }, models.filter((m) => m.usage).map((m) => el("option", { value: m.id }, short(m.id)))),
      el("optgroup", { label: "All models" }, models.filter((m) => !m.usage).map((m) => el("option", { value: m.id }, m.id))));
    pick.value = C.model;
    pick.addEventListener("change", () => { C.model = pick.value; update(); });

    const presets = el("div", { class: "cc-pres", role: "group", "aria-label": "Typical workloads" });
    const form = el("div", { class: "cc-own", hidden: true });
    const drawPresets = (selName) => {
      fill(presets,
        el("button", { type: "button", class: "cc-pre", "data-team": "1", onclick: (e) => useTeam(e.currentTarget) }, "Our real usage"),
        PRESETS.map(([t, i, o]) => el("button", { type: "button", class: "cc-pre", onclick: (e) => { C.tin = i; C.tout = o; sync(); on(e.currentTarget); update(); } }, t)),
        mine().map((j, k) => el("span", { class: "cc-pre mine" + (j.name === selName ? " on" : "") },
          el("button", { type: "button", class: "cc-mine", title: `${int(j.tin)} tokens in, ${int(j.tout)} out${j.req ? `, ${int(j.req)} a month` : ""}`,
            onclick: (e) => { C.tin = j.tin; C.tout = j.tout; if (j.req) C.req = j.req; sync(); on(e.currentTarget.parentElement); update(); } }, j.name),
          el("button", { type: "button", class: "cc-del", "aria-label": `Delete ${j.name}`, onclick: () => { const a = mine(); a.splice(k, 1); saveMine(a); drawPresets(); } }, "✕"))),
        el("button", { type: "button", class: "cc-pre add", onclick: openForm }, "+ Your own job"));
    };
    const openForm = () => {
      const name = el("input", { class: "input", placeholder: "e.g. Invoice check", maxlength: 40 });
      const exIn = el("textarea", { class: "input", rows: 3, placeholder: "Paste an example of what you'd send (prompt + any document text)…" });
      const exOut = el("textarea", { class: "input", rows: 2, placeholder: "Paste an example of the reply you'd expect…" });
      const tin = el("input", { class: "input", type: "number", min: 1, value: C.tin }), tout = el("input", { class: "input", type: "number", min: 1, value: C.tout });
      const req = el("input", { class: "input", type: "number", min: 1, value: C.req });
      const measured = el("small", { class: "cc-hint" });
      const measure = () => {
        if (exIn.value.trim()) tin.value = tokensOf(exIn.value);
        if (exOut.value.trim()) tout.value = tokensOf(exOut.value);
        measured.textContent = exIn.value.trim() || exOut.value.trim() ? `Measured: about ${int(+tin.value)} tokens in, ${int(+tout.value)} out. Nothing you paste leaves this page.` : "";
      };
      exIn.addEventListener("input", measure); exOut.addEventListener("input", measure);
      const msg = el("small", { class: "cc-hint", role: "status" });
      form.hidden = false;
      fill(form,
        el("div", { class: "cc-ownh" }, el("b", {}, "Your own job"), el("button", { type: "button", class: "cc-del", "aria-label": "Close", onclick: () => { form.hidden = true; } }, "✕")),
        el("label", {}, "Name", name),
        el("p", { class: "cc-hint" }, "Paste a real example and we'll measure it, or type the sizes below."),
        el("label", {}, "Example of what you send", exIn), el("label", {}, "Example of the reply", exOut), measured,
        el("div", { class: "cc-own3" }, el("label", {}, "Tokens in", tin), el("label", {}, "Tokens out", tout), el("label", {}, "Requests a month", req)),
        el("div", { class: "cc-ownb" }, el("button", { type: "button", class: "btn btn-primary", onclick: () => {
          const n = name.value.trim(); if (!n) { msg.textContent = "Give it a name first."; name.focus(); return; }
          const j = { name: n.slice(0, 40), tin: Math.max(1, +tin.value || 1), tout: Math.max(1, +tout.value || 1), req: Math.max(1, +req.value || 1) };
          const a = mine().filter((x) => x.name !== j.name); a.push(j); saveMine(a);
          C.tin = j.tin; C.tout = j.tout; C.req = j.req; sync(); form.hidden = true; drawPresets(j.name); update();
        } }, "Save job"), msg));
      name.focus();
    };
    setTimeout(() => drawPresets());
    const on = (b) => { presets.querySelectorAll(".cc-pre").forEach((x) => x.classList.toggle("on", x === b)); };
    const useTeam = (b) => { const m = priced().find((x) => x.id === C.model); if (!m?.usage) { b.title = "The team hasn't used this model in the last 30 days"; b.classList.add("shake"); setTimeout(() => b.classList.remove("shake"), 400); return; }
      C.req = m.usage.requests; C.tin = Math.round(m.usage.avg_in_tokens); C.tout = Math.round(m.usage.avg_out_tokens); sync(); on(b); update(); };

    const sReq = slider("req", "Requests per month", "", (v) => `≈ ${int(Math.round(v / 30))} a day`);
    const sIn = slider("tin", "Text sent in, per request", "tokens", words);
    const sOut = slider("tout", "Text written back, per request", "tokens", words);
    const sync = () => [sReq, sIn, sOut].forEach((s) => s.sync());

    const total = el("b", { class: "cc-total" }, "$0");
    const per = el("div", { class: "cc-per" });
    const pie = el("div", { class: "cc-pie" });
    const alts = el("div", { class: "cc-alts" });
    const tog = el("div", { class: "cc-seg", role: "group", "aria-label": "Which models to compare" },
      el("button", { type: "button", class: "cc-segb on", onclick: (e) => { C.onlyTested = true; seg(e); } }, "Tested by us"),
      el("button", { type: "button", class: "cc-segb", onclick: (e) => { C.onlyTested = false; seg(e); } }, "All models"));
    const seg = (e) => { tog.querySelectorAll(".cc-segb").forEach((b) => b.classList.toggle("on", b === e.currentTarget)); update(); };
    const current = el("div", { class: "cc-cur" });

    els = { pick, presets, total, per, pie, alts, current, sync };
    fill(root,
      el("div", { class: "cc-bg", "aria-hidden": "true" }, el("i"), el("i")),
      el("div", { class: "cc-head" }, el("h2", {}, "Cost calculator"), el("p", { class: "muted" }, "Slide the numbers. See the monthly bill, and what the same work costs on other models.")),
      el("div", { class: "cc-grid" },
        el("section", { class: "cc-card cc-in", "aria-label": "Your workload" },
          el("div", { class: "cc-field" }, el("label", {}, "Model"), pick, current),
          el("div", { class: "cc-field" }, el("label", {}, "Start from a typical job"), presets, form),
          sReq, sIn, sOut,
          el("p", { class: "cc-note" }, "1,000 tokens ≈ 750 words. Thinking models also bill their hidden reasoning as output, so real bills can be higher.")),
        el("section", { class: "cc-card cc-out", "aria-label": "Monthly cost" },
          el("small", { class: "cc-lbl" }, "Estimated monthly bill"), total, per,
          el("div", { class: "cc-split" }, pie),
          el("div", { class: "cc-altsh" }, el("b", {}, "Same work on other models"), tog), alts)));
    C.inited = true;
    setTimeout(() => { if (models.find((x) => x.id === C.model)?.usage) presets.querySelector("[data-team]")?.classList.add("on"); });
    update();
  }

  function donut(parts) {
    const total = parts.reduce((s, p) => s + p.v, 0) || 1, r = 15.915, ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"); svg.setAttribute("viewBox", "0 0 42 42"); svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", parts.map((p) => `${p.label}: ${usd(p.v)}`).join(", "));
    let at = 25;
    for (const p of parts) {
      if (!p.v) continue;
      const len = (p.v / total) * 100, c = document.createElementNS(ns, "circle");
      for (const [k, v] of Object.entries({ cx: 21, cy: 21, r, fill: "none", "stroke-width": 7, "stroke-dasharray": `${Math.max(.01, len - .8)} ${100 - len + .8}`, "stroke-dashoffset": at })) c.setAttribute(k, v);
      c.style.stroke = p.color; at -= len;
      const t = document.createElementNS(ns, "title"); t.textContent = `${p.label}: ${usd(p.v)} (${Math.round(len)}%)`; c.append(t); svg.append(c);
    }
    return svg;
  }

  function update() {
    if (!els) return;
    const all = priced(), m = all.find((x) => x.id === C.model); if (!m) return;
    const inC = C.req * C.tin * m.in_per_m / 1e6, outC = C.req * C.tout * m.out_per_m / 1e6, tot = inC + outC;
    countTo(els.total, tot);
    fill(els.per,
      el("span", {}, el("b", {}, usd(tot / 30)), " a day"),
      el("span", {}, el("b", {}, usd(tot * 12)), " a year"),
      el("span", {}, el("b", {}, usd(C.req ? tot / C.req * 1000 : 0)), " per 1,000 requests"));
    fill(els.current,
      el("span", { class: "cc-chip" }, `$${m.in_per_m} in · $${m.out_per_m} out per 1M tokens`),
      el("span", { class: "cc-chip " + (m.benchmarked ? (m.passes?.length ? "ok" : "bad") : "") }, m.benchmarked ? (m.passes?.length ? `✓ Passed ${m.passes.length} of our jobs` : "✗ Passed none of our jobs") : "Not tested by us"),
      m.usage ? el("span", { class: "cc-chip" }, `We spent ${money(m.usage.usd, 2)} last 30 days`) : null);
    const parts = [{ label: "Reading (input)", v: inC, color: "var(--cc-a)" }, { label: "Writing (output)", v: outC, color: "var(--cc-b)" }];
    fill(els.pie, el("div", { class: "cc-donut" }, donut(parts)),
      el("ul", { class: "cc-leg" }, parts.map((p) => el("li", {}, el("i", { style: `background:${p.color}` }), el("span", {}, p.label), el("b", {}, usd(p.v)), el("small", {}, tot ? Math.round(p.v / tot * 100) + "%" : "0%")))));
    // alternatives: cheapest options for the same work; tested ones must pass at least as many jobs as a useful bar (5)
    const pool = all.filter((x) => x.id !== m.id && (!C.onlyTested || (x.benchmarked && (x.passes?.length || 0) >= 5)))
      .map((x) => ({ x, c: costOf(x) })).sort((a, b) => a.c - b.c).slice(0, 7);
    const rows = [{ x: m, c: tot, me: true }, ...pool].sort((a, b) => a.c - b.c);
    const max = Math.max(...rows.map((r) => r.c)) || 1;
    fill(els.alts, rows.map((r, i) => {
      const save = tot - r.c, pct = tot ? Math.round(save / tot * 100) : 0;
      return el("button", { type: "button", class: "cc-alt" + (r.me ? " me" : ""), style: `--d:${i * 45}ms`, disabled: r.me ? true : null,
        onclick: () => { C.model = r.x.id; els.pick.value = r.x.id; update(); }, title: r.me ? "Your current choice" : `Switch to ${r.x.id}` },
        el("span", { class: "cc-an" }, el("b", {}, short(r.x.id)), el("small", {}, r.me ? "your choice" : r.x.benchmarked ? `passed ${r.x.passes?.length || 0} jobs` : "not tested")),
        el("span", { class: "cc-ab" }, el("i", { style: `width:${Math.max(2, r.c / max * 100)}%` })),
        el("span", { class: "cc-av" }, el("b", {}, usd(r.c)),
          r.me ? null : save > 0.005 ? el("small", { class: "save" }, `save ${usd(save)} (${pct}%)`) : save < -0.005 ? el("small", { class: "more" }, `+${usd(-save)}`) : el("small", {}, "same")));
    }));
  }

  window.drawCost = () => { if (!C.inited || !$("#cost-body")?.childElementCount) build(); else update(); };
  window.costPreset = (m) => { C.model = m.id; if (m.usage) { C.req = m.usage.requests; C.tin = Math.round(m.usage.avg_in_tokens); C.tout = Math.round(m.usage.avg_out_tokens); } C.inited = false; build(); };
})();
