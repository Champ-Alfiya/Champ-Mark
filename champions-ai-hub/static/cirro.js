/* Cirrologix: code + customer requirement → every line in plain English → high reasoning broken into short cards,
   each with proof from the code (and real outside sources) → human vs AI. One step on screen at a time. */
(() => {
  const J = (u, b) => fetch(u, b === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })
    .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || `HTTP ${r.status}`), { data: d }); return d; });
  const E = (t, a, ...k) => el(t, a, ...k);
  const ST = { met: ["ok", "Met", "✓"], partial: ["warn", "Partly", "◐"], missing: ["bad", "Missing", "✗"], conflict: ["bad", "Conflicts", "⚡"], implemented_wrong: ["bad", "Looks done, works differently", "≠"], unclear: ["warn", "Unclear", "?"] };
  const KIND = { read: "👁", write: "✎", delete: "🗑", callout: "↗", email: "✉", risk: "⚠", if: "⑂", loop: "↻", def: "▶", set: "＝", call: "⚙", output: "💬", note: "✎", setup: "📦", flow: "↪", input: "⌨", trigger: "⚡", class: "◆", async: "⏱", exec: "⚙", other: "·" };
  const IMPORTANT = new Set(["read", "write", "delete", "callout", "email", "risk", "trigger", "input", "exec", "async"]);
  const S = { code: "", req: "", logic: null, reason: null, step: 0, title: "" };
  let root, codeBox, reqBox, modelSel, meter, panes = [], chips = [], go1;
  let doGuess = async () => {};

  // ---------- helpers
  const tally = (xs) => Object.entries(xs.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {})).map(([k, n]) => `${n} ${k}${n > 1 ? "s" : ""}`).join(", ");
  const sound = () => { try { window.hubSound?.reply?.(); } catch { /* optional */ } };
  const STAGES = { logic: ["Reading every line", "Finding the checks and actions", "Writing it in plain words"], reason: ["Reading the requirement", "Matching it to the code", "Checking every claim", "Scoring the proof"], map: ["Tracing the checks", "Drawing the paths"] };
  const waitBox = (msg, stages) => { const t = E("span", { class: "cz-wstage" }, stages ? stages[0] : ""), box = E("div", { class: "cz-wait", role: "status" }, E("i", { class: "cz-spin", "aria-hidden": "true" }), E("p", {}, msg), stages ? t : null);
    if (stages) { let k = 0; const iv = setInterval(() => { if (!box.isConnected) return clearInterval(iv); k = Math.min(k + 1, stages.length - 1); t.textContent = stages[k]; t.classList.remove("cz-tin"); void t.offsetWidth; t.classList.add("cz-tin"); }, 1800); }
    return box; };
  function modal(title, ...body) {
    const close = () => { m.classList.add("out"); setTimeout(() => m.remove(), 200); };
    const m = E("div", { class: "cz-modal", onclick: (e) => { if (e.target === m) close(); } },
      E("div", { class: "cz-mbox" }, E("div", { class: "cz-mhead" }, E("b", {}, title), E("button", { class: "cz-x", type: "button", "aria-label": "Close", onclick: close }, "✕")), E("div", { class: "cz-mbody" }, ...body)));
    document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });
    document.body.append(m);
  }
  function proofLines(l, names) {
    if (!l) return E("p", { class: "cz-noproof" }, "No lines were given, so there's nothing to check.");
    const src = S.code.split("\n"), a = Math.max(1, l[0]), b = Math.min(src.length, Math.max(a, l[1]));
    if (a > src.length) return E("p", { class: "cz-noproof" }, `Line ${l[0]} doesn't exist (the code has ${src.length} lines).`);
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ns = (names || []).map((n) => String(n).split(".").pop()).filter((n) => n && n.length > 1);
    const re = ns.length ? new RegExp(`(${ns.map(esc).join("|")})`, "gi") : null, end = Math.min(b, a + 6), rows = [];
    for (let n = a; n <= end; n++) { const parts = re ? (src[n - 1] ?? "").split(re) : [src[n - 1] ?? ""]; rows.push(E("div", { class: "cz-pl" }, E("i", {}, String(n)), E("span", {}, ...parts.map((x, k) => (k % 2 ? E("mark", {}, x) : x))))); }
    if (b > end) rows.push(E("div", { class: "cz-pl more" }, E("i", {}, "…"), E("span", {}, `${b - end} more lines`)));
    return E("div", { class: "cz-proof" }, ...rows);
  }
  /** Real outside sources (official docs, real videos), each checked to exist by the hub. */
  function refsBox(refs) {
    if (!refs?.length) return null;
    return E("div", { class: "cz-refs" }, E("small", {}, "🌍 Real-world proof"),
      ...refs.map((r) => E("a", { class: "cz-ref cz-" + r.type, href: r.url, target: "_blank", rel: "noopener noreferrer" },
        r.type === "video" && r.thumb ? E("img", { src: r.thumb, alt: "", loading: "lazy" }) : E("i", {}, r.type === "video" ? "▶" : "📘"),
        E("span", {}, E("b", {}, r.title), E("small", {}, `${r.source}${r.checked ? ` · link checked ${new Date(r.checked).toLocaleDateString()}` : ""}`)))));
  }
  function ring(pct, bar, label) {
    const R = 44, C = 2 * Math.PI * R, tone = pct >= bar ? "ok" : pct >= 70 ? "warn" : "bad";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("viewBox", "0 0 104 104"); svg.setAttribute("class", "cz-ring"); svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = `<circle cx="52" cy="52" r="${R}" class="bg"/><circle cx="52" cy="52" r="${R}" class="fg" stroke-dasharray="${C}" stroke-dashoffset="${C}" style="--to:${C * (1 - pct / 100)}"/><line x1="52" y1="2" x2="52" y2="14" class="bar" transform="rotate(${bar * 3.6} 52 52)"/>`;
    const num = E("b", {}, "0%");
    // count up with the stroke (700 ms, same ease), then settle the colour once
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches, t0 = performance.now(), ease = (x) => 1 - Math.pow(1 - x, 4);
    const tick = (t) => { const k = still ? 1 : Math.min(1, (t - t0) / 700); num.textContent = `${Math.round(pct * ease(k))}%`; if (k < 1) requestAnimationFrame(tick); else svg.classList.add(tone); };
    requestAnimationFrame(tick);
    return E("div", { class: "cz-ringw" }, svg, E("div", { class: "cz-ringt" }, num, E("small", {}, label)));
  }


  // ---------- the stepper
  const STEPS = [["⌨", "Give", "code + requirement"], ["🧩", "Logic", "every line explained"], ["🧠", "Reasoning", "short, with proof"], ["⚖", "Human vs AI", "who gets it right"], ["📄", "Report", "copy or download"]];
  function go(n) {
    S.step = n;
    panes.forEach((p, i) => { p.hidden = i !== n; if (i === n) { p.classList.remove("cz-in"); void p.offsetWidth; p.classList.add("cz-in"); } });
    chips.forEach((c, i) => { c.classList.toggle("on", i === n); c.classList.toggle("done", i !== n && ((i === 0 && !!S.logic) || (i === 1 && !!S.logic) || (i === 2 && !!S.reason))); });
    root.querySelector(".cz-steps")?.style.setProperty("--p", `${(n / 4) * 100}%`);
    if (n === 3) drawHva();
    if (n === 4) drawReport();
    root.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const unlocked = (i) => i === 0 || (i === 1 && S.logic) || (i === 2 && S.reason) || (i === 3 && S.req.trim()) || (i === 4 && (S.reason || S.logic));

  // ---------- step 1: give
  const measure = (() => { let t; return () => { clearTimeout(t); t = setTimeout(async () => {
    S.code = codeBox.value; S.req = reqBox.value;
    if (!S.code.trim()) { fill(meter, E("span", {}, "Paste code in any language, or try an example")); go1.disabled = true; return; }
    go1.disabled = false;
    try { const r = await J("/api/cirro/read", { code: S.code, requirement: S.req });
      fill(meter, E("span", { class: "k" }, r.kind), E("span", {}, `${r.lines} lines`), E("span", { class: r.req_points ? "rq" : "" }, r.req_points ? `${r.req_points} requirement point${r.req_points > 1 ? "s" : ""}` : "no requirement yet"),
        r.hidden.length ? E("span", { class: "lock" }, `🔒 hides ${tally(r.hidden)}`) : null);
    } catch { /* ignore */ } }, 300); }; })();
  function fileBtn(label, accept, onFile) {
    const inp = E("input", { type: "file", accept, hidden: true, onchange: () => { if (inp.files[0]) onFile(inp.files[0]); inp.value = ""; } });
    return [E("button", { class: "cz-mini", type: "button", onclick: () => inp.click() }, label), inp];
  }
  function dropOn(box, onFile) {
    box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("over"); });
    box.addEventListener("dragleave", () => box.classList.remove("over"));
    box.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  }
  function stepGive(examples, rs) {
    codeBox = E("textarea", { class: "cz-ta code", spellcheck: "false", placeholder: "Paste the script: Apex, C, Python, Java, JavaScript, SQL…\nor drop the file here", "aria-label": "Code", oninput: measure });
    reqBox = E("textarea", { class: "cz-ta", placeholder: "What the customer asked for, one point per line,\nor drop their file here (Word, PDF, email)", "aria-label": "Customer requirement", oninput: measure });
    meter = E("div", { class: "cz-meter" });
    const reqChip = E("div", { class: "cz-fchip", hidden: true });
    const loadCode = async (f) => { codeBox.value = await f.text(); S.title = f.name; measure(); };
    const loadReq = async (f) => {
      reqChip.hidden = false; reqChip.className = "cz-fchip"; fill(reqChip, `Reading ${f.name}…`);
      try { const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });
        const d = await J("/api/cirro/extract", { name: f.name, data: b64 }); reqBox.value = d.text; S.reqSource = "customer"; measure();
        fill(reqChip, E("b", {}, `📄 ${f.name}`), ` · ${d.points} point${d.points === 1 ? "" : "s"} found`, E("button", { class: "cz-x sm", type: "button", "aria-label": "Remove", onclick: () => { reqBox.value = ""; reqChip.hidden = true; measure(); } }, "✕"));
      } catch (e) { reqChip.className = "cz-fchip bad"; fill(reqChip, `${f.name}: ${e.message}`); }
    };
    const codeCard = E("div", { class: "cz-box" }, E("div", { class: "cz-bhead" }, E("b", {}, "⌨ The code"), ...fileBtn("Open file", ".cls,.trigger,.apex,.c,.h,.cpp,.py,.js,.ts,.java,.cs,.php,.sql,.sh,.txt", loadCode)), codeBox);
    // guess the requirement from the code alone: every point is tied to the lines that implement it
    doGuess = async (auto = false) => {
      if (!codeBox.value.trim()) { codeBox.focus(); codeBox.closest(".cz-box").classList.add("shake"); setTimeout(() => codeBox.closest(".cz-box").classList.remove("shake"), 400); return; }
      guessBtn.disabled = true; guessBtn.textContent = "✨ Reading the code…";
      try {
        const g = await J("/api/cirro/guess-req", { code: codeBox.value, model: modelSel.value });
        const text = g.points.map((p) => p.text).join("\n"), before = reqBox.value;
        const apply = () => {
          reqBox.value = text; S.reqSource = "guessed"; measure();
          reqBox.classList.remove("cz-glow"); void reqBox.offsetWidth; reqBox.classList.add("cz-glow");
          reqChip.hidden = false; reqChip.className = "cz-fchip guess";
          fill(reqChip, E("b", {}, auto ? "✨ Auto-written because no requirement was given" : "✨ Guessed from the code"), ` · ${g.points.length} point${g.points.length === 1 ? "" : "s"}, each tied to the lines that do it · by ${g.source === "ai" ? g.by.split("/").pop() : "fixed rules (the AI didn't answer)"} · edit anything that's wrong`,
            g.points.length ? E("button", { class: "cz-mini cz-xs", type: "button", onclick: () => modal("Where each guessed point comes from", E("div", { class: "cz-mlist" }, g.points.map((p) => E("div", { class: "cz-mi" }, E("p", {}, E("b", {}, p.text)), proofLines(p.lines, p.names))))) }, "see proof") : null,
            before.trim() ? E("button", { class: "cz-mini cz-xs", type: "button", onclick: () => { reqBox.value = before; S.reqSource = "customer"; reqChip.hidden = true; measure(); } }, "↶ undo") : null);
        };
        if (!before.trim()) apply();
        else {
          // the customer's version is already there: show both side by side and let them choose
          const cust = splitPoints(before);
          modal("Customer asked vs what the code does", E("div", { class: "cz-vsreq" },
            E("div", {}, E("h4", {}, `📋 Customer asked (${cust.length})`), E("ul", {}, cust.map((x) => E("li", {}, x)))),
            E("div", {}, E("h4", {}, `✨ The code does (${g.points.length})`), E("ul", {}, g.points.map((p) => E("li", {}, p.text, E("small", {}, p.lines ? ` · line ${p.lines[0]}${p.lines[1] !== p.lines[0] ? "-" + p.lines[1] : ""}` : "")))))),
            E("p", { class: "cz-hint" }, "If these say the same thing, the code matches what was asked. Step 3 checks it point by point."),
            E("div", { class: "cz-bar end" },
              E("button", { class: "cz-mini", type: "button", onclick: (e) => e.target.closest(".cz-modal").querySelector(".cz-x").click() }, "Keep the customer's"),
              E("button", { class: "cz-go", type: "button", onclick: (e) => { apply(); e.target.closest(".cz-modal").querySelector(".cz-x").click(); } }, "Use the guessed one")));
        }
      } catch (e) { alert(e.message); }
      guessBtn.disabled = false; guessBtn.textContent = "✨ Guess from the code";
    };
    const guessBtn = E("button", { class: "cz-mini cz-guess", type: "button", onclick: () => doGuess() }, "✨ Guess from the code");
    const reqCard = E("div", { class: "cz-box" }, E("div", { class: "cz-bhead" }, E("b", {}, "📋 Customer requirement"), E("div", { class: "cz-bbtns" }, guessBtn, ...fileBtn("Add their file", ".docx,.pdf,.eml,.txt,.md,.rtf", loadReq))), reqChip, reqBox);
    reqBox.addEventListener("input", () => { if (S.reqSource === "guessed") S.reqSource = "edited"; });
    dropOn(codeCard, loadCode); dropOn(reqCard, loadReq);
    const GROUPS = [["yours", "Your own key"], ["free", "Free"], ["low", "Paid · low cost"], ["premium", "Paid · premium"]];
    modelSel = E("select", { class: "cz-sel", "aria-label": "Reasoning model" }, GROUPS.map(([g, l]) => { const ms = rs.models.filter((m) => m.tier === g);
      return ms.length ? E("optgroup", { label: `${l} (${ms.length})` }, ms.map((m) => E("option", { value: m.id, selected: m.id === rs.default }, `${m.best ? "★ " : ""}${m.label}${m.free ? "" : ` · ~$${m.per_check < 0.01 ? m.per_check.toFixed(3) : m.per_check.toFixed(2)}`}`))) : null; }));
    const ex = E("select", { class: "cz-sel ghost", "aria-label": "Try an example", onchange: () => { const x = examples.find((y) => y.id === ex.value); if (x) { codeBox.value = x.code; reqBox.value = x.requirement || ""; S.title = x.title; reqChip.hidden = true; measure(); } ex.value = ""; } },
      E("option", { value: "" }, "✨ Try an example"), examples.map((x) => E("option", { value: x.id }, x.title)));
    go1 = E("button", { class: "cz-go", type: "button", disabled: true, onclick: buildLogic }, "Build the logic →");
    return E("div", { class: "cz-pane" },
      E("div", { class: "cz-two" }, codeCard, reqCard),
      E("div", { class: "cz-bar" }, ex, meter, E("span", { class: "cz-grow" }), E("label", { class: "cz-msel", title: `${rs.models.length} reasoning models, live from the market` }, E("span", {}, "🧠"), modelSel), go1));
  }

  // ---------- step 2: every line in plain English
  let logicPane;
  async function buildLogic() {
    // no requirement given: write one from the code first (AI, or the rules as a fallback), and say so
    if (!reqBox.value.trim() && codeBox.value.trim()) { go1.disabled = true; go1.textContent = "Writing the requirement…"; await doGuess(true); }
    S.code = codeBox.value; S.req = reqBox.value; S.reason = null;
    go1.disabled = true; go1.textContent = "Reading every line…";
    fill(logicPane, waitBox("Reading every line and writing it in plain English.", STAGES.logic)); go(1);
    try { S.logic = await J("/api/cirro/explain", { code: S.code, model: modelSel.value }); drawLogic(); sound(); go(1); if (S.logic.coverage.explained >= S.logic.coverage.lines) lightPromise(0); }
    catch (e) { fill(logicPane, E("div", { class: "cz-err" }, "Couldn't read the code: ", e.message)); }
    go1.disabled = false; go1.textContent = "Build the logic →";
  }
  function drawLogic() {
    const L = S.logic, src = S.code.split("\n");
    let mode = "map";
    const list = E("div", { class: "cz-logic" });
    const paint = () => fill(list, L.groups.filter((g) => mode === "all" || IMPORTANT.has(g.kind) || (g.check && g.check !== "ok")).map((g, i) =>
      E("div", { class: `cz-lrow ${g.kind || ""} ${g.check && g.check !== "ok" ? "flag" : ""}`, style: `--d:${Math.min(i * 25, 400)}ms`, "data-from": g.lines[0], "data-to": g.lines[1] },
        E("div", { class: "cz-lcode" }, src.slice(g.lines[0] - 1, Math.min(g.lines[1], g.lines[0] + 3)).map((t, k) => E("div", {}, E("i", {}, String(g.lines[0] + k)), E("span", {}, t || " "))),
          g.lines[1] > g.lines[0] + 3 ? E("div", { class: "more" }, E("i", {}, "…"), E("span", {}, `to line ${g.lines[1]}`)) : null),
        E("div", { class: "cz-lsay" }, E("b", { class: "cz-kic", "aria-hidden": "true" }, KIND[g.kind] || (g.source === "ai" ? "✦" : "·")), E("span", {}, g.says),
          g.check && g.check !== "ok" ? E("em", { class: "cz-flag", title: g.why || "" }, "check this") : null,
          g.refs?.length ? E("button", { class: "cz-mini cz-xs", type: "button", onclick: () => modal(g.says, refsBox(g.refs)) }, "🌍 proof") : null))));
    paint();
    const c = L.coverage, risks = L.risks.length;
    // one block per line of the code: proof that every single line was gone through
    const riskLines = new Set(); L.risks.forEach((f) => { for (let n = f.lines[0]; n <= f.lines[1]; n++) riskLines.add(n); });
    const by = new Array(src.length + 1).fill(null);
    L.groups.forEach((g) => { for (let n = g.lines[0]; n <= g.lines[1]; n++) if (!by[n] || g.source === "ai") by[n] = g.source; });
    const jumpTo = (n) => { if (mode !== "all") { mode = "all"; logicPane.querySelectorAll(".cz-tog").forEach((b, k) => b.classList.toggle("on", k === 0)); paint(); }
      const row = [...list.querySelectorAll(".cz-lrow")].find((r) => +r.dataset.from <= n && +r.dataset.to >= n);
      if (row) { row.scrollIntoView({ behavior: "smooth", block: "center" }); row.classList.remove("ping"); void row.offsetWidth; row.classList.add("ping"); } };
    const counts = { ai: 0, rules: 0, empty: 0, risk: 0 };
    const map = E("div", { class: "cz-lmap", role: "img", "aria-label": "Every line of the code, coloured by who explained it" }, src.map((t, k) => {
      const n = k + 1, st = riskLines.has(n) ? "risk" : by[n] ? by[n] : "empty"; counts[st]++;
      return E("i", { class: st, title: `Line ${n}: ${st === "risk" ? "risk" : st === "ai" ? "explained by the AI" : st === "rules" ? "explained by the rules" : "blank or bracket"}`, style: `--d:${Math.min(k, 200) * 4}ms`, onclick: () => st !== "empty" && jumpTo(n) });
    }));
    const riskPanel = risks ? E("div", { class: "cz-risks" }, E("b", {}, `⚠ ${risks} risk${risks > 1 ? "s" : ""} in this code`),
      ...L.risks.map((f) => E("div", { class: "cz-risk" }, E("button", { class: "cz-ln", type: "button", onclick: () => jumpTo(f.lines[0]) }, f.lines[0] === f.lines[1] ? `line ${f.lines[0]}` : `lines ${f.lines[0]} to ${f.lines[1]}`),
        E("span", {}, f.text), f.refs?.length ? E("button", { class: "cz-mini cz-xs", type: "button", onclick: () => modal(f.text, refsBox(f.refs)) }, "🌍 proof") : null))) : null;
    // the logic map: drawn by Archify (github.com/tt-a1i/archify) from the code's checks and actions
    const mapBox = E("div", { class: "cz-map", hidden: true });
    // dig mode: Archify draws a code-backed overview; click a function to dig into its logic, Back returns
    const showMap = async () => {
      list.hidden = true; mapBox.hidden = false;
      if (mapBox.dataset.code === S.code) return;
      fill(mapBox, waitBox("Drawing the code-backed diagram.", STAGES.map));
      try { const r = await J("/api/cirro/dig", { code: S.code, title: S.title || "The script" }); mapBox.dataset.code = S.code;
        const f = E("iframe", { class: "cz-mapframe", title: "Code-backed diagram: overview, click a function to dig in", sandbox: "allow-scripts allow-downloads allow-popups allow-same-origin", src: r.url });
        const home = E("button", { class: "cz-mini cz-xs", type: "button", onclick: () => { f.src = r.url; } }, "↺ Back to overview");
        fill(mapBox, E("div", { class: "cz-digbar" },
          E("span", { class: "cz-hint" }, E("b", {}, "Dig mode. "), `${r.functions} function${r.functions === 1 ? "" : "s"} and ${r.data} kind${r.data === 1 ? "" : "s"} of data. Click a function to dig into its checks and actions. Every box cites its lines, checked against the code by Archify${r.dropped.length ? ` (${r.dropped.length} citation${r.dropped.length > 1 ? "s" : ""} failed and ${r.dropped.length > 1 ? "were" : "was"} left out)` : ""}.`), home), f);
      } catch (e) { fill(mapBox, E("div", { class: "cz-err" }, "Couldn't draw the diagram: ", e.message)); }
    };
    const tog = (m, label) => E("button", { class: "cz-tog" + (mode === m ? " on" : ""), type: "button", onclick: (e) => { e.currentTarget.parentNode.querySelectorAll(".cz-tog").forEach((b) => b.classList.toggle("on", b === e.currentTarget));
      if (m === "map") { showMap(); return; } mapBox.hidden = true; list.hidden = false; mode = m; paint(); } }, label);
    fill(logicPane,
      E("div", { class: "cz-lhead" },
        E("div", { class: "cz-cov" }, ring(100, 100, "explained"), E("div", {}, E("b", {}, `Every line explained: ${c.explained} of ${c.lines}`),
          E("p", {}, L.model ? `${c.by_ai} by ${L.model.split("/").pop()}, the rest by fixed rules` : `By fixed rules${L.ai_error ? " (the AI didn't answer)" : ""}`),
          E("div", { class: "cz-pills" }, E("span", { class: "k" }, L.lang), risks ? E("span", { class: "bad" }, `⚠ ${risks} risk${risks > 1 ? "s" : ""}`) : E("span", { class: "ok" }, "no risks found"),
            L.hidden?.length ? E("span", { class: "lock" }, `🔒 hid ${tally(L.hidden)}`) : null))),
        E("div", { class: "cz-togs" }, tog("map", "Diagram · dig in"), tog("all", "Every line"), tog("key", "Only what matters"))),
      E("div", { class: "cz-mapwrap" }, E("div", { class: "cz-maphead" }, E("b", {}, `Line check: all ${src.length} lines`),
          E("span", { class: "ai" }, `${counts.ai} AI`), E("span", { class: "rules" }, `${counts.rules} rules`), E("span", { class: "risk" }, `${counts.risk} risk`), E("span", { class: "empty" }, `${counts.empty} blank or bracket`)), map),
      riskPanel,
      list, mapBox,
      E("div", { class: "cz-bar end" }, S.req.trim() ? null : E("span", { class: "cz-hint" }, "Add the customer requirement in step 1 to check against it"),
        E("button", { class: "cz-go", type: "button", onclick: reason }, S.req.trim() ? "Reason against the requirement →" : "Reason about the code →")));
    if (mode === "map") showMap();
  }

  // ---------- step 3: reasoning, broken down, every card with proof
  let reasonPane;
  async function reason() {
    fill(reasonPane, waitBox("A high-reasoning model is thinking it through. This can take a minute.", STAGES.reason)); go(2);
    try {
      const statements = (S.logic?.groups || []).filter((g) => g.source === "ai").map((g) => ({ text: g.says, lines: g.lines, check: g.check || "ok" }));
      S.reason = await J("/api/cirro/reason", { code: S.code, requirement: S.req, model: modelSel.value, statements });
      drawReason(); sound(); go(2); lightPromise(1); if (S.reason.match.pct >= S.reason.match.bar) lightPromise(2);
    } catch (e) {
      fill(reasonPane, E("div", { class: "cz-err" }, E("b", {}, "The reasoning model didn't answer. "), e.message,
        E("p", {}, "Pick another model in step 1 (free ones are at the top), or connect your own key."),
        E("div", { class: "cz-bar" }, E("button", { class: "cz-mini", type: "button", onclick: () => go(0) }, "← Pick another model"), E("a", { class: "cz-mini", href: "#account/keys" }, "Connect a key"))));
    }
  }
  function card(q) {
    const [tone, label, ic] = ST[q.status] || ST.unclear, ok = q.check === "ok" || q.check === "absent";
    const c = E("div", { class: `cz-card ${tone}`, tabindex: 0, role: "button", "aria-label": `${label}: ${q.point}. Press to see the proof`,
      onclick: (e) => { if (!e.target.closest("a")) c.classList.toggle("flip"); }, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); c.classList.toggle("flip"); } } },
      E("div", { class: "cz-inner" },
        E("div", { class: "cz-front" }, E("div", { class: "cz-stat" }, E("b", {}, ic), label), E("h4", {}, q.point), E("p", {}, q.text),
          q.quote && !q.quote_ok ? E("small", { class: "cz-qwarn", title: q.quote }, "⚠ the AI's quote isn't in the requirement") : null,
          E("span", { class: "cz-turn" + (ok ? "" : " bad") }, ok ? (q.check === "absent" ? "✓ confirmed missing · tap for proof" : "✓ proof found · tap to see") : "⚠ no proof · tap to see why")),
        E("div", { class: "cz-back" }, E("div", { class: "cz-bk" }, E("b", {}, ok ? "Proof from the code" : "Couldn't prove this"), q.lines ? E("small", {}, q.lines[0] === q.lines[1] ? `line ${q.lines[0]}` : `lines ${q.lines[0]} to ${q.lines[1]}`) : null),
          q.edge_case ? E("p", { class: "cz-edge" }, E("b", {}, "What if: "), q.edge_case) : null,
          q.why && !ok ? E("p", { class: "cz-why" }, q.why) : q.check === "absent" ? E("p", { class: "cz-why ok" }, q.why) : null, proofLines(q.lines, q.names), refsBox(q.refs))));
    return c;
  }
  // ponytail-review findings: must / should / nice, each with case, smallest fix and the cost of skipping it
  const GROUP = { must: ["bad", "Must fix"], should: ["warn", "Should fix"], nice: ["ok", "Nice to have"] };
  function findingsModal(items) {
    const box = E("div", { class: "cz-flist" });
    for (const g of ["must", "should", "nice"]) {
      const xs = items.filter((x) => (x.group || "should") === g); if (!xs.length) continue;
      box.append(E("h4", { class: "cz-fg " + GROUP[g][0] }, `${GROUP[g][1]} (${xs.length})`),
        ...xs.map((x) => E("div", { class: "cz-find " + GROUP[g][0] },
          E("div", { class: "cz-fhead" }, E("b", {}, x.title || x.text), x.kind === "hard" ? E("em", { class: "cz-hard" }, "certain") : E("em", {}, "depends on use")),
          x.context ? E("small", { class: "cz-fctx" }, x.context) : null,
          E("dl", {},
            x.text ? [E("dt", {}, "Problem"), E("dd", {}, x.text)] : null,
            x.trigger ? [E("dt", {}, "When it happens"), E("dd", {}, x.trigger)] : null,
            x.fix ? [E("dt", {}, "Smallest fix"), E("dd", {}, x.fix)] : null,
            x.if_we_skip ? [E("dt", {}, "If we skip it"), E("dd", {}, x.if_we_skip)] : null,
            x.how_to_confirm ? [E("dt", {}, "How to check"), E("dd", {}, x.how_to_confirm)] : null),
          proofLines(x.lines, x.names), refsBox(x.refs))));
    }
    modal("What could go wrong", E("p", { class: "cz-hint" }, "Each finding has a concrete case and the smallest fix. “Certain” means it will happen; the rest depend on how the code is used."), box);
  }
  // grilling: decisions only; "yes" accepts the recommendation; follow-ups wait for the questions they depend on
  function questionsModal(qs) {
    const now = qs.filter((q) => !q.depends_on?.length), later = qs.filter((q) => q.depends_on?.length);
    const row = (q) => E("div", { class: "cz-q" }, E("b", {}, q.question), q.recommended ? E("small", {}, E("span", {}, "Recommended: "), q.recommended) : null);
    modal("Decide before going ahead", E("p", { class: "cz-hint" }, "Only decisions the code can't answer. Saying yes accepts the recommendation."),
      E("div", { class: "cz-qlist" }, now.map(row)),
      later.length ? E("details", { class: "cz-qlater" }, E("summary", {}, `After these are answered (${later.length})`), E("div", { class: "cz-qlist" }, later.map(row))) : null);
  }
  const qText = (q) => (typeof q === "string" ? q : `${q.question}${q.recommended ? ` (recommended: ${q.recommended})` : ""}`);

  function drawReason() {
    const r = S.reason, m = r.match, pass = m.pct >= m.bar;
    const nReq = r.requirements.length, nMet = r.requirements.filter((q) => q.status === "met").length;
    const tone = !nReq ? "warn" : nMet === nReq ? "ok" : nMet / nReq >= 0.5 ? "warn" : "bad";
    const failing = [...r.requirements, ...r.risks, ...r.extra].filter((x) => x.check && x.check !== "ok" && x.check !== "absent");
    const listModal = (title, items) => modal(title, E("div", { class: "cz-mlist" }, items.map((x) => E("div", { class: "cz-mi" }, E("p", {}, x.severity ? E("em", { class: "cz-sev " + x.severity }, x.severity) : null, x.text), proofLines(x.lines, x.names), refsBox(x.refs)))));
    const cards = nReq ? r.requirements.map(card) : [E("div", { class: "cz-empty" }, "No customer requirement was given. Add one in step 1 to see it checked point by point.")];
    fill(reasonPane,
      E("div", { class: "cz-top" },
        E("div", { class: `cz-big ${tone}` }, E("small", {}, nReq ? (S.reqSource === "guessed" ? "Match against the requirement guessed from the code" : "Requirement match") : "Reasoning"), E("b", { class: "cz-count" }, nReq ? `${nMet} of ${nReq} met` : "Done"),
          E("ul", {}, (r.tldr?.length ? r.tldr : ["See the cards below."]).map((t) => E("li", {}, t)))),
        E("div", { class: "cz-proofbox" }, ring(m.pct, m.bar, "proof match"),
          E("div", {}, E("b", { class: pass ? "ok" : "bad" }, pass ? `Above ${m.bar}% ✓` : `Below ${m.bar}%`),
            E("p", {}, `${m.verified} of ${m.claims} claims checked against the real code.`),
            failing.length ? E("button", { class: "cz-mini bad", type: "button", onclick: () => listModal(`Check these ${failing.length} yourself`, failing) }, `⚠ check ${failing.length}`) : E("span", { class: "cz-okline" }, "Everything has proof")))),
      E("div", { class: "cz-cards" }, cards),
      E("div", { class: "cz-bar" },
        r.risks.length ? E("button", { class: "cz-mini bad", type: "button", onclick: () => findingsModal(r.risks) }, `⚠ ${r.risks.length} finding${r.risks.length > 1 ? "s" : ""}${r.risks.some((x) => x.group === "must") ? ` · ${r.risks.filter((x) => x.group === "must").length} must fix` : ""}`) : null,
        r.lean?.length ? E("button", { class: "cz-mini", type: "button", onclick: () => listModal("Could be deleted or made smaller", r.lean) }, `🧹 ${r.lean.length} to trim`) : null,
        r.extra.length ? E("button", { class: "cz-mini", type: "button", onclick: () => listModal("Does things nobody asked for", r.extra) }, `➕ ${r.extra.length} not asked for`) : null,
        r.questions.length ? E("button", { class: "cz-mini", type: "button", onclick: () => questionsModal(r.questions) }, `❓ ${r.questions.filter((q) => !q.depends_on?.length).length} to decide`) : null,
        r.explanation ? E("button", { class: "cz-mini", type: "button", onclick: () => modal(`Full reasoning by ${r.model}`, E("div", { class: "cz-long" }, r.explanation.split(/\n+/).map((p) => E("p", {}, p)))) }, "📖 Full reasoning") : null,
        E("span", { class: "cz-grow" }),
        E("button", { class: "cz-mini", type: "button", onclick: () => go(4) }, "📄 Report"),
        nReq ? E("button", { class: "cz-go", type: "button", onclick: () => go(3) }, "Human vs AI →") : null));
  }

  // ---------- step 4: human vs AI
  let hvaPane;
  const splitPoints = (t) => { const raw = t.split(/\n+/).map((x) => x.trim()).filter((x) => x.length > 2), bul = raw.filter((x) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(x));
    return (bul.length >= 2 ? bul : raw).map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")).slice(0, 25); };
  async function drawHva() {
    const points = S.reason?.requirements?.map((q) => q.point) ?? splitPoints(S.req);
    const mine = points.map(() => ({ human: null }));
    const stats = await J("/api/cirro/hva").catch(() => ({ stats: { checks: 0, points: 0 }, rows: [] }));
    const sb = stats.stats;
    const board = E("div", { class: "cz-board" },
      E("div", { class: "cz-vs" }, E("div", { class: "h" }, E("i", {}, "🧑"), E("b", {}, String(sb.human_right ?? 0)), E("small", {}, "human right")),
        E("div", { class: "mid" }, E("b", {}, `${sb.agree_pct ?? 0}%`), E("small", {}, "agree")),
        E("div", { class: "a" }, E("i", {}, "🤖"), E("b", {}, String(sb.ai_right ?? 0)), E("small", {}, "AI right"))),
      E("p", {}, `${sb.checks} comparisons · ${sb.points} points · ${sb.disagree ?? 0} disagreements, ${sb.judged ?? 0} settled`));
    const rows = E("div", { class: "cz-hrows" });
    const paint = () => fill(rows, points.map((p, i) => E("div", { class: "cz-hrow", style: `--d:${i * 40}ms` }, E("b", {}, p),
      E("div", { class: "cz-hpick" }, ...["met", "partial", "missing", "conflict"].map((k) => E("button", { type: "button", class: `cz-hb ${ST[k][0]}${mine[i].human === k ? " on" : ""}`, onclick: () => { mine[i].human = k; paint(); } }, `${ST[k][2]} ${ST[k][1]}`))))));
    paint();
    const cmp = E("button", { class: "cz-go", type: "button", onclick: async () => {
      if (mine.some((x) => !x.human)) { cmp.classList.add("shake"); setTimeout(() => cmp.classList.remove("shake"), 400); return; }
      if (!S.reason) { cmp.textContent = "Getting the AI's answer…"; await reason(); if (!S.reason) return; }
      const ai = S.reason.requirements;
      const src = S.code.split("\n");
      const payload = points.map((p, i) => { const q = ai[i], l = q?.lines;
        return { point: p, human: mine[i].human, ai: q?.status, proof: q ? q.check === "ok" || q.check === "absent" : false,
          ai_text: q?.text, lines: l, names: q?.names, refs: q?.refs,
          code: l ? src.slice(Math.max(0, l[0] - 1), Math.min(src.length, l[0] + 6, l[1])).map((t, k) => ({ n: l[0] + k, t })) : [] }; });
      const saved = await J("/api/cirro/hva", { title: S.title, model: S.reason.model, points: payload }).catch((e) => { alert(e.message); return null; });
      if (saved) { S.hva = saved.row; go(3); showCompare(saved.row); }
    } }, "Compare with the AI →");
    const history = stats.rows.length ? E("details", { class: "cz-hist" }, E("summary", {}, `Past comparisons (${stats.rows.length})`), E("div", {}, stats.rows.map(histRow))) : null;
    fill(hvaPane, board,
      points.length ? E("div", { class: "cz-hask" }, E("p", { class: "cz-hint" }, S.reason ? "Give your own call for each point (you've seen the AI's already, so be honest)." : "Give your own call for each point first. The AI's answer stays hidden until you compare."), rows,
        E("div", { class: "cz-bar end" }, S.hva ? E("button", { class: "cz-mini", type: "button", onclick: () => go(4) }, "📄 Report") : null, cmp)) : E("div", { class: "cz-empty" }, "Add the customer requirement in step 1 first."),
      history);
  }
  function judgeBtns(row, i, p, after) {
    return E("div", { class: "cz-judge" }, E("small", {}, "Who was right?"), ...[["ai", "🤖 AI"], ["human", "🧑 Human"], ["both", "Both"], ["neither", "Neither"]].map(([k, l]) =>
      E("button", { type: "button", class: "cz-mini" + (p.right === k ? " on" : ""), onclick: async () => { await J("/api/cirro/hva/judge", { id: row.id, i, right: k }).catch((e) => alert(e.message)); p.right = k; after(); } }, l)));
  }
  function showCompare(row) {
    const box = E("div", { class: "cz-cmp" });
    const paint = () => fill(box, row.points.map((p, i) => { const same = p.human === p.ai;
      return E("div", { class: "cz-crow " + (same ? "same" : "diff"), style: `--d:${i * 60}ms` }, E("b", {}, p.point),
        E("div", { class: "cz-cv" }, E("span", { class: "cz-who" }, "🧑"), E("span", { class: "cz-st " + (ST[p.human] || ST.unclear)[0] }, (ST[p.human] || ST.unclear)[1]),
          E("span", { class: "cz-eq" }, same ? "=" : "≠"), E("span", { class: "cz-st " + (ST[p.ai] || ST.unclear)[0] }, (ST[p.ai] || ST.unclear)[1]), E("span", { class: "cz-who" }, "🤖"),
          p.proof && (p.code?.length || p.refs?.length) ? E("button", { type: "button", class: "cz-proofbtn", "aria-expanded": "false", onclick: (e) => { const box = e.currentTarget.closest(".cz-crow").querySelector(".cz-aiproof"); box.hidden = !box.hidden; e.currentTarget.setAttribute("aria-expanded", String(!box.hidden)); e.currentTarget.classList.toggle("on", !box.hidden); } }, "🔍 See the AI's proof")
            : E("em", { class: p.proof ? "ok" : "bad" }, p.proof ? "AI has proof" : "AI has no proof")),
        p.proof ? E("div", { class: "cz-aiproof", hidden: true },
          p.ai_text ? E("p", {}, E("b", {}, "🤖 The AI says: "), p.ai_text) : null,
          p.code?.length ? E("div", {}, E("small", { class: "cz-plab" }, p.lines ? `The code, ${p.lines[0] === p.lines[1] ? `line ${p.lines[0]}` : `lines ${p.lines[0]} to ${p.lines[1]}`}` : "The code"), savedProof(p.code, p.names)) : null,
          refsBox(p.refs)) : null,
        same ? E("small", { class: "cz-agree" }, "✓ You agree") : judgeBtns(row, i, p, () => { paint(); drawHva(); })); }));
    paint();
    const agree = row.points.filter((p) => p.human === p.ai).length;
    modal(`You and the AI agree on ${agree} of ${row.points.length}`, E("p", { class: "cz-hint" }, "Where you differ, check the proof cards in step 3 and settle who was right. It builds the score over time."), box);
    drawHva();
  }
  // proof lines saved with a comparison (shown even when the code is no longer on screen)
  function savedProof(rows, names) {
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ns = (names || []).map((n) => String(n).split(".").pop()).filter((n) => n && n.length > 1);
    const re = ns.length ? new RegExp(`(${ns.map(esc).join("|")})`, "gi") : null;
    return E("div", { class: "cz-proof" }, ...rows.map((r) => { const parts = re ? r.t.split(re) : [r.t]; return E("div", { class: "cz-pl" }, E("i", {}, String(r.n)), E("span", {}, ...parts.map((x, k) => (k % 2 ? E("mark", {}, x) : x)))); }));
  }
  function histRow(r) {
    const agree = r.points.filter((p) => p.human === p.ai).length;
    return E("div", { class: "cz-hh" }, E("b", {}, r.title), E("span", {}, `${agree}/${r.points.length} agree`), E("small", {}, `${r.by} · ${new Date(r.at).toLocaleDateString()} · ${(r.model || "").split("/").pop()}`),
      E("button", { class: "cz-mini", type: "button", onclick: () => showCompare(r) }, "Open"));
  }

  // ---------- step 5: the report (copy it to check it, then download it)
  let reportPane;
  const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const LBL = { met: "Met", partial: "Partly", missing: "Missing", conflict: "Conflicts", unclear: "Unclear" };
  const lineTxt = (l) => (l ? (l[0] === l[1] ? `line ${l[0]}` : `lines ${l[0]} to ${l[1]}`) : "no lines given");
  const codeAt = (l, max = 6) => { if (!l) return []; const src = S.code.split("\n"); const out = []; for (let n = l[0]; n <= Math.min(l[1], l[0] + max - 1, src.length); n++) out.push([n, src[n - 1] ?? ""]); return out; };
  const proofWord = (c) => (c === "ok" ? "proof found" : c === "absent" ? "confirmed missing" : c === "made_up" ? "names not in the code" : c === "wrong_lines" ? "lines don't match" : "no lines given");
  function reportData() {
    const r = S.reason, L = S.logic, who = (typeof AUTH !== "undefined" ? AUTH : null)?.state?.user?.name || "";
    return { title: S.title || "Code check", at: new Date(), who, lang: L?.lang || r?.lang || "", lines: L?.lines || S.code.split("\n").length,
      reqSource: S.reqSource === "guessed" ? "guessed from the code" : S.reqSource === "edited" ? "guessed from the code, then edited" : S.reqSource === "customer" ? "from the customer's file" : "typed in",
      r, L, hva: S.hva };
  }
  function reportMarkdown() {
    const d = reportData(), r = d.r, L = d.L, out = [];
    out.push(`# Cirrologix report: ${d.title}`, "", `${d.at.toLocaleString()}${d.who ? ` · ${d.who}` : ""} · ${d.lang} · ${d.lines} lines`, "");
    if (r) {
      const n = r.requirements.length, met = r.requirements.filter((q) => q.status === "met").length;
      out.push("## Summary", "", n ? `- Requirement match: ${met} of ${n} met (requirement ${d.reqSource})` : "- No requirement given", `- Proof match: ${r.match.pct}% (${r.match.verified} of ${r.match.claims} claims found in the code; the bar is ${r.match.bar}%)`,
        L ? `- Every line explained: ${L.coverage.explained} of ${L.coverage.lines} (${L.coverage.by_ai} by the AI, the rest by fixed rules)` : "", `- Risks: ${(L?.risks || []).length + (r.risks || []).length} (${(L?.risks || []).length} found in the code + ${(r.risks || []).length} from the AI reasoning)`, `- Reasoning model: ${r.model}`, "");
      if (r.tldr?.length) out.push("**In short:**", ...r.tldr.map((t) => `- ${t}`), "");
      if (n) { out.push("## The requirement, point by point", "");
        r.requirements.forEach((q, i) => { out.push(`${i + 1}. **${LBL[q.status] || q.status}**: ${q.point}`, `   - ${q.text}`, `   - Proof: ${proofWord(q.check)}, ${lineTxt(q.lines)}${q.why && q.check !== "ok" ? ` (${q.why})` : ""}`);
          const c = codeAt(q.lines); if (c.length) out.push("   ```", ...c.map(([n, t]) => `   ${String(n).padStart(4)}| ${t}`), "   ```");
          (q.refs || []).forEach((x) => out.push(`   - Source: [${x.title}](${x.url}) (${x.source})`)); }); out.push(""); }
      if (r.extra.length) out.push("## Does things nobody asked for", "", ...r.extra.map((x) => `- ${x.text} (${lineTxt(x.lines)})`), "");
      if (r.questions.length) out.push("## Ask before going ahead", "", ...r.questions.map((x) => `- ${qText(x)}`), "");
    }
    const risks = L?.risks || [];
    if (risks.length || r?.risks?.length) { out.push("## Risks", "");
      risks.forEach((f) => { out.push(`- **${lineTxt(f.lines)}**: ${f.text}`); (f.refs || []).forEach((x) => out.push(`  - Source: [${x.title}](${x.url}) (${x.source})`)); });
      (r?.risks || []).forEach((x) => { out.push(`- **${x.title || x.text}** (${({ must: "must fix", should: "should fix", nice: "nice to have" })[x.group] || x.severity || "risk"}, ${lineTxt(x.lines)})`);
        for (const [k, l] of [["text", "Problem"], ["trigger", "When it happens"], ["fix", "Smallest fix"], ["if_we_skip", "If we skip it"], ["how_to_confirm", "How to check"]]) if (x[k] && !(k === "text" && x[k] === x.title)) out.push(`  - ${l}: ${x[k]}`); });
      (r?.lean || []).forEach((x) => out.push(`- **Could be trimmed** (${lineTxt(x.lines)}): ${x.text}`)); out.push(""); }
    if (d.hva) { const a = d.hva.points.filter((p) => p.human === p.ai).length; out.push("## Human vs AI", "", `You and the AI agreed on ${a} of ${d.hva.points.length}.`, "", "| Point | Human | AI | Who was right |", "|---|---|---|---|",
      ...d.hva.points.map((p) => `| ${p.point.replace(/\|/g, "/")} | ${LBL[p.human] || "-"} | ${LBL[p.ai] || "-"} | ${p.human === p.ai ? "agree" : p.right || "not settled"} |`), ""); }
    if (L) { out.push("## Appendix: every line in plain English", ""); L.groups.forEach((g) => out.push(`- ${lineTxt(g.lines)}: ${g.says}${g.source === "ai" ? "" : " (rules)"}`)); out.push(""); }
    out.push("---", "Proof match counts the AI's claims whose names exist in the code and whose cited lines show them. Sources are real pages and videos, link-checked by the hub.");
    return out.filter((x) => x !== "").join("\n").replace(/\n(#+ )/g, "\n\n$1").replace(/\n(\d+\. \*\*)/g, "\n$1");
  }
  function reportHtml() {
    const d = reportData(), r = d.r, L = d.L;
    const code = (l, names) => { const c = codeAt(l); if (!c.length) return ""; const ns = (names || []).map((n) => String(n).split(".").pop()).filter((n) => n && n.length > 1);
      const hl = (t) => { let h = esc(t); ns.forEach((n) => { h = h.split(esc(n)).join(`<mark>${esc(n)}</mark>`); }); return h; };
      return `<pre>${c.map(([n, t]) => `<span class="n">${n}</span>${hl(t)}`).join("\n")}</pre>`; };
    const refs = (xs) => (xs?.length ? `<div class="refs">${xs.map((x) => `<a href="${esc(x.url)}">${x.type === "video" ? "▶ " : ""}${esc(x.title)}</a> <small>${esc(x.source)}</small>`).join("<br>")}</div>` : "");
    const n = r ? r.requirements.length : 0, met = r ? r.requirements.filter((q) => q.status === "met").length : 0, risks = L?.risks || [], aiRisks = r?.risks || [], riskTotal = risks.length + aiRisks.length;
    const tone = (st) => (st === "met" ? "ok" : st === "partial" || st === "unclear" ? "warn" : "bad");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cirrologix report: ${esc(d.title)}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Arial,sans-serif;color:#0f172a;max-width:900px;margin:32px auto;padding:0 20px}
h1{font-size:26px;margin:0}h2{font-size:18px;margin:28px 0 10px;padding-bottom:6px;border-bottom:2px solid #e2e8f0}.meta{color:#64748b;margin:4px 0 18px}
.sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}.k{border:1px solid #e2e8f0;border-radius:12px;padding:12px}.k b{display:block;font-size:22px}.k small{color:#64748b}
.ok{color:#047857}.warn{color:#b45309}.bad{color:#b91c1c}.pt{border:1px solid #e2e8f0;border-left:5px solid #94a3b8;border-radius:10px;padding:10px 14px;margin:10px 0;break-inside:avoid}
.pt.ok,.pt.warn,.pt.bad{color:#0f172a}.pt.ok{border-left-color:#10b981}.pt.warn{border-left-color:#f59e0b}.pt.bad{border-left-color:#ef4444}.st{font-weight:800;margin-right:6px}
pre{background:#0f172a;color:#e2e8f0;border-radius:8px;padding:8px 10px;font:12px/1.5 ui-monospace,Menlo,monospace;overflow:auto;white-space:pre}pre .n{color:#64748b;display:inline-block;width:34px}mark{background:#065f46;color:#ecfdf5;border-radius:3px;padding:0 2px}
.refs{margin-top:6px;font-size:13px}.refs a{color:#1d4ed8}.refs small{color:#64748b}.risk{color:#b91c1c}table{border-collapse:collapse;width:100%}td,th{border:1px solid #e2e8f0;padding:6px 8px;text-align:left;font-size:14px}th{background:#f1f5f9}
.small{color:#64748b;font-size:13px}ul{padding-left:20px}@media print{body{margin:0}a{color:#1d4ed8}}</style></head><body>
<h1>Cirrologix report: ${esc(d.title)}</h1><div class="meta">${esc(d.at.toLocaleString())}${d.who ? ` · ${esc(d.who)}` : ""} · ${esc(d.lang)} · ${d.lines} lines${r ? ` · reasoning by ${esc(r.model)}` : ""}</div>
<div class="sum">${r && n ? `<div class="k"><small>Requirement match</small><b class="${met === n ? "ok" : met / n >= .5 ? "warn" : "bad"}">${met} of ${n} met</b><small>requirement ${esc(d.reqSource)}</small></div>` : ""}
${r ? `<div class="k"><small>Proof match</small><b class="${r.match.pct >= r.match.bar ? "ok" : "bad"}">${r.match.pct}%</b><small>${r.match.verified} of ${r.match.claims} claims found in the code · bar ${r.match.bar}%</small></div>` : ""}
${L ? `<div class="k"><small>Every line explained</small><b>${L.coverage.explained} of ${L.coverage.lines}</b><small>${L.coverage.by_ai} by the AI, the rest by rules</small></div>` : ""}
<div class="k"><small>Risks</small><b class="${riskTotal ? "bad" : "ok"}">${riskTotal}</b><small>${risks.length} found in the code + ${aiRisks.length} from the AI reasoning</small></div></div>
${r?.tldr?.length ? `<h2>In short</h2><ul>${r.tldr.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
${r && n ? `<h2>The requirement, point by point</h2>${r.requirements.map((q) => `<div class="pt ${tone(q.status)}"><span class="st ${tone(q.status)}">${esc(LBL[q.status] || q.status)}</span><b>${esc(q.point)}</b><div>${esc(q.text)}</div><div class="small">Proof: ${esc(proofWord(q.check))}, ${esc(lineTxt(q.lines))}${q.why && q.check !== "ok" ? ` (${esc(q.why)})` : ""}</div>${code(q.lines, q.names)}${refs(q.refs)}</div>`).join("")}` : ""}
${risks.length || r?.risks?.length ? `<h2 class="risk">Risks</h2>${risks.map((f) => `<div class="pt bad"><b class="risk">${esc(lineTxt(f.lines))}:</b> <span class="risk">${esc(f.text)}</span>${code(f.lines, f.names)}${refs(f.refs)}</div>`).join("")}${(r?.risks || []).map((x) => `<div class="pt ${x.group === "must" ? "bad" : x.group === "nice" ? "ok" : "warn"}"><b class="risk">${esc(x.title || x.text)}</b> <span class="small">(${esc(({ must: "must fix", should: "should fix", nice: "nice to have" })[x.group] || "risk")}, ${esc(lineTxt(x.lines))})</span>${[["text", "Problem"], ["trigger", "When it happens"], ["fix", "Smallest fix"], ["if_we_skip", "If we skip it"], ["how_to_confirm", "How to check"]].filter(([k]) => x[k] && !(k === "text" && x[k] === x.title)).map(([k, l]) => `<div><b>${l}:</b> ${esc(x[k])}</div>`).join("")}${code(x.lines, x.names)}${refs(x.refs)}</div>`).join("")}${(r?.lean || []).map((x) => `<div class="pt ok"><b>Could be trimmed:</b> ${esc(x.text)} <span class="small">(${esc(lineTxt(x.lines))})</span></div>`).join("")}` : ""}
${r?.extra?.length ? `<h2>Does things nobody asked for</h2><ul>${r.extra.map((x) => `<li>${esc(x.text)} <span class="small">(${esc(lineTxt(x.lines))})</span></li>`).join("")}</ul>` : ""}
${r?.questions?.length ? `<h2>Ask before going ahead</h2><ul>${r.questions.map((x) => `<li>${esc(qText(x))}</li>`).join("")}</ul>` : ""}
${d.hva ? `<h2>Human vs AI</h2><p>Agreed on ${d.hva.points.filter((p) => p.human === p.ai).length} of ${d.hva.points.length}.</p><table><tr><th>Point</th><th>Human</th><th>AI</th><th>Who was right</th></tr>${d.hva.points.map((p) => `<tr><td>${esc(p.point)}</td><td>${esc(LBL[p.human] || "-")}</td><td>${esc(LBL[p.ai] || "-")}</td><td>${p.human === p.ai ? "agree" : esc(p.right || "not settled")}</td></tr>`).join("")}</table>` : ""}
${r?.explanation ? `<h2>Full reasoning</h2>${r.explanation.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join("")}` : ""}
${L ? `<h2>Appendix: every line in plain English</h2><table><tr><th>Lines</th><th>What it does</th></tr>${L.groups.map((g) => `<tr><td class="small">${esc(lineTxt(g.lines))}</td><td>${esc(g.says)}${g.source === "ai" ? "" : ' <span class="small">(rules)</span>'}</td></tr>`).join("")}</table>` : ""}
<p class="small" style="margin-top:28px">Proof match counts the AI's claims whose names exist in the code and whose cited lines show them. Sources are real pages and videos, link-checked by the hub. Made with the Champions Group AI Model Hub.</p>
</body></html>`;
  }
  function drawReport() {
    if (!S.reason && !S.logic) { fill(reportPane, E("div", { class: "cz-empty" }, "Run the check first (steps 1 to 3).")); return; }
    const html = reportHtml(), md = reportMarkdown();
    const frame = E("iframe", { class: "cz-rframe", title: "Report preview", sandbox: "allow-modals allow-same-origin" }); frame.srcdoc = html;
    const fname = (ext) => `cirrologix-${(S.title || "report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "report"}-${new Date().toISOString().slice(0, 10)}.${ext}`;
    const dl = (text, type, ext) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = fname(ext); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); };
    const flash = (btn, t) => { const o = btn.textContent; btn.textContent = t; btn.classList.add("on"); setTimeout(() => { btn.textContent = o; btn.classList.remove("on"); }, 1600); };
    const copyBtn = E("button", { class: "cz-act", type: "button", onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(md); flash(b, "✓ Copied"); } catch { const t = E("textarea", {}); t.value = md; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); flash(b, "✓ Copied"); } } }, "📋 Copy full report");
    fill(reportPane,
      E("div", { class: "cz-rgrid" },
        E("div", { class: "cz-rprev" }, frame),
        E("div", { class: "cz-ractions" },
          E("b", {}, "📄 Your report"), E("p", { class: "cz-hint" }, "Check it first: copy it and read it through. When it's right, download it."),
          copyBtn,
          E("button", { class: "cz-act", type: "button", onclick: (e) => { dl(html, "text/html", "html"); flash(e.currentTarget, "✓ Downloaded"); } }, "⬇ Download (HTML)"),
          E("button", { class: "cz-act", type: "button", onclick: () => { try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch { const w = window.open("", "_blank"); w.document.write(html); w.document.close(); w.print(); } } }, "🖨 Save as PDF"),
          E("button", { class: "cz-act ghost", type: "button", onclick: (e) => { dl(md, "text/markdown", "md"); flash(e.currentTarget, "✓ Downloaded"); } }, "⬇ Download as text (.md)"),
          E("p", { class: "cz-hint sm" }, "PDF: in the print window, choose “Save as PDF”."),
          E("div", { class: "cz-rsum" }, ...[S.reason ? `${S.reason.requirements.filter((q) => q.status === "met").length} of ${S.reason.requirements.length} met` : null, S.reason ? `${S.reason.match.pct}% proof match` : null,
            S.logic || S.reason ? `${(S.logic?.risks || []).length + (S.reason?.risks || []).length} risks` : null, S.hva ? "includes Human vs AI" : null].filter(Boolean).map((t) => E("span", {}, t))))));
  }

  // ---------- spot check: one random claim and its proof, without the script; about 1 in 3 is a planted fake
  let spotPane, stepsWrap;
  function spotMode(on) { stepsWrap.hidden = on; spotPane.hidden = !on; root.querySelector(".cz-spotbtn")?.classList.toggle("on", on); if (on) drawSpot(); }
  // ---------- check a proof: a claim + its proof (code lines and/or links), the script optional
  async function drawSpot() {
    const claimBox = E("textarea", { class: "cz-ta sm", placeholder: "What is being claimed?\ne.g. The script deletes the original file after importing" });
    const proofBox = E("textarea", { class: "cz-ta sm code", spellcheck: "false", placeholder: "The proof: paste code lines and/or links\ne.g.\n45  remove(argv[1]);\nhttps://en.cppreference.com/w/c/io/remove\nhttps://www.youtube.com/watch?v=…" });
    const scriptBox = E("textarea", { class: "cz-ta sm code", spellcheck: "false", placeholder: "Optional: paste the script, to check the lines really are in it" });
    const out = E("div", { class: "cz-vout" });
    const run = async (btn) => {
      if (!claimBox.value.trim() || !proofBox.value.trim()) { (claimBox.value.trim() ? proofBox : claimBox).focus(); btn.classList.add("shake"); setTimeout(() => btn.classList.remove("shake"), 400); return; }
      btn.disabled = true; btn.textContent = "Checking…"; fill(out, waitBox("Checking every link and code line…"));
      try { const r = await J("/api/cirro/verify", { claim: claimBox.value, proof: proofBox.value, code: scriptBox.value }); drawVerdict(r); sound(); }
      catch (e) { fill(out, E("div", { class: "cz-err" }, e.message)); }
      btn.disabled = false; btn.textContent = "Check it →";
    };
    const drawVerdict = (r) => {
      const V = { real: ["ok", "✅", "Real, and it matches the claim"], unclear: ["warn", "⚠", "Real, but it doesn't clearly back the claim"], fake: ["bad", "❌", "Not real: something in the proof doesn't exist"], nothing: ["warn", "?", "Nothing to check: add code lines or links"] }[r.verdict];
      const rows = [];
      for (const l of r.links) {
        const ok = l.real === "yes", tone = l.real === "no" ? "bad" : ok && l.matches.length ? "ok" : "warn";
        rows.push(E("div", { class: "cz-vrow " + tone },
          E("i", {}, l.kind === "video" ? "▶" : "🌐"),
          E("div", {}, E("b", {}, ok ? (l.title || l.url) : l.url), E("small", {}, `${l.source ? l.source + " · " : ""}${l.note}`),
            ok ? E("small", { class: "cz-vmatch" }, l.matches.length ? `Talks about: ${l.matches.slice(0, 8).join(", ")}` : "Doesn't mention the words in the claim") : null),
          E("em", {}, l.real === "no" ? "✗ not real" : l.real === "blocked" ? "? can't check" : l.real === "error" ? "? error" : l.matches.length ? "✓ real + matches" : "✓ real, no match"),
          ok ? E("a", { class: "cz-mini cz-xs", href: l.url, target: "_blank", rel: "noopener noreferrer" }, "open ↗") : null));
      }
      if (r.code) {
        const c = r.code, bad = c.lines.filter((x) => x.found === "not_found").length, moved = c.lines.filter((x) => x.found === "other_line").length;
        const tone = bad ? "bad" : moved || (c.names.length && !c.named_in_proof.length) ? "warn" : "ok";
        rows.push(E("div", { class: "cz-vrow code " + tone },
          E("i", {}, "⌨"),
          E("div", {}, E("b", {}, `Code proof: ${c.lines.length} line${c.lines.length > 1 ? "s" : ""}`),
            E("div", { class: "cz-proof" }, ...c.lines.map((x) => E("div", { class: "cz-pl " + x.found }, E("i", {}, x.n ?? "·"), E("span", {}, x.text),
              E("b", { class: "cz-lf" }, x.found === "same_line" ? "✓ in the script, same line" : x.found === "other_line" ? `⚠ in the script, but at line ${x.at}` : x.found === "not_found" ? "✗ not in the script" : "")))),
            c.lines[0].found === "no_script" ? E("small", {}, "No script given, so these lines weren't looked up. Paste it to check they really exist.") : null,
            c.names.length ? E("small", { class: "cz-vmatch" }, c.named_in_proof.length ? `Names from the claim found in these lines: ${c.named_in_proof.join(", ")}` : `None of the names in the claim (${c.names.join(", ")}) appear in these lines`) : null),
          E("em", {}, bad ? "✗ lines not found" : tone === "ok" ? "✓ checks out" : "⚠ check")));
      }
      fill(out, E("div", { class: "cz-vbig " + V[0] }, E("i", {}, V[1]), E("b", {}, V[2])), ...rows);
    };
    const btn = E("button", { class: "cz-go", type: "button", onclick: (e) => run(e.currentTarget) }, "Check it →");
    const example = E("button", { class: "cz-mini", type: "button", onclick: () => {
      claimBox.value = "The script deletes the original CSV file after importing, and that's a real C function.";
      proofBox.value = "45      remove(argv[1]);\nhttps://en.cppreference.com/w/c/io/remove";
      J("/api/cirro/examples").then((ex) => { const c = ex.find((x) => x.id === "c-import"); if (c) scriptBox.value = c.code; }).catch(() => {}); } }, "✨ Try an example");
    fill(spotPane,
      E("div", { class: "cz-vhead" }, E("h3", {}, "🔍 Check a proof"), E("p", { class: "cz-hint" }, "Got a claim and its proof (code lines, a video, a page)? Paste them here and the hub checks the proof is real and really backs the claim.")),
      E("div", { class: "cz-vgrid" },
        E("div", { class: "cz-box" }, E("div", { class: "cz-bhead" }, E("b", {}, "💬 The claim")), claimBox),
        E("div", { class: "cz-box" }, E("div", { class: "cz-bhead" }, E("b", {}, "🧾 The proof")), proofBox),
        E("div", { class: "cz-box" }, E("div", { class: "cz-bhead" }, E("b", {}, "⌨ The script"), E("small", { class: "cz-hint" }, "optional")), scriptBox)),
      E("div", { class: "cz-bar" }, example, E("span", { class: "cz-grow" }), btn),
      out);
  }

  function typedLead() {
    const a = "Understand any code in minutes, ", b = "and prove it.", p = E("p", { class: "cz-lead", "aria-label": a + b }), s1 = E("span", { "aria-hidden": "true" }), s2 = E("em", { "aria-hidden": "true" }), caret = E("i", { class: "cz-caret", "aria-hidden": "true" });
    p.append(s1, s2, caret);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { s1.textContent = a; s2.textContent = b; caret.remove(); return p; }
    let k = 0; const all = a + b;
    const step = () => { k++; s1.textContent = all.slice(0, Math.min(k, a.length)); s2.textContent = k > a.length ? all.slice(a.length, k) : ""; if (k < all.length) setTimeout(step, 28); else setTimeout(() => caret.classList.add("done"), 1600); };
    setTimeout(step, 250); return p;
  }
  /** The three promises light up when a result proves them. */
  const lightPromise = (k) => root?.querySelectorAll(".cz-promises span")[k]?.classList.add("lit");

  // ---------- build
  async function build() {
    root = document.getElementById("cirro-body"); if (!root || root.dataset.built) return; root.dataset.built = "1";
    const [examples, rs] = await Promise.all([J("/api/cirro/examples").catch(() => []), J("/api/cirro/reasoners").catch(() => ({ models: [], default: "" }))]);
    logicPane = E("div", { class: "cz-pane", hidden: true }, E("div", { class: "cz-empty" }, "Give the code in step 1 first."));
    reasonPane = E("div", { class: "cz-pane", hidden: true }, E("div", { class: "cz-empty" }, "Build the logic in step 2 first."));
    hvaPane = E("div", { class: "cz-pane", hidden: true });
    reportPane = E("div", { class: "cz-pane", hidden: true });
    spotPane = E("div", { class: "cz-spotpane", hidden: true });
    panes = [stepGive(examples, rs), logicPane, reasonPane, hvaPane, reportPane];
    chips = STEPS.map(([ic, t, sub], i) => E("button", { class: "cz-chip", type: "button", onclick: () => { if (unlocked(i)) go(i); else { chips[i].classList.add("shake"); setTimeout(() => chips[i].classList.remove("shake"), 400); } } },
      E("i", {}, ic), E("span", {}, E("b", {}, t), E("small", {}, sub))));
    fill(root,
      E("div", { class: "cz-hero" },
        E("div", { class: "cz-htop" }, E("h2", {}, "Cirrologix"), E("span", { class: "cz-tag" }, "code reasoning"), E("span", { class: "cz-grow" }),
          E("button", { class: "cz-spotbtn", type: "button", onclick: (e) => spotMode(!e.currentTarget.classList.contains("on")) }, E("span", { class: "a" }, "🔍 Check a proof"), E("span", { class: "b" }, "← Back to checking code"))),
        typedLead(),
        E("div", { class: "cz-promises" }, ...[["🧩", "Every line explained"], ["🔍", "Every claim checked"], ["✅", "Every answer backed by the code"]].map(([i, t], k) => E("span", { style: `--d:${0.25 + k * 0.35}s` }, E("i", {}, i), t)))),
      (stepsWrap = E("div", {}, E("div", { class: "cz-steps", style: "--p:0%" }, E("div", { class: "cz-track" }, E("i")), ...chips), E("div", { class: "cz-stage" }, ...panes))),
      spotPane);
    go(0); measure();
  }
  window.drawCirro = build;
  document.addEventListener("DOMContentLoaded", () => { if (/^#cirro/.test(location.hash)) setTimeout(build, 300); });
})();
