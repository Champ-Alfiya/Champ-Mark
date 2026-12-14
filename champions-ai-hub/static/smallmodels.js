"use strict";
// ---------- Small, quantized & multimodal models (tab #small) ----------
// Explains quantization and multimodal models in plain words, shows our own test results, and helps people pick.
(function () {
  const SM = { data: null, loading: null, catFilter: "all", catQ: "", catShow: 12 };

  // Precision ladder. bits = average bits per weight (Q4_K_M etc. mix a few higher-precision layers, hence ~4.8).
  const PRECISIONS = [
    { id: "fp16", name: "FP16 / BF16", bits: 16, note: "The original. Biggest and slowest.", q: 5 },
    { id: "q8", name: "Q8 / FP8", bits: 8.5, note: "Half the size. Practically no quality loss.", q: 5 },
    { id: "q6", name: "Q6", bits: 6.6, note: "Very close to the original.", q: 4 },
    { id: "q5", name: "Q5", bits: 5.7, note: "Small loss, rarely noticed.", q: 4 },
    { id: "q4", name: "Q4 (e.g. Q4_K_M)", bits: 4.8, note: "The usual sweet spot: about a third of the size, small loss.", q: 3 },
    { id: "q3", name: "Q3", bits: 3.9, note: "Noticeable mistakes start, especially in small models.", q: 2 },
    { id: "q2", name: "Q2", bits: 2.9, note: "Last resort. Often breaks formats and maths.", q: 1 },
  ];

  // Open-weight multimodal models people ask about. Sizes from the model cards; "fits" is estimated, not tested.
  let LOCAL = [];   // open-weight models, from /api/small (server keeps the one list)

  const MOD_LABEL = { image: "Images", file: "PDFs & files", audio: "Audio", video: "Video", text: "Text" };
  const SVG = {
    image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    audio: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
    text: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    coin: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2"/>',
    bolt: '<path d="M13 3 4 14h7l-1 7 9-11h-7z"/>',
    cloud: '<path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/>',
    laptop: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M19 19v2H6"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  };
  const ico = (k, cls = "") => { const s = el("span", { class: "sm-ico " + cls, "aria-hidden": "true" }); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SVG[k]}</svg>`; return s; };
  const MOD_ICON = { image: "image", file: "file", audio: "audio", video: "video", text: "text" };
  const GROUP_LABEL = { docs: "Documents & images", screens: "Screenshots", pdf: "PDFs", audio: "Audio", video: "Video", photos: "Photos", sheets: "Spreadsheets & CSV" };
  const GROUP_FOR_INPUT = { image: ["docs", "screens", "photos"], file: ["pdf", "sheets"], audio: ["audio"], video: ["video"] };

  const gb = (b, bits) => b * bits / 8 * 1.1 + 0.4;   // weights + ~10% + runtime/vision encoder
  const pct = (x) => x == null ? "—" : Math.round(x * 100) + "%";
  const fmtGb = (x) => x < 10 ? x.toFixed(1) + " GB" : Math.round(x) + " GB";
  const pricePerM = (x) => x == null ? "—" : x === 0 ? "free" : "$" + (x < 1 ? x.toFixed(2) : x.toFixed(x < 10 ? 2 : 0));
  const modChips = (ins) => el("span", { class: "sm-mods" }, ["image", "file", "audio", "video"].map((k) =>
    el("span", { class: `sm-mod m-${k}` + (ins.includes(k) ? " on" : ""), title: (ins.includes(k) ? "Reads " : "Does not read ") + MOD_LABEL[k].toLowerCase() }, ico(k))));
  // The page is a learning module: numbered chapters, each ending with a takeaway and a link to the next one.
  const CHAPTERS = [
    ["sm-find", "Pick a model", "Start from the job, not the model name. Our own test results decide.", "target", "blue"],
    ["sm-mr", "How models did on our files", "Most models ace clean documents; audio and video separate them.", "file", "aqua"],
    ["sm-qr", "Does shrinking hurt?", "8-bit and 4-bit copies kept almost all their quality on our work.", "bolt", "yellow"],
    ["sm-local", "Run one yourself", "A 2–3B model at 4-bit fits on an 8 GB laptop and never sends data out.", "laptop", "magenta"],
    ["sm-cat", "Explore every model", "Two in three models can now read more than text.", "spark", "blue"],
    ["sm-quiz", "Check what you learned", null, "book", "aqua"],
  ];
  const chapterNo = (id) => CHAPTERS.findIndex((c) => c[0] === id);
  const goTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  const card = (id, _eyebrow, title, intro, ...kids) => {
    const i = chapterNo(id), take = CHAPTERS[i]?.[2];
    const [, , , icon, tone] = CHAPTERS[i] || [];
    return el("section", { class: `sm-ch tone-${tone || "blue"}`, id, "aria-labelledby": id + "-t" },
      el("div", { class: "sm-chb" },
        el("h3", { id: id + "-t" }, title), intro ? el("p", { class: "sm-intro" }, intro) : null, ...kids,
        take ? el("p", { class: "sm-take2" }, el("b", {}, "Key takeaway "), take) : null));
  };

  // Donut chart: parts of one whole. 2px surface gaps between slices, legend with numbers (never colour alone),
  // hover title on each slice, and a centre label.
  const RAMP = ["var(--sm-c0)", "var(--sm-c1)", "var(--sm-c2)", "var(--sm-c3)"];   // ordinal: text only -> reads the most
  function donut(parts, { size = 150, center, sub, label } = {}) {
    const total = parts.reduce((s, p) => s + p.value, 0) || 1, r = 15.915, ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 42 42"); svg.setAttribute("width", size); svg.setAttribute("height", size);
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label || parts.map((p) => `${p.label}: ${p.value}`).join(", "));
    const ring = document.createElementNS(ns, "circle");
    Object.entries({ cx: 21, cy: 21, r, fill: "none", stroke: "var(--tint)", "stroke-width": 6 }).forEach(([k, v]) => ring.setAttribute(k, v));
    svg.append(ring);
    let at = 25;   // start at 12 o'clock
    const gap = parts.filter((p) => p.value > 0).length > 1 ? 0.6 : 0;
    for (const p of parts) {
      if (!p.value) continue;
      const len = (p.value / total) * 100, c = document.createElementNS(ns, "circle");
      Object.entries({ cx: 21, cy: 21, r, fill: "none", stroke: p.color, "stroke-width": 6, "stroke-dasharray": `${Math.max(0.01, len - gap)} ${100 - len + gap}`, "stroke-dashoffset": at, class: "sm-slice" })
        .forEach(([k, v]) => c.setAttribute(k, v));
      c.style.stroke = p.color;   // CSS variables only work through style, not the attribute
      const t = document.createElementNS(ns, "title"); t.textContent = `${p.label}: ${p.value} (${Math.round(len)}%)`; c.append(t);
      svg.append(c); at -= len;
    }
    return el("div", { class: "sm-donut", style: `--s:${size}px` }, svg,
      center != null ? el("div", { class: "sm-dc" }, el("b", {}, center), sub ? el("small", {}, sub) : null) : null);
  }
  const legend = (parts, total) => el("ul", { class: "sm-dl" }, parts.map((p) => el("li", {},
    el("i", { style: `background:${p.color}` }), el("span", {}, p.label), el("b", {}, int(p.value)), el("small", {}, Math.round((p.value / (total || 1)) * 100) + "%"))));
  // single share of a whole, e.g. "30% of the original size"
  const share = (v, max, color, center, sub, label) => donut([{ label, value: v, color }, { label: "rest", value: Math.max(0, max - v), color: "transparent" }], { size: 92, center, sub, label: `${label}: ${center}` });

  async function load() {
    if (SM.data) return SM.data;
    SM.loading ??= api("/api/small").then((d) => { LOCAL = d.local || []; return (SM.data = d); }).finally(() => (SM.loading = null));
    return SM.loading;
  }

  async function drawSmall() {
    const root = $("#small-body"); if (!root) return;
    if (!SM.data) fill(root, el("div", { class: "card sm-skel" }, "Loading the models and our test results…"));
    let d;
    try { d = await load(); } catch { fill(root, el("div", { class: "card" }, "Could not load this page. Refresh to try again.")); return; }
    fill(root, el("div", { class: "sm-bg", "aria-hidden": "true" }, el("i", { class: "b1" }), el("i", { class: "b2" }), el("i", { class: "b3" })), hero(d), rail(), finder(d), multiResults(d), quantResults(d), localModels(), catalog(d), quiz());
    watchRail();
    // chapters slide in as they come on screen
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" });
    root.querySelectorAll(".sm-ch").forEach((c) => io.observe(c));
    learnNudge();
  }

  // ---------- Learn pop-up: explainers + videos, opened on demand ----------
  // Videos load only when clicked (privacy-friendly youtube-nocookie, no tracking before play).
  const VIDEOS = {
    multimodal: [["EtEOFR3Sp74", "What is Multi Modal AI – An Easy Explanation For Anyone", "Bernard Marr"], ["Wxk4mzNT6SU", "What is Multimodal AI? Explained in 5 Minutes", "CodeCraft Academy"]],
    quant: [["qqN63hbziaI", "What is LLM quantization?", "Airtrain AI"], ["lC88Xo24x8c", "Quantization: How to Run LLMs That Shouldn't Fit on Your Hardware", "Ebenezer Don"]],
  };
  const video = ([id, title, by]) => {
    const box = el("div", { class: "sm-vid" });
    const play = el("button", { type: "button", class: "sm-vidbtn", "aria-label": `Play video: ${title}`, onclick: () => fill(box,
      el("iframe", { src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`, title, allow: "autoplay; encrypted-media; picture-in-picture", allowfullscreen: true, loading: "lazy" })) },
      el("img", { src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, alt: "", loading: "lazy" }), el("span", { class: "sm-play", "aria-hidden": "true" }, "▶"));
    fill(box, play);
    return el("figure", { class: "sm-vfig" }, box, el("figcaption", {}, el("b", {}, title), el("small", {}, `${by} · YouTube`)));
  };
  function openLearn(tab = "multimodal") {
    try { localStorage.setItem("hub.learnSeen", "1"); } catch {}
    $(".sm-nudge")?.remove();
    let dlg = $("#sm-learn");
    if (!dlg) {
      const panes = { multimodal: el("div", { class: "sm-lpane" }), quant: el("div", { class: "sm-lpane" }), glossary: el("div", { class: "sm-lpane" }) };
      const tabs = [["multimodal", "Multimodal"], ["quant", "Quantization"], ["glossary", "Glossary"]];
      const bar = el("div", { class: "sm-tabs", role: "tablist", "aria-label": "Learn" }, tabs.map(([k, t]) => el("button", { type: "button", role: "tab", class: "sm-tab", "data-k": k, onclick: () => show(k) }, t)));
      const show = (k) => {
        bar.querySelectorAll(".sm-tab").forEach((b) => { const on = b.dataset.k === k; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
        for (const [kk, p] of Object.entries(panes)) {
          p.hidden = kk !== k;
          if (kk === k && !p.childElementCount) {   // build on first open
            if (k === "multimodal") fill(p, el("div", { class: "sm-vids" }, VIDEOS.multimodal.map(video)), multiExplain(SM.data || {}));
            if (k === "quant") fill(p, el("div", { class: "sm-vids" }, VIDEOS.quant.map(video)), quantExplain());
            if (k === "glossary") fill(p, glossary());
          }
        }
        dlg.querySelector(".sm-lbody").scrollTop = 0;
      };
      dlg = el("dialog", { id: "sm-learn", class: "sm-learn", "aria-labelledby": "sm-learn-t" },
        el("div", { class: "sm-lhead2" }, el("div", {}, el("p", { class: "sm-eyebrow" }, "Learn the basics · 2–5 min"), el("h3", { id: "sm-learn-t" }, "Multimodal & quantized models, explained")),
          el("button", { type: "button", class: "sm-x", "aria-label": "Close", onclick: () => dlg.close() }, "✕")),
        bar, el("div", { class: "sm-lbody" }, Object.values(panes)),
        el("p", { class: "sm-lfoot2 small muted" }, "Open this again any time from Learn the basics at the top of the page."));
      dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });   // click outside closes
      // closing stops any playing video: that pane is rebuilt (with thumbnails) next time it opens
      dlg.addEventListener("close", () => Object.values(panes).forEach((p) => { if (p.querySelector("iframe")) p.replaceChildren(); }));
      dlg.show = show;
      document.body.append(dlg);
    }
    dlg.showModal(); dlg.show(tab);
  }
  // A one-time, dismissible hint for first-time visitors. Never comes back after ✕ or after opening Learn once.
  function learnNudge() {
    let seen = false; try { seen = !!localStorage.getItem("hub.learnSeen"); } catch {}
    if (seen || $(".sm-nudge")) return;
    const n = el("aside", { class: "sm-nudge", role: "complementary", "aria-label": "Learn the basics" },
      el("button", { type: "button", class: "sm-x small", "aria-label": "Dismiss", onclick: () => { try { localStorage.setItem("hub.learnSeen", "1"); } catch {} n.remove(); } }, "✕"),
      el("b", {}, "New to multimodal models?"), el("span", { class: "small" }, "A 2-minute intro with videos: what multimodal and quantized mean."),
      el("button", { type: "button", class: "btn btn-primary btn-small", onclick: () => openLearn("multimodal") }, "Show me"));
    document.body.append(n);
    const off = () => { if (!document.body.contains(n)) return removeEventListener("hashchange", off); if (!/^#(small|multimodal)/.test(location.hash)) n.remove(); };
    addEventListener("hashchange", off);
  }
  window.openLearn = openLearn;

  // ---------- hero ----------
  function hero(d) {
    return el("div", { class: "sm-top" },
      el("h2", {}, "Multimodal models"),
      el("button", { type: "button", class: "btn btn-ghost sm-learnbtn", onclick: () => openLearn("multimodal") }, ico("book"), "Learn the basics"));
  }
  // chapter rail: sticky, highlights where you are, fills as you scroll
  function rail() {
    return el("nav", { class: "sm-rail", "aria-label": "Chapters" },
      el("div", { class: "sm-railin" }, CHAPTERS.map(([id, t], i) => el("button", { type: "button", class: "sm-rl", "data-ch": id, onclick: () => goTo(id) },
        el("span", {}, t)))),
      el("span", { class: "sm-railbar", "aria-hidden": "true" }, el("i")));
  }
  function watchRail() {
    if (SM.railOn) return; SM.railOn = true;
    const upd = () => {
      const r = $(".sm-rail"); if (!r || $("#tab-small")?.hidden) return;
      r.style.top = (document.querySelector(".top")?.offsetHeight || 64) + "px";   // sit right under the site header
      const chs = CHAPTERS.map(([id]) => document.getElementById(id)).filter(Boolean);
      if (!chs.length) return;
      const top = chs[0].getBoundingClientRect().top + scrollY - 200, end = chs.at(-1).getBoundingClientRect().bottom + scrollY - innerHeight;
      r.querySelector(".sm-railbar i").style.width = Math.max(0, Math.min(100, ((scrollY - top) / Math.max(1, end - top)) * 100)) + "%";
      let cur = chs[0].id; for (const c of chs) if (c.getBoundingClientRect().top < 220) cur = c.id;
      r.querySelectorAll(".sm-rl").forEach((b) => b.classList.toggle("on", b.dataset.ch === cur));
    };
    addEventListener("scroll", upd, { passive: true }); setTimeout(upd, 50);
  }
  // final chapter: a quiz like Google's: one question at a time, score at the end, then a fresh set
  const QBANK = [
    ["A 4-bit (Q4) copy of a model is about what size of the original?", ["Half", "About a third", "A tenth"], 1, "About 30%: 4.8 bits instead of 16."],
    ["Which kind of input usually costs the most to send?", ["Images", "PDFs", "Video"], 2, "Video: many frames, so many tokens. Trim it first."],
    ["Can LFM3-VL 2B run on an 8 GB Mac?", ["Yes, even at Q8", "Only in the cloud", "No"], 0, "Yes: about 2.7 GB at Q8, 1.7 GB at Q4."],
    ["What does \"multimodal\" mean?", ["It runs on many computers", "It reads more than text: images, audio, video", "It speaks many languages"], 1, "Multi-modal = many kinds of input."],
    ["Which precision is usually the best balance of size and quality?", ["Q2", "Q4", "Q8 only"], 1, "Q4 (like Q4_K_M) is the common sweet spot; Q8 when you can afford it."],
    ["What does a model lose first when squeezed too hard (Q3, Q2)?", ["Its colours", "Exact details: digits, JSON, maths", "Nothing at all"], 1, "Heavy quantization breaks precise things first."],
    ["Which models lose more quality from quantization?", ["Small ones (1–3B)", "Big ones (70B)", "Both the same"], 0, "Small models have less to spare, so test them at Q8 and Q4."],
    ["On our precision test, how did Q4 copies do?", ["Failed most tests", "Lost at most one of 7 tests", "Were never tested"], 1, "Q4 lost at most one test on the three models we ran."],
    ["What is GGUF?", ["A quantization method", "A file format for running models locally", "A cloud provider"], 1, "GGUF packs a model for llama.cpp, Ollama and LM Studio."],
    ["What's the main reason to run a small model on your own computer?", ["It's always smarter", "Data never leaves the building", "It reads more file types"], 1, "Privacy and no per-use bill; quality is usually lower than big cloud models."],
    ["\"30B-A3B\" means…", ["30 billion parameters, 3 billion active per word", "30 GB, 3 GB free", "Version 30, build 3"], 0, "Mixture of experts: fast like 3B, but needs memory for 30B."],
    ["What turns an image into something the language model can read?", ["An encoder", "A compressor", "A printer driver"], 0, "The encoder converts pictures or sound into tokens."],
    ["Which model is the most accurate AND cheapest on our image tests?", ["Claude Haiku 5.5", "Gemini 4 Neon", "GPT-4o mini"], 0, "Haiku 5.5: 100% right at about $0.16 per 1,000 files."],
    ["What is Liquid AI's LFM3-Omni 2B for?", ["Only text chat", "Text, images, video and audio in one small model", "Generating videos"], 1, "Omni = all kinds of input, text or speech out."],
    ["Which format is fastest for running models on an Apple Mac?", ["MLX", "ONNX", "AWQ"], 0, "MLX is Apple's format for Apple Silicon."],
    ["What should you do before trusting a small local model?", ["Nothing, it's fine", "Try 10 real examples and compare", "Only check its download count"], 1, "None of the local LFM models are tested on our work yet."],
    ["Why can't some models answer about a voicemail?", ["They're offline", "They can't hear audio", "Voicemails are too short"], 1, "A model only reads the inputs it was built for; look at the icons."],
    ["In our tests, a task \"passes\" when…", ["It's right once", "It's right in all 3 runs", "Most people like it"], 1, "We use pass^3: right every time, not just once."],
  ];
  // a small, quick burst of coloured dots from a button (skipped when motion is reduced)
  function confetti(from) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !from) return;
    const r = from.getBoundingClientRect(), cols = ["var(--c-image)", "var(--c-file)", "var(--c-audio)", "var(--c-video)"];
    for (let i = 0; i < 18; i++) {
      const d = el("i", { class: "sm-conf", style: `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;background:${cols[i % 4]};--dx:${(Math.random() - .5) * 260}px;--dy:${-60 - Math.random() * 140}px;--r:${Math.random() * 540}deg` });
      document.body.append(d); setTimeout(() => d.remove(), 900);
    }
  }
  function quiz() {
    const SET = 5, body = el("div", { class: "sm-qz", "aria-live": "polite" });
    const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    let round = 0, best = 0;
    const start = () => {
      round++;
      // prefer questions not seen in the last round
      const seen = new Set(SM.quizSeen || []);
      const pool = shuffle(QBANK.filter((q) => !seen.has(q[0]))).concat(shuffle(QBANK.filter((q) => seen.has(q[0]))));
      const qs = pool.slice(0, SET).map(([q, opts, right, why]) => {
        const order = shuffle(opts.map((o, i) => i));
        return { q, opts: order.map((i) => opts[i]), right: order.indexOf(right), why };
      });
      SM.quizSeen = qs.map((x) => x.q);
      let n = 0, score = 0;
      const ask = () => {
        const Q = qs[n], fb = el("p", { class: "sm-qfb" }), next = el("button", { type: "button", class: "btn btn-primary sm-qnext", hidden: true }, n === SET - 1 ? "See my score" : "Next question →");
        next.addEventListener("click", () => { n++; n < SET ? ask() : finish(); });
        fill(body,
          el("div", { class: "sm-qtop" }, el("span", { class: "sm-qdots", "aria-label": `Question ${n + 1} of ${SET}` }, qs.map((_, i) => el("i", { class: i < n ? "done" : i === n ? "cur" : "" })))),
          el("h4", { class: "sm-qh" }, Q.q),
          el("div", { class: "sm-qopts" }, Q.opts.map((o, oi) => el("button", { type: "button", class: "sm-qo", onclick: (e) => {
            if (body.dataset.locked === "1") return; body.dataset.locked = "1";
            const ok = oi === Q.right; if (ok) score++;
            body.querySelectorAll(".sm-qo").forEach((b, k) => { b.classList.add(k === Q.right ? "right" : k === oi ? "wrong" : "dim"); b.setAttribute("aria-disabled", "true"); });
            fb.textContent = (ok ? "✓ Correct. " : "✗ Not quite. ") + Q.why;
            if (ok) confetti(e.currentTarget);
            next.hidden = false; next.focus();
          } }, el("span", {}, o)))),
          fb, next);
        body.dataset.locked = "0";
      };
      const finish = () => {
        best = Math.max(best, score);
        const pc = Math.round((score / SET) * 100);
        const msg = score === SET ? "Perfect! You've got it." : score >= SET - 1 ? "Great job, almost perfect." : score >= SET / 2 ? "Good start. One more round?" : "Worth a quick refresher.";
        fill(body, el("div", { class: "sm-qend" },
          donut([{ label: "right", value: score, color: "var(--ok)" }, { label: "wrong", value: SET - score, color: "var(--sm-c0)" }], { size: 140, center: `${score}/${SET}`, sub: `${pc}%`, label: `You scored ${score} of ${SET}` }),
          el("div", {}, el("h4", { class: "sm-qh" }, msg),
            el("p", { class: "muted" }, round > 1 ? `Round ${round} · best score ${best}/${SET}` : `${QBANK.length} questions in the bank; each test picks ${SET} new ones.`),
            el("div", { class: "sm-qacts" },
              el("button", { type: "button", class: "btn btn-primary", onclick: start }, "Take another test"),
              score < SET ? el("button", { type: "button", class: "btn btn-ghost", onclick: () => openLearn("multimodal") }, "Learn the basics") : null))));
      };
      ask();
    };
    start();
    return card("sm-quiz", "", "Check what you learned", `${SET} quick questions, one at a time. A new set every round.`, body);
  }


  // ---------- quantization explained ----------
  function quantExplain() {
    const SRC = { 1: ["NVIDIA", "https://developer.nvidia.com/blog/model-quantization-concepts-methods-and-why-it-matters/"], 2: ["Hugging Face", "https://huggingface.co/docs/optimum/en/concept_guides/quantization"],
      3: ["Stack Overflow", "https://stackoverflow.blog/2023/08/23/fitting-ai-models-in-your-pocket-with-quantization/"], 4: ["Cast AI", "https://cast.ai/blog/demystifying-quantizations-llms/"] };
    const cite = (...n) => el("sup", { class: "sm-cite" }, n.map((k) => el("a", { href: SRC[k][1], target: "_blank", rel: "noopener noreferrer", title: SRC[k][0] }, `[${k}]`)));

    // Basics: size donuts per precision
    const tiles = el("div", { class: "sm-qtiles" }, PRECISIONS.map((p) => {
      const pc = Math.round((p.bits / 16) * 100);
      return el("div", { class: "sm-qtile" + (p.id === "q4" ? " best" : "") },
        share(pc, 100, p.q >= 4 ? "var(--sm-c3)" : p.q === 3 ? "var(--sm-c2)" : "var(--sm-c0)", pc + "%", "of size", `${p.name} size vs original`),
        el("b", {}, p.name), el("span", { class: "sm-stars", "aria-label": `Quality ${p.q} of 5` }, "●".repeat(p.q), el("span", { class: "off" }, "●".repeat(5 - p.q))),
        el("small", {}, p.note), p.id === "q4" ? el("span", { class: "sm-badge" }, "Sweet spot") : null);
    }));
    const basics = el("div", { class: "sm-pane" },
      el("p", { class: "sm-intro" }, "Telling the time as \"10:21\" instead of the exact second: you round to fewer steps and lose almost nothing. Quantization rounds a model's numbers the same way, from 16 bits down to 8 or 4.", cite(3)),
      el("div", { class: "sm-why" },
        el("div", { class: "gain" }, el("b", {}, "✓ You gain"), el("span", {}, "2–4× less memory"), el("span", {}, "Bigger models on smaller machines"), el("span", {}, "Often faster & cheaper")),
        el("div", { class: "risk" }, el("b", {}, "✗ You risk"), el("span", {}, "Small mistakes"), el("span", {}, "Broken JSON or maths"), el("span", {}, "Small models suffer most"))),
      tiles);

    // How it works: number line (continuous values snap to a few steps) + bit layouts
    const ns = "http://www.w3.org/2000/svg", line = document.createElementNS(ns, "svg");
    line.setAttribute("viewBox", "0 0 640 150"); line.setAttribute("class", "sm-nline"); line.setAttribute("role", "img");
    line.setAttribute("aria-label", "Original values on a smooth line are rounded to the nearest of a few allowed steps");
    const vals = [0.07, 0.19, 0.31, 0.38, 0.52, 0.64, 0.71, 0.86, 0.93], steps = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
    const X = (v) => 30 + v * 580, near = (v) => steps.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a);
    line.innerHTML = `<text x="30" y="18" class="t">Original (16-bit): any value</text>
      <line x1="30" y1="40" x2="610" y2="40" class="ax"/>
      <text x="30" y="142" class="t">Quantized (4-bit here): only these steps</text>
      ${steps.map((st) => `<line x1="${X(st)}" y1="108" x2="${X(st)}" y2="124" class="tick"/>`).join("")}
      <line x1="30" y1="116" x2="610" y2="116" class="ax"/>
      ${vals.map((v) => `<line x1="${X(v)}" y1="44" x2="${X(near(v))}" y2="110" class="snap"/><circle cx="${X(v)}" cy="40" r="6" class="nl-a"/><circle cx="${X(near(v))}" cy="116" r="6" class="nl-b"/>`).join("")}`;
    const BITS = [["FP32", 1, 8, 23, "Training"], ["FP16", 1, 5, 10, "Original release"], ["BF16", 1, 8, 7, "Original release"], ["FP8 (E4M3)", 1, 4, 3, "Newest GPUs (H100+)"], ["INT8", 8, 0, 0, "Q8"], ["INT4", 4, 0, 0, "Q4"]];
    const bits = el("div", { class: "sm-bits", role: "table", "aria-label": "How many bits each format uses" }, BITS.map(([n, sg, ex, man, use]) => {
      const total = sg + ex + man;
      return el("div", { class: "sm-bitrow", role: "row" }, el("b", { role: "cell" }, n),
        el("span", { class: "sm-bitbar", role: "cell", style: `--n:${total}` },
          ex ? [el("i", { class: "s", style: `flex:${sg}`, title: "sign" }), el("i", { class: "e", style: `flex:${ex}`, title: `${ex} exponent bits: how big or small a number can be` }), el("i", { class: "m", style: `flex:${man}`, title: `${man} mantissa bits: how precise` })]
            : el("i", { class: "int", style: `flex:${sg}`, title: `${sg}-bit whole number: ${2 ** sg} possible values` })),
        el("span", { class: "num", role: "cell" }, `${total} bits`), el("small", { role: "cell" }, use));
    }));
    const how = el("div", { class: "sm-pane", hidden: true },
      el("p", { class: "sm-intro" }, "Each original number is divided by a scale and rounded to the nearest allowed step. Values far outside the range are clipped, which is where most of the error comes from.", cite(1, 2)),
      line,
      el("p", { class: "sm-h" }, "What the bits are spent on"),
      bits,
      el("div", { class: "sm-legend small" }, el("span", {}, el("i", { class: "sm-sw e" }), "range (exponent)"), el("span", {}, el("i", { class: "sm-sw m" }), "precision (mantissa)"), el("span", {}, el("i", { class: "sm-sw int" }), "whole-number steps"), cite(1, 2)),
      el("details", { class: "sm-how" }, el("summary", {}, "For the curious: the formula"),
        el("p", {}, el("code", {}, "q = round(x ÷ scale + zero_point)"), " and back: ", el("code", {}, "x ≈ scale × (q − zero_point)"), ".", cite(1, 2)),
        el("p", { class: "small" }, "Symmetric (zero_point = 0) is the common choice for LLMs. Each block of weights can get its own scale (per-channel or per-group), which keeps unusual values from ruining the rest.", cite(1))));

    // Memory: grouped bars, numbers from the Cast AI article
    const MEM = [["7B model", 14, 7, 4], ["32B model", 64, 32, 20], ["70B model", 140, 70, 42]], max = 140;
    const mem = el("div", { class: "sm-pane", hidden: true },
      el("p", { class: "sm-intro" }, "Memory just to load the model. A 70B model needs two big GPUs at 16-bit, but fits on one 80 GB GPU at 4-bit.", cite(4)),
      el("div", { class: "sm-mem" }, MEM.map(([n, a, b, c]) => el("div", { class: "sm-memg" }, el("b", {}, n),
        [["16-bit", a, "f16"], ["8-bit", b, "i8"], ["4-bit", c, "q4"]].map(([k, v, cl]) => el("div", { class: "sm-memr" }, el("small", {}, k),
          el("span", { class: "sm-membar" }, el("i", { class: cl, style: `width:${(v / max) * 100}%` })), el("strong", { class: "num" }, `${v} GB`)))))),
      el("p", { class: "small muted" }, "The conversation memory (KV cache) comes on top and grows with long inputs; it can be quantized too.", cite(1, 4)));

    // Methods
    const M = [["PTQ", "Post-training quantization", "Shrink a finished model. Quick, no training. The usual way.", [4]],
      ["QAT", "Quantization-aware training", "Train while simulating low precision. Best quality at 4-bit and below, but costly.", [1, 4]],
      ["GPTQ", "4-bit weights", "Rounds layer by layer, correcting errors as it goes. Popular on GPUs.", [1, 4]],
      ["AWQ", "4-bit weights", "Protects the few weights that matter most. Often faster and more accurate than GPTQ.", [1, 4]],
      ["SmoothQuant", "8-bit weights + activations", "Moves the hard-to-quantize part into the weights so everything runs in 8-bit.", [1, 4]],
      ["FP8", "8-bit floating point", "Native on the newest GPUs; almost no loss, no calibration. Many cloud providers use it.", [1, 4]],
      ["GGUF", "A file format, not a method", "Packs a quantized model for llama.cpp, Ollama, LM Studio. Levels like Q4_K_M, Q5_K_M, Q8_0.", [4]],
      ["KV-cache", "Shrinks conversation memory", "Long chats and big documents need less memory.", [1, 4]]];
    const methods = el("div", { class: "sm-pane", hidden: true },
      el("div", { class: "sm-meths" }, M.map(([t, sub, d, c]) => el("div", { class: "sm-meth" }, el("b", {}, t), el("small", {}, sub), el("p", {}, d, cite(...c))))));

    // Rules of thumb
    const rules = el("div", { class: "sm-pane", hidden: true },
      el("ol", { class: "sm-rules" },
        el("li", {}, el("b", {}, "Start at 8-bit. "), "Near-original quality with real savings.", cite(4)),
        el("li", {}, el("b", {}, "Go 4-bit when memory is the limit. "), "For GGUF, start with Q4_K_M and compare with Q5_K_M.", cite(4)),
        el("li", {}, el("b", {}, "Below 4-bit, expect damage, "), "especially for small models.", cite(4)),
        el("li", {}, el("b", {}, "Speed-ups need hardware support. "), "Otherwise you only save memory.", cite(4)),
        el("li", {}, el("b", {}, "Smaller isn't always greener. "), "4-bit can use more energy on models under 3B.", cite(2)),
        el("li", {}, el("b", {}, "Always test on your own work. "), "Our precision test below does exactly that.", cite(1, 2))),
      el("p", { class: "small muted" }, "Sources: ", Object.entries(SRC).map(([k, [n, u]], i) => [i ? " · " : "", el("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, `[${k}] ${n}`)]), ". Vendor articles; numbers are theirs."));

    const panes = [["Basics", basics], ["How it works", how], ["Memory", mem], ["Methods", methods], ["Rules of thumb", rules]];
    const tabs = el("div", { class: "sm-tabs", role: "tablist", "aria-label": "Quantization" }, panes.map(([t, pane], i) => el("button", { type: "button", role: "tab", class: "sm-tab" + (i ? "" : " on"), "aria-selected": i ? "false" : "true",
      onclick: (e) => { tabs.querySelectorAll(".sm-tab").forEach((b, k) => { b.classList.toggle("on", k === i); b.setAttribute("aria-selected", k === i ? "true" : "false"); }); panes.forEach(([, p], k) => (p.hidden = k !== i)); } }, t)));
    return el("div", { class: "sm-pane" }, tabs, panes.map(([, p]) => p));
  }

  // ---------- one tool: find the right model (our data + will it fit + ask AI) ----------
  function finder(d) {
    const mm = d.multimodal, out = el("div", { class: "sm-pickout", "aria-live": "polite" }), aiOut = el("div", { class: "sm-aiout", "aria-live": "polite" });
    const radio = (name, v, t, on, icon) => el("label", { class: "sm-opt" + (name === "fd-in" ? ` m-${v}` : "") }, el("input", { type: "radio", name, value: v, checked: on ? true : null }), icon ? ico(icon) : null, el("span", {}, t));
    const step = (n, q, ...opts) => el("div", { class: "sm-step", role: "radiogroup", "aria-label": q }, el("p", { class: "sm-stepq" }, q), el("div", { class: "sm-opts" }, opts));
    const guessRam = Math.min(128, Math.max(8, navigator.deviceMemory || 8));
    const ramSel = el("select", { class: "input", name: "fd-ram", "aria-label": "Computer memory" }, [8, 16, 24, 32, 48, 64, 128].map((g) => el("option", { value: g, selected: g === guessRam ? true : null }, `${g} GB${g === 8 ? " (this Mac)" : ""}`)));
    const form = el("div", { class: "sm-pickform" },
      step("1", "What should it read?", radio("fd-in", "image", "Images", true, "image"), radio("fd-in", "file", "PDFs", false, "file"), radio("fd-in", "audio", "Audio", false, "audio"), radio("fd-in", "video", "Video", false, "video")),
      step("2", "What matters most?", radio("fd-pr", "best", "Accuracy", true, "target"), radio("fd-pr", "cheap", "Low cost", false, "coin"), radio("fd-pr", "fast", "Speed", false, "bolt")),
      step("3", "Where will it run?", radio("fd-wh", "cloud", "Cloud", true, "cloud"), radio("fd-wh", "local", "Our computer", false, "laptop"), el("span", { class: "sm-ram" }, ramSel)));
    const fitOf = (m, ram) => {   // highest-quality precision that fits, llmfit-style
      const free = ram * (ram <= 16 ? 0.65 : 0.75);
      const p = PRECISIONS.filter((x) => x.q >= 3).find((x) => gb(m.b, x.bits) <= free);
      return p ? { p, need: gb(m.b, p.bits), free, tight: gb(m.b, p.bits) > free * 0.8 } : { p: null, need: gb(m.b, 4.8), free };
    };
    const run = () => {
      const inp = form.querySelector("[name=fd-in]:checked").value, pr = form.querySelector("[name=fd-pr]:checked").value, wh = form.querySelector("[name=fd-wh]:checked").value, ram = +ramSel.value;
      form.querySelector(".sm-ram").classList.toggle("off", wh !== "local");
      if (wh === "local") {
        const want = inp === "file" ? "image" : inp;
        const rows = LOCAL.filter((m) => m.reads.includes(want)).map((m) => ({ m, f: fitOf(m, ram) }))
          .sort((a, b) => (!!b.f.p - !!a.f.p) || (pr === "fast" || pr === "cheap" ? a.m.b - b.m.b : b.m.b - a.m.b));
        const top = rows.find((r) => r.f.p);
        fill(out,
          top ? el("div", { class: "sm-rec" }, el("small", {}, `Best fit for ${ram} GB`), el("b", {}, top.m.name),
            el("span", {}, `${top.m.maker} · run it at ${top.f.p.name} · needs ~${fmtGb(top.f.need)} of ~${fmtGb(top.f.free)} free${top.f.tight ? " · close other apps" : ""}`))
            : el("div", { class: "sm-verdict bad" }, el("b", {}, "Nothing fits"), el("span", {}, `No local model for ${MOD_LABEL[inp].toLowerCase()} fits in ${ram} GB. Pick more memory or use the cloud.`)),
          inp === "file" ? el("p", { class: "small" }, "Small local models read PDFs as page images: send one page at a time.") : null,
          el("div", { class: "table-wrap" }, el("table", { class: "table sm-table" },
            el("thead", {}, el("tr", {}, ["Model", "Size", "Best precision that fits", "Memory", "Fits?"].map((h) => el("th", {}, h)))),
            el("tbody", {}, rows.map(({ m, f }) => el("tr", {}, el("td", {}, el("b", {}, m.name), el("div", { class: "small muted" }, m.maker)),
              el("td", { class: "num" }, `${m.b}B`), el("td", {}, f.p ? f.p.name : "—"), el("td", { class: "num" }, `~${fmtGb(f.need)}`),
              el("td", {}, el("span", { class: `sm-fitchip ${!f.p ? "bad" : f.tight ? "warn" : "ok"}` }, !f.p ? "Too big" : f.tight ? "Tight" : "Yes"))))))),
          el("p", { class: "small muted" }, "Not tested on our work yet. Try 10 real examples before relying on one."));
        return;
      }
      const groups = GROUP_FOR_INPUT[inp], js = Object.keys(mm?.jobs || {}).filter((k) => groups.includes(mm.modality[k]));
      const cand = (mm?.models || []).filter((m) => !m.reference).map((m) => {
        const v = js.map((k) => m.jobs[k]).filter(Boolean);
        return v.length && v.length === js.length ? { m, a: v.reduce((s, x) => s + (x.accuracy ?? 0), 0) / v.length } : null;
      }).filter(Boolean);
      if (!cand.length) { fill(out, el("p", {}, "No tested model reads this yet.")); return; }
      const good = cand.filter((x) => x.a >= 0.9), pool = good.length ? good : cand;
      const sorted = pr === "best" ? pool.sort((x, y) => y.a - x.a || (x.m.usd_per_1k ?? 9) - (y.m.usd_per_1k ?? 9))
        : pr === "cheap" ? pool.sort((x, y) => (x.m.usd_per_1k ?? 9) - (y.m.usd_per_1k ?? 9)) : pool.sort((x, y) => (x.m.median_s ?? 99) - (y.m.median_s ?? 99));
      const [a, ...rest] = sorted;
      fill(out,
        el("div", { class: "sm-rec" }, el("small", {}, "Our pick · from our tests"), el("b", {}, short(a.m.model)),
          el("span", {}, `${pct(a.a)} right on our ${MOD_LABEL[inp].toLowerCase()} tests · ${money(a.m.usd_per_1k)} per 1,000 · ~${a.m.median_s} s each`)),
        rest.length ? el("p", { class: "small" }, el("b", {}, "Also good: "), rest.slice(0, 3).map((x) => `${short(x.m.model)} (${pct(x.a)}, ${money(x.m.usd_per_1k)}/1k)`).join(" · ")) : null);
    };
    form.addEventListener("change", () => { run(); out.classList.remove("pop"); void out.offsetWidth; out.classList.add("pop"); }); setTimeout(run);
    // Another way in: drop (or pick) a file and we choose the input type for you. Read locally only, never uploaded.
    const kindOf = (f) => /^image\//.test(f.type) ? "image" : /^audio\//.test(f.type) ? "audio" : /^video\//.test(f.type) ? "video"
      : /pdf|sheet|excel|csv|text\/csv|spreadsheet|officedocument/.test(f.type) || /\.(pdf|csv|xlsx?|docx?)$/i.test(f.name) ? "file" : null;
    const dropMsg = el("div", { class: "sm-fmsg", "aria-live": "polite" });
    const fileIn = el("input", { type: "file", class: "sm-hidden", accept: "image/*,audio/*,video/*,.pdf,.csv,.xls,.xlsx", tabindex: "-1" });
    const useFile = (f) => {
      const k = f && kindOf(f);
      if (!k) { dropMsg.textContent = "That file type isn't one models read. Try an image, PDF, audio or video file."; return; }
      form.querySelector(`[name=fd-in][value=${k}]`).checked = true; run(); SM.dropKind = k; window.hubSound?.reply();
      fill(dropMsg, el("span", { class: "sm-fchip" }, ico(k), el("b", {}, f.name), el("span", { class: "muted" }, `${MOD_LABEL[k]} · picked below`),
        el("button", { type: "button", class: "sm-fx", "aria-label": `Remove ${f.name}`, title: "Remove", onclick: clearFile }, "✕")),
        el("span", { class: "small muted" }, " Your file stays on your computer."));
    };
    function clearFile() {
      fileIn.value = ""; dropMsg.replaceChildren(); SM.dropKind = null;
      form.querySelector("[name=fd-in][value=image]").checked = true; run();
      drop.focus();
    }
    fileIn.addEventListener("change", () => useFile(fileIn.files[0]));
    const drop = el("div", { class: "sm-drop", tabindex: "0", role: "button", "aria-label": "Drop a file, or press Enter to choose one",
      onclick: () => fileIn.click(), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileIn.click(); } } },
      el("span", { class: "sm-mods" }, ["image", "file", "audio", "video"].map((k) => ico(k))),
      el("span", {}, el("b", {}, "Drop a file here"), " or click to choose one: we'll pick the type for you"), fileIn);
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("over")));
    drop.addEventListener("drop", (e) => { e.preventDefault(); useFile(e.dataTransfer?.files?.[0]); });
    // First time someone reaches this box in a visit: it pings (glow + ripples) and a small bubble explains it.
    const hint = el("div", { class: "sm-hint", role: "status" },
      el("span", { class: "sm-hint-ic", "aria-hidden": "true" }, "👋"),
      el("span", {}, el("b", {}, "Try it: "), "drop an image, PDF, voicemail or video here, and we'll show which model reads it best."),
      el("button", { type: "button", class: "sm-hint-x", "aria-label": "Close tip", onclick: (e) => { e.stopPropagation(); hideHint(); try { sessionStorage.setItem("sm.hintClosed", "1"); } catch {} } }, "✕"));
    const hideHint = () => { hint.classList.remove("show"); drop.classList.remove("ping"); };
    drop.append(hint);
    // Shows every time the page opens. Stays until closed; closing it with ✕ hides it for the rest of this visit.
    const closedHint = () => { try { return sessionStorage.getItem("sm.hintClosed") === "1"; } catch { return false; } };
    const showHint = () => {
      if (closedHint()) return;
      drop.classList.add("ping"); hint.classList.add("show"); window.hubSound?.tip();   // its own sound, different from Champ's greeting
    };
    const hio = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { hio.disconnect(); setTimeout(showHint, 600); } }, { threshold: 0.6 });
    setTimeout(() => hio.observe(drop));
    drop.addEventListener("dragenter", hideHint);

    // Ask AI: the hub's advisor model, grounded in our data (server rejects any model we haven't tested or listed)
    const q = el("textarea", { class: "input sm-q", rows: 2, maxlength: 800, placeholder: "e.g. Read 2,000 scanned invoices a month on our own laptop, as cheap as possible" });
    const go = el("button", { type: "button", class: "btn btn-primary" }, "Ask AI");
    // When the AI can't answer (no credit, offline), read the sentence ourselves and answer from our test data.
    const understand = (t) => {
      t = t.toLowerCase();
      const has = (re) => re.test(t);
      const inp = has(/\b(video|videos|webinars?|clips?|screen ?recordings?|youtube|mp4)\b/) ? "video"
        : has(/\b(voice ?mails?|voices?|calls?|audio|recordings?|podcasts?|speech|transcri\w*|meetings?|phone)\b/) ? "audio"
        : has(/\b(pdfs?|spreadsheets?|sheets?|csv|excel|reports?|contracts?)\b/) ? "file" : "image";
      const pr = has(/\b(cheap\w*|costs?|budget|low price|afford\w*|save money)\b/) ? "cheap" : has(/\b(fast\w*|quick\w*|speed|real.?time|instant\w*)\b/) ? "fast" : "best";
      const wh = has(/\b(laptops?|my computer|our computers?|on.?prem\w*|offline|local\w*|private|privacy|own (machine|server|laptop|computer)s?|no cloud|in.?house)\b/) ? "local" : "cloud";
      return { inp, pr, wh };
    };
    const fallback = (why) => {
      const g = understand(q.value); if (SM.dropKind) g.inp = SM.dropKind;   // a dropped file beats a guess from words
      for (const [n, v] of [["fd-in", g.inp], ["fd-pr", g.pr], ["fd-wh", g.wh]]) form.querySelector(`[name=${n}][value=${v}]`).checked = true;
      run();
      const lab = { image: "images", file: "PDFs & sheets", audio: "audio", video: "video" }, prl = { best: "accuracy", cheap: "low cost", fast: "speed" };
      fill(aiOut, el("div", { class: "sm-ai sm-ai-off" },
        el("div", { class: "sm-aihead" }, el("span", {}, "Answered from our test results"), el("small", {}, why)),
        el("p", {}, `From your words: ${lab[g.inp]}, ${prl[g.pr]}, ${g.wh === "local" ? "on our own computer" : "in the cloud"}. The pick above is set for that.`),
        el("button", { type: "button", class: "sm-next", onclick: () => out.scrollIntoView({ behavior: "smooth", block: "center" }) }, "See the pick ↑")));
    };
    const ask = async () => {
      if (q.value.trim().length < 8 && SM.dropKind) q.value = `Which model should read this ${MOD_LABEL[SM.dropKind].toLowerCase().replace(/s$/, "")} file?`;
      if (q.value.trim().length < 8) { fill(aiOut, el("p", { class: "small" }, "Write a sentence about the job first.")); q.focus(); return; }
      go.disabled = true; go.textContent = "Thinking…";
      fill(aiOut, el("div", { class: "sm-aiwait" }, el("span", { class: "sm-dots", "aria-hidden": "true" }, el("i"), el("i"), el("i")), "Checking our test results…"));
      try {
        const r = await fetch("/api/small/advise", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q.value, ram_gb: +ramSel.value, file_kind: SM.dropKind || null }) });
        const x = await r.json();
        if (r.status === 400) { fill(aiOut, el("p", { class: "small" }, x.error)); return; }   // e.g. too short, or a key pasted in
        if (!r.ok || x.error) {
          const why = /credit|402/i.test(String(x.error) + r.status) ? "The AI is off: the OpenRouter account has no credit left."
            : r.status === 402 ? "The AI is off: this week's testing budget is used up." : "The AI couldn't be reached just now.";
          fallback(why); return;
        }
        const nm = (id) => LOCAL.find((m) => m.id === id)?.name || short(id);
        fill(aiOut, el("div", { class: "sm-ai" },
          el("div", { class: "sm-aihead" }, el("span", {}, "AI pick"), el("small", {}, `${short(x.ai)} · ${x.seconds}s · $${(x.cost || 0).toFixed(4)}`)),
          el("b", { class: "sm-aipick" }, nm(x.pick.model)),
          el("span", { class: "sm-aiwhere" }, x.pick.where === "this computer" ? `On your computer${x.pick.precision ? ` at ${x.pick.precision}` : ""}` : "In the cloud"),
          el("p", {}, x.pick.why),
          x.also?.length ? el("ul", {}, x.also.map((a) => el("li", {}, el("b", {}, nm(a.model)), ` · ${a.why}`))) : null,
          x.watch_out ? el("p", { class: "small" }, el("b", {}, "Watch out: "), x.watch_out) : null,
          x.next_step ? el("p", { class: "small" }, "→ ", x.next_step) : null,
          el("p", { class: "small muted" }, "Picks only from models we tested or listed on this page.")));
      } catch { fallback("The hub couldn't be reached just now."); }
      finally { go.disabled = false; go.textContent = "Ask AI"; }
    };
    go.addEventListener("click", ask);
    // Speak instead of typing (only where the browser supports it)
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const mic = SR ? el("button", { type: "button", class: "btn btn-ghost sm-mic", "aria-label": "Speak your question", title: "Speak your question" }, ico("audio")) : null;
    let rec = null;
    if (mic) mic.addEventListener("click", () => {
      if (rec) { rec.stop(); return; }   // second click stops listening
      rec = new SR(); rec.lang = navigator.language || "en-US"; rec.interimResults = true;
      mic.classList.add("rec"); mic.setAttribute("aria-label", "Listening… click to stop");
      rec.onresult = (e) => { q.value = [...e.results].map((x) => x[0].transcript).join(" "); };
      rec.onend = rec.onerror = () => { rec = null; mic.classList.remove("rec"); mic.setAttribute("aria-label", "Speak your question"); };
      rec.start();
    });
    q.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask(); });

    return card("sm-find", "", "Pick a model", "Answer three questions, or just describe the job.",
      drop, dropMsg, form, out,
      el("div", { class: "sm-askbox" }, el("p", { class: "sm-h" }, ico("spark"), mic ? " Or ask the AI: type or speak" : " Or ask the AI"),
        el("div", { class: "sm-askrow" }, q, mic, go), aiOut));
  }

  // ---------- our precision test ----------
  function quantResults(d) {
    const Q = d.quant || {}, bases = Object.keys(Q);
    if (!bases.length) return card("sm-qr", "", "Does shrinking hurt?", "No precision test results yet.");
    const order = ["default", "q8", "q4"], label = { default: "Provider default", q8: "Q8 (8-bit)", q4: "Q4 (4-bit)" };
    const rows = [];
    const takes = [];
    for (const b of bases) {
      const V = Q[b], full = V.default;
      for (const q of order) if (V[q]) {
        const v = V[q], diff = full && q !== "default" ? v.passed.length - full.passed.length : null;
        rows.push(el("tr", {},
          q === "default" ? el("td", { rowspan: order.filter((x) => V[x]).length, class: "wrapcell" }, el("b", {}, short(b)), el("div", { class: "small muted" }, b.split("/")[0])) : null,
          el("td", {}, label[q] || q),
          el("td", {}, el("span", { class: "sm-pcell" }, donut([{ label: "passed", value: v.passed.length, color: "var(--sm-c3)" }, { label: "failed", value: v.tested - v.passed.length, color: "var(--sm-c0)" }], { size: 34, label: `${v.passed.length} of ${v.tested} passed` }),
            el("span", {}, el("b", {}, `${v.passed.length}/${v.tested}`), diff ? el("span", { class: diff < 0 ? "sm-neg" : "sm-pos" }, ` ${diff > 0 ? "+" : ""}${diff}`) : null))),
          el("td", { class: "num" }, money(v.cost_per_1k)), el("td", { class: "num" }, v.median_s + " s"),
          el("td", { class: "wrapcell small" }, (v.providers || []).slice(0, 3).map((p) => p[0]).join(", ") || (q === "default" ? "any" : "—"))));
      }
      const q4 = V.q4, q8 = V.q8;
      if (full && q4) takes.push(`${short(b)}: Q4 passed ${q4.passed.length} of ${q4.tested} job tests vs ${full.passed.length} at the provider default${q8 ? `, Q8 ${q8.passed.length}` : ""}.`);
    }
    const live = el("div", { class: "sm-live" });
    const drawLive = async () => {
      let st, opts;
      try { [st, opts] = await Promise.all([api("/api/small/quant/status"), SM.qopts || api("/api/small/quant/options")]); } catch { return; }
      SM.qopts = opts;
      if (st.status === "running") {
        const pc = st.total ? Math.round((st.done / st.total) * 100) : 0;
        fill(live, el("div", { class: "sm-liverun" }, el("span", { class: "live-dot", "aria-hidden": "true" }),
          el("b", {}, `Testing ${short(st.model)} at Q8 and Q4…`), el("span", { class: "small" }, st.total ? `${st.done} of ${st.total} answers · $${st.spent.toFixed(3)} spent` : "starting"),
          el("span", { class: "sm-prog" }, el("i", { style: `width:${pc}%` })),
          el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: async () => { await api("/api/small/quant/stop", {}); drawLive(); } }, "■ Stop")));
        clearTimeout(SM.qT); SM.qT = setTimeout(() => { if (document.body.contains(live)) drawLive(); }, 4000);
        SM.wasRunning = true;
        return;
      }
      if (SM.wasRunning) { SM.wasRunning = false; SM.data = null; drawSmall(); return; }   // finished: show the new rows
      const sel = el("select", { class: "input", "aria-label": "Model to test" }, (opts.models || []).map((o) => el("option", { value: o.model }, `${short(o.model)} · ${o.q8.length} 8-bit, ${o.q4.length} 4-bit providers`)));
      const msg = el("span", { class: "small", role: "status" });
      fill(live, el("div", { class: "sm-liveform" },
        el("span", { class: "sm-livetag" }, el("span", { class: "live-dot", "aria-hidden": "true" }), "Live"),
        st.status !== "idle" && st.result ? el("span", { class: "small muted" }, `Last run: ${short(st.model)} · ${st.result}`) : el("span", { class: "small muted" }, "Results update here as soon as a run finishes."),
        opts.models?.length ? [el("span", { class: "sm-liverow" }, sel,
          el("button", { type: "button", class: "btn btn-primary btn-small", onclick: async (e) => {
            if (!confirm(`Test ${short(sel.value)} at Q8 and Q4 on our use cases?\n\nUses up to $${opts.budget_usd.toFixed(2)} of the weekly testing budget.`)) return;
            e.target.disabled = true; msg.textContent = "Starting…";
            const r = await fetch("/api/small/quant/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: sel.value }) }).then((x) => x.json()).catch(() => ({ error: "Couldn't reach the hub." }));
            if (r.error) { msg.textContent = r.error; e.target.disabled = false; return; }
            drawLive();
          } }, "▶ Test at Q8 & Q4")), el("small", { class: "muted" }, `Up to $${(opts.budget_usd || 1.5).toFixed(2)} from the testing budget · about 10–20 min`), msg] : el("span", { class: "small" }, "Every model with 8-bit and 4-bit providers is already tested.")));
    };
    setTimeout(drawLive);
    return card("sm-qr", "", "Does shrinking hurt?",
      `Same model, our ${Q[bases[0]]?.default?.tested ?? 7} use-case tests, run at full, 8-bit and 4-bit. A test passes only if all 3 runs are right.`,
      el("div", { class: "table-wrap" }, el("table", { class: "table sm-table" },
        el("thead", {}, el("tr", {}, ["Model", "Precision", "Job tests passed", "Cost / 1k tasks", "Typical speed", "Served by"].map((h) => el("th", {}, h)))),
        el("tbody", {}, rows))),
      live,
      el("p", { class: "small muted" }, "Small 1–3B models lose more from shrinking: test them at Q8 and Q4 first."));
  }

  // ---------- multimodal explained ----------
  function multiExplain(d) {
    const jobs = d.multimodal?.jobs || {}, groups = d.multimodal?.modality || {};
    const ex = (g) => Object.entries(groups).filter(([, v]) => g.includes(v)).map(([k]) => jobs[k]).filter(Boolean);
    const box = (icon, t, what, jobsList, watch, cost) => el("div", { class: "sm-mbox" },
      el("div", { class: "sm-mhead" }, ico(icon, "sm-micon"), el("b", {}, t)),
      el("p", {}, what),
      el("p", { class: "small" }, el("b", {}, "Watch out: "), watch),
      el("p", { class: "small muted" }, el("b", {}, "Cost: "), cost));
    return el("div", { class: "sm-pane" },
      el("p", { class: "sm-intro" }, "A model that takes in more than text. An encoder turns your file into tokens; the model reads them like words."),
      el("div", { class: "sm-flow", "aria-label": "How a multimodal model works" },
        el("span", {}, el("span", { class: "sm-mods" }, ["image", "audio", "file", "video"].map((k) => ico(k))), el("small", {}, "your file")), el("i", { "aria-hidden": "true" }, "→"),
        el("span", {}, "Encoder", el("small", {}, "turns it into tokens")), el("i", { "aria-hidden": "true" }, "→"),
        el("span", {}, "Language model", el("small", {}, "reads tokens + your question")), el("i", { "aria-hidden": "true" }, "→"),
        el("span", {}, "Answer", el("small", {}, "text or JSON"))),
      el("div", { class: "sm-mgrid" },
        box("image", "Images", "Photos, scans, screenshots, charts.", ex(["docs", "screens", "photos"]), "tiny text, unlabeled charts, handwriting.", "bigger images cost more; shrink them first."),
        box("file", "PDFs & files", "Reports, exports, spreadsheets.", ex(["pdf", "sheets"]), "answers on later pages.", "every page counts."),
        box("audio", "Audio", "Voicemails, calls, meetings.", ex(["audio"]), "noise, spelled-out emails.", "long calls add up."),
        box("video", "Video", "Screen recordings, webinars.", ex(["video"]), "brief details get missed.", "the priciest input; trim it.")),
      el("p", { class: "small muted" }, "Icons show what each model reads: images, PDFs, audio, video. Faded = can't."));
  }

  // ---------- our multimodal test ----------
  function multiResults(d) {
    const mm = d.multimodal;
    if (!mm?.models?.length) return card("sm-mr", "", "How models did on our files", "No media test results yet.");
    const jobs = Object.keys(mm.jobs || {});
    const ms = mm.models.slice().sort((a, b) => (b.accuracy ?? 0) - (a.accuracy ?? 0) || (a.usd_per_1k ?? 9) - (b.usd_per_1k ?? 9));
    const cell = (j) => {
      if (!j) return el("td", { class: "sm-hm na", title: "Can't read this input" }, "—");
      const a = j.accuracy ?? 0, cls = a >= 0.95 ? "g3" : a >= 0.85 ? "g2" : a >= 0.7 ? "g1" : "g0";
      return el("td", { class: `sm-hm ${cls}`, title: `${pct(a)} right, ${j.levels_passed} of 3 levels passed` }, pct(a));
    };
    const best = Object.entries(GROUP_LABEL).map(([g, t]) => {
      const js = jobs.filter((k) => mm.modality[k] === g);
      const scored = ms.filter((m) => !m.reference).map((m) => {
        const v = js.map((k) => m.jobs[k]).filter(Boolean);
        return v.length === js.length && v.length ? { m, a: v.reduce((s, x) => s + (x.accuracy ?? 0), 0) / v.length } : null;
      }).filter(Boolean).sort((x, y) => y.a - x.a || (x.m.usd_per_1k ?? 9) - (y.m.usd_per_1k ?? 9));
      const top = scored[0], cheap = scored.filter((x) => x.a >= (top?.a ?? 1) - 0.03).sort((x, y) => (x.m.usd_per_1k ?? 9) - (y.m.usd_per_1k ?? 9))[0];
      return top ? el("div", { class: "sm-best" }, el("small", {}, t), el("b", {}, short(top.m.model)), el("span", {}, `${pct(top.a)} right`),
        cheap && cheap.m !== top.m ? el("span", { class: "small muted" }, `Best value: ${short(cheap.m.model)}, ${pct(cheap.a)} at ${money(cheap.m.usd_per_1k)}/1k`) : null) : null;
    }).filter(Boolean);
    return card("sm-mr", "", "How models did on our files",
      `${mm.tasks} realistic work files, 12 jobs, 3 levels, 3 runs each. Score = share of answers right.`,
      el("p", { class: "sm-h" }, "Best for each kind of file"),
      el("div", { class: "sm-bests" }, best),
      el("p", { class: "sm-h" }, "Every model, every job"),
      el("div", { class: "table-wrap sm-hmwrap" }, el("table", { class: "table sm-table sm-hmtable" },
        el("thead", {}, el("tr", {}, el("th", {}, "Model"), el("th", {}, "Reads"), el("th", {}, "Overall"), el("th", {}, "$ / 1k"), el("th", {}, "Speed"),
          jobs.map((k) => el("th", { class: "sm-vh", title: mm.jobs[k] }, el("span", {}, mm.jobs[k].split(/[:,&]/)[0].trim()))))),
        el("tbody", {}, ms.map((m) => el("tr", { class: m.reference ? "sm-ref" : "" },
          el("td", {}, el("b", {}, short(m.model)), m.reference ? el("span", { class: "sm-tag" }, "reference") : null, m.open_weights ? el("span", { class: "sm-tag open" }, "open") : null),
          el("td", {}, modChips(m.inputs)), el("td", { class: "num" }, el("b", {}, pct(m.accuracy))), el("td", { class: "num" }, money(m.usd_per_1k)), el("td", { class: "num" }, (m.median_s ?? "—") + " s"),
          jobs.map((k) => cell(m.jobs[k]))))))),
      el("div", { class: "sm-legend small" }, el("span", { class: "sm-hm g3" }, "95%+"), el("span", { class: "sm-hm g2" }, "85–94%"), el("span", { class: "sm-hm g1" }, "70–84%"), el("span", { class: "sm-hm g0" }, "under 70%"), el("span", { class: "sm-hm na" }, "— can't read it"),
        el("span", { class: "muted" }, `Scored by Deep's eval rules. Updated ${mm.updated || "—"}.`)));
  }

  // ---------- run it yourself: LFM explorer, adapted to this device ----------
  function localModels() {
    const plat = /Mac/i.test(navigator.platform || navigator.userAgent) ? "mac" : /Win/i.test(navigator.platform || navigator.userAgent) ? "win" : "linux";
    const ram = Math.min(128, Math.max(8, navigator.deviceMemory || 8));
    const free = ram * (ram <= 16 ? 0.65 : 0.75);
    const kinds = [["all", "All", null], ["vision", "Vision", "image"], ["audio", "Audio", "audio"], ["omni", "Omni", "spark"]];
    let kind = "all", sel = LOCAL[0]?.id;
    const grid = el("div", { class: "sm-lgrid" }), detail = el("div", { class: "sm-ldetail", "aria-live": "polite" });
    const filt = el("div", { class: "sm-seg", role: "tablist", "aria-label": "Model type" }, kinds.map(([k, t, ic]) => el("button", { type: "button", role: "tab", class: "sm-segb" + (k === kind ? " on" : ""), "data-k": k,
      onclick: () => { kind = k; filt.querySelectorAll(".sm-segb").forEach((b) => b.classList.toggle("on", b.dataset.k === k)); draw(); } }, ic ? ico(ic) : null, t)));
    const copyBtn = (text) => el("button", { type: "button", class: "sm-copy", onclick: async (e) => {
      try { await navigator.clipboard.writeText(text); e.currentTarget.textContent = "Copied ✓"; } catch { e.currentTarget.textContent = "Select and copy"; }
      const b = e.currentTarget; setTimeout(() => (b.textContent = "Copy"), 1600);
    } }, "Copy");
    const cmd = (label, text) => el("div", { class: "sm-cmd" }, el("small", {}, label), el("code", {}, text), copyBtn(text));
    const showDetail = (m) => {
      const q4 = gb(m.b, 4.8), q8 = gb(m.b, 8.5), fits8 = q8 <= free, fits4 = q4 <= free;
      const how = [];
      if (m.gguf && m.kind !== "audio") {
        how.push(cmd("llama.cpp (Mac, Windows, Linux)", `llama-server -hf ${m.gguf}`));
        how.push(cmd("Ollama", `ollama run hf.co/${m.gguf}`));
      }
      if (m.mlx && plat === "mac") how.push(cmd("MLX (Apple Silicon, fastest on a Mac)", `pip install mlx-vlm && python -m mlx_vlm.generate --model ${m.mlx} --image photo.jpg --prompt "Describe this"`));
      fill(detail,
        el("div", { class: "sm-ldh" }, el("div", {}, el("small", {}, m.maker), el("b", {}, m.name)), modChips(m.reads)),
        el("p", {}, m.good),
        el("div", { class: "sm-lfacts" },
          el("span", {}, el("small", {}, "Size"), el("b", {}, `${m.b}B${m.active ? ` · ${m.active}B active` : ""}`)),
          m.ctx ? el("span", {}, el("small", {}, "Reads at once"), el("b", {}, `${m.ctx} tokens`)) : null,
          el("span", {}, el("small", {}, "Memory at Q4"), el("b", {}, fmtGb(q4))),
          el("span", {}, el("small", {}, `On your ${ram} GB computer`), el("b", { class: fits8 ? "ok" : fits4 ? "warn" : "bad" }, fits8 ? "Runs at Q8" : fits4 ? "Runs at Q4" : "Too big"))),
        how.length ? [el("p", { class: "sm-h" }, plat === "mac" ? "Run it on this Mac" : "Run it on this computer"), how,
          el("p", { class: "small muted" }, "First run downloads the model. Use the Q4_K_M file; try Q8 if answers look off.")]
          : m.gguf ? el("p", { class: "small" }, "Audio models need Liquid's own runner for speech in and out: follow the ", el("a", { href: `https://huggingface.co/${m.id}`, target: "_blank", rel: "noopener noreferrer" }, "model card ↗"), ".")
            : el("p", { class: "small" }, "Open weights: see the ", el("a", { href: `https://huggingface.co/${m.id}`, target: "_blank", rel: "noopener noreferrer" }, "model page ↗"), " for downloads."),
        el("div", { class: "sm-lfoot" }, el("span", { class: "sm-tag" }, "Not tested on our work yet"),
          el("a", { href: `https://huggingface.co/${m.id}`, target: "_blank", rel: "noopener noreferrer", class: "small" }, "Model page ↗")));
    };
    const draw = () => {
      const list = LOCAL.filter((m) => kind === "all" || m.kind === kind);
      if (!list.some((m) => m.id === sel)) sel = list[0]?.id;
      fill(grid, list.map((m) => {
        const q4 = gb(m.b, 4.8), fit = q4 <= free * 0.8 ? "ok" : q4 <= free ? "warn" : "bad";
        return el("button", { type: "button", class: "sm-lcard" + (m.id === sel ? " on" : ""), "aria-pressed": m.id === sel ? "true" : "false",
          onclick: () => { sel = m.id; draw(); } },
          el("small", {}, m.maker), el("b", {}, m.name),
          el("span", { class: "sm-lmeta" }, modChips(m.reads), el("span", { class: `sm-fitdot ${fit}`, title: fit === "ok" ? "Fits this computer" : fit === "warn" ? "Tight on this computer" : "Too big for this computer" }, `${m.b}B`)));
      }));
      const m = LOCAL.find((x) => x.id === sel); if (m) showDetail(m);
    };
    draw();
    return card("sm-local", "", "Run one yourself",
      "Download once, run on your own computer: private, offline, no per-use bill. Liquid AI makes the smallest ones.",
      filt, el("div", { class: "sm-lexp" }, grid, detail),
      el("p", { class: "small muted" }, "Model facts from ", el("a", { href: "https://docs.liquid.ai/lfm/models/complete-library", target: "_blank", rel: "noopener noreferrer" }, "Liquid AI's model library"), ". Memory is an estimate for this device; dot colour shows the fit."));
  }

  // ---------- catalogue ----------
  function catalog(d) {
    const cat = d.catalog || { models: [] }, list = el("div", { class: "table-wrap" }), info = el("p", { class: "small muted" });
    const filters = [["all", "All"], ["image", "Images"], ["file", "PDFs"], ["audio", "Audio"], ["video", "Video"], ["open", "Open weights"], ["free", "Free"]];
    const chips = el("div", { class: "chips", role: "group", "aria-label": "Filter models" }, filters.map(([k, t]) => el("button", { type: "button", class: "chip" + (SM.catFilter === k ? " on" : ""), "data-f": k,
      onclick: (e) => { SM.catFilter = k; SM.catShow = 12; chips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === e.currentTarget)); draw(); } }, t)));
    const search = el("input", { class: "input", type: "search", placeholder: "Search, e.g. lfm, qwen, gemma", "aria-label": "Search models", value: SM.catQ, oninput: (e) => { SM.catQ = e.target.value; SM.catShow = 12; draw(); } });
    const draw = () => {
      const q = SM.catQ.trim().toLowerCase(), f = SM.catFilter;
      const rows = cat.models.filter((m) => (f === "all" || (f === "open" ? m.open_weights : f === "free" ? m.free : m.input.includes(f))) && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
      info.textContent = `${rows.length} of ${cat.models.length} multimodal models on OpenRouter · newest first${cat.at ? ` · list updated ${ago(cat.at)}` : ""}`;
      fill(list, el("table", { class: "table sm-table" },
        el("thead", {}, el("tr", {}, ["Model", "Reads", "Input $/1M", "Output $/1M", "Context", "Open weights"].map((h) => el("th", {}, h)))),
        el("tbody", {}, rows.slice(0, SM.catShow).map((m) => el("tr", {},
          el("td", { class: "wrapcell" }, el("b", {}, m.name), el("div", { class: "small muted" }, m.id)),
          el("td", {}, modChips(m.input)), el("td", { class: "num" }, pricePerM(m.in_per_m)), el("td", { class: "num" }, pricePerM(m.out_per_m)),
          el("td", { class: "num" }, m.context ? (m.context >= 1e6 ? (m.context / 1e6).toFixed(1).replace(".0", "") + "M" : Math.round(m.context / 1000) + "k") : "—"),
          el("td", {}, m.open_weights ? "Yes" : "No"))))),
        rows.length > SM.catShow ? el("div", { class: "sm-more" }, el("button", { type: "button", class: "btn btn-ghost btn-small", onclick: () => { SM.catShow += 30; draw(); } }, `Show ${Math.min(30, rows.length - SM.catShow)} more`)) : null);
    };
    draw();
    const c = cat.counts || {};
    // Each model counted once, by the richest thing it reads.
    const cls = { video: 0, audio: 0, image: 0 };
    for (const m of cat.models) cls[m.input.includes("audio") ? "audio" : m.input.includes("video") ? "video" : "image"]++;
    const parts = [
      { label: "Text only", value: c.text_only || 0, color: RAMP[0] },
      { label: "Images & PDFs", value: cls.image, color: RAMP[1] },
      { label: "+ Video", value: cls.video, color: RAMP[2] },
      { label: "+ Audio (hears)", value: cls.audio, color: RAMP[3] },
    ];
    return card("sm-cat", "", "Explore every model", null,
      el("div", { class: "sm-pie" }, donut(parts, { size: 190, center: int(c.total), sub: "models", label: "What OpenRouter's models can read" }),
        el("div", {}, el("p", { class: "sm-h" }, "What they can read"), legend(parts, c.total),
          el("p", { class: "small muted" }, "Each model counted once, by the most it can read."))),
      el("div", { class: "filters" }, search, chips), info, list,
      el("p", { class: "small muted" }, "LFM's models on OpenRouter are text-only; their image and audio models are download-only (see Run it yourself)."));
  }

  // ---------- glossary ----------
  function glossary() {
    const G = [
      ["Parameters (B)", "The model's learned numbers. 2B = 2 billion. More usually means smarter, bigger and slower."],
      ["Quantization", "Storing those numbers with fewer bits to save memory and money, at a small cost in accuracy."],
      ["FP16 / BF16", "16-bit numbers: the original precision most models are released in."],
      ["FP8 / Q8 / INT8", "8-bit. Half the size, almost identical answers. Many cloud providers serve this by default."],
      ["Q4_K_M, Q5_K_M…", "llama.cpp's quantization recipes. The number is roughly the bits; K_M is a mixed recipe that keeps important layers at higher precision. Q4_K_M is the common default."],
      ["GGUF", "The single-file format for llama.cpp, Ollama and LM Studio. Runs on Mac, Windows and Linux."],
      ["MLX", "Apple's format for Apple Silicon Macs. Often the fastest way to run a model on a Mac."],
      ["AWQ / GPTQ", "4-bit formats for NVIDIA GPU servers (for example with vLLM)."],
      ["Open weights", "You can download the model and run it yourself. Closed models (GPT, Claude, Gemini) are cloud-only."],
      ["Mixture of experts (e.g. 30B-A3B)", "30B parameters in total, but only 3B active per word. Fast like a small model, needs memory like a big one."],
      ["VL / Vision-language", "A model that reads images as well as text."],
      ["Omni", "A model that reads several kinds of input (text, images, audio, sometimes video) in one."],
      ["Encoder", "The extra part of a multimodal model that turns an image or sound into tokens."],
      ["Tokens", "The chunks models read and bill by. About ¾ of a word for text; an image is hundreds to thousands."],
      ["Context window", "How much the model can read at once, in tokens. Big PDFs and videos need a large one."],
      ["pass^k", "Our rule: a task only counts as passed if the model gets it right in every one of k runs (we use 3)."],
    ];
    return el("dl", { class: "sm-glo" }, G.map(([t, dd]) => [el("dt", {}, t), el("dd", {}, dd)]));
  }

  window.drawSmall = drawSmall;
  // opened straight at #small: the router ran before this file loaded, so draw now
  const first = () => { if (/^#(small|multimodal)/.test(location.hash || "") && !$("#small-body")?.childElementCount) drawSmall(); };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", first) : first();
})();
