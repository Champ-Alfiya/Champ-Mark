/* Jev playground (Decision models tab): paste text, ask typed questions, see answers with probabilities.
   Same idea as Typesafe's playground, wired to the hub's testing key and budget. Uses helpers from app.js. */
(() => {
  const TYPES = { noul: "Yes / no", choice: "Pick one", score: "Score" };
  const PRESETS = [
    { label: "Sort a prospect reply", state: "Hi Priya, thanks for the healthcare data sample. The physician list looks solid but we're in the middle of our budget cycle. Could you reach out again in early March? Also loop in my colleague Dan, he owns vendor evaluations.",
      questions: [
        { name: "intent", type: "choice", instructions: "What does the prospect want?", options: "interested: Wants to move forward now\nnot_now: Interested but asks to follow up later\nreferral: Points us to someone else\nnot_interested: Declines\nunsubscribe: Asks to stop emails" },
        { name: "mentions_colleague", type: "noul", instructions: "Does the reply name another person we should contact?" },
        { name: "warmth", type: "score", instructions: "How warm is the reply towards us?", options: "Hostile\nCold\nNeutral\nWarm\nVery warm" }] },
    { label: "Qualify a lead", state: JSON.stringify({ name: "Sample Contact", title: "VP, Revenue Operations", company: "Example Health Analytics", employees: 850, industry: "Healthcare IT", country: "US", source: "Downloaded the NPI data guide" }, null, 2),
      questions: [
        { name: "fit", type: "choice", instructions: "How well does this lead fit a B2B healthcare data provider's ideal customer?", options: "strong: Right industry, size and buying role\npossible: Partly fits; needs a check\npoor: Wrong industry, size or role" },
        { name: "decision_maker", type: "noul", instructions: "Is this person likely to influence a data purchase?" }] },
    { label: "Check a data record", state: JSON.stringify({ provider: "Dr. Sample Example", credential: "MD", specialty: "Cardiology", npi: "1234567890", phone: "555-0100", practice: "Example Heart Clinic", address: "100 Sample St, Springfield" }, null, 2),
      questions: [
        { name: "looks_valid", type: "noul", instructions: "Does this provider record look complete and internally consistent?" },
        { name: "main_issue", type: "choice", instructions: "What is the main problem with this record, if any?", options: "none: No obvious problem\nbad_phone: Phone number looks fake or invalid\nspecialty_mismatch: Specialty doesn't fit the credential or practice\nmissing_fields: Important fields are missing\nduplicate_suspect: Looks like a duplicate or test record" }] },
    { label: "Route a task to a job", state: "We need to pull the leadership team and their titles from 300 company About pages every week.",
      questions: [{ name: "job", type: "choice", instructions: "Which job is this task?", options: "sdr: Sales emails and reply handling\nscraper: Pulling structured facts from web pages\nresearch: Answering from sources\nparser: Cleaning and normalising records\nother: None of these" }] },
  ];
  let host, state, qbox, out, hist, keyLine;

  const qRow = (q = { name: "", type: "noul", instructions: "", options: "" }) => {
    const name = el("input", { class: "jp-in jp-name", value: q.name, placeholder: "name (e.g. is_urgent)", "aria-label": "Question name" });
    const type = el("select", { class: "jp-in jp-type", "aria-label": "Answer type" }, Object.entries(TYPES).map(([v, l]) => el("option", { value: v, selected: q.type === v }, l)));
    const ins = el("input", { class: "jp-in jp-ins", value: q.instructions, placeholder: "What do you want to know?", "aria-label": "Question" });
    const opts = el("textarea", { class: "jp-in jp-opts", rows: 3, "aria-label": "Options" }, q.options);
    const help = el("small", { class: "cx-muted" });
    const sync = () => { opts.hidden = type.value === "noul"; help.textContent = type.value === "choice" ? "One option per line: name: what it means" : type.value === "score" ? "One level per line, lowest first (2 to 10 levels)" : "Jev answers how likely “yes” is, 0 to 100%.";
      opts.placeholder = type.value === "choice" ? "urgent: Needs a reply today\nnormal: Can wait" : "Low\nMedium\nHigh"; };
    type.addEventListener("change", sync); sync();
    const row = el("div", { class: "jp-q" }, el("div", { class: "cx-row" }, name, type, el("button", { class: "jp-x", type: "button", "aria-label": "Remove question", onclick: () => row.remove() }, "✕")), ins, opts, help);
    row._get = () => ({ name: name.value.trim(), type: type.value, instructions: ins.value.trim(), options: opts.value });
    return row;
  };
  const toApi = (qs) => Object.fromEntries(qs.map((q) => {
    const lines = q.options.split("\n").map((x) => x.trim()).filter(Boolean);
    if (q.type === "choice") return [q.name, { type: "choice", instructions: q.instructions, criteria: Object.fromEntries(lines.map((l) => { const i = l.indexOf(":"); return i > 0 ? [l.slice(0, i).trim().replace(/\s+/g, "_").toLowerCase(), l.slice(i + 1).trim()] : [l.replace(/\s+/g, "_").toLowerCase(), l]; })) }];
    if (q.type === "score") return [q.name, { type: "score", instructions: q.instructions, criteria: lines }];
    return [q.name, { type: "noul", instructions: q.instructions }];
  }));
  const bars = (probs, win) => el("div", { class: "jp-bars" }, Object.entries(probs || {}).sort((a, b) => b[1] - a[1]).map(([k, v], i) =>
    el("div", { class: "jp-bar" + (k === win ? " win" : ""), style: `--w:${Math.max(1, 100 * v)}%;--i:${i}` }, el("span", {}, k.replace(/_/g, " ")), el("i"), el("b", {}, `${Math.round(100 * v)}%`))));
  const conf = (c) => c == null ? null : el("span", { class: "cx-chip " + (c >= .9 ? "ok" : c >= .6 ? "" : "warn") }, c >= .9 ? `Sure (${Math.round(100 * c)}%)` : c >= .6 ? `Fairly sure (${Math.round(100 * c)}%)` : `Unsure (${Math.round(100 * c)}%): have a person check`);
  const answerCard = (name, q, a) => {
    const head = el("div", { class: "jp-ah" }, el("code", {}, name), el("b", {}, q.instructions));
    if (!a) return el("div", { class: "jp-a" }, head, el("p", { class: "cx-muted" }, "No answer."));
    if (a.type === "noul") { const p = a.noul ?? 0;
      return el("div", { class: "jp-a" }, head, el("div", { class: "jp-noul" }, el("b", {}, p >= .5 ? "Yes" : "No"), el("div", { class: "jp-meter", style: `--p:${100 * p}%` }, el("i")), el("span", {}, `${Math.round(100 * p)}% likely yes`))); }
    if (a.type === "choice") return el("div", { class: "jp-a" }, head, el("div", { class: "cx-row" }, el("span", { class: "jp-pick cap" }, a.choice?.replace(/_/g, " ")), conf(a.confidence)), bars(a.probabilities, a.choice));
    if (a.type === "score") { const n = (q.criteria || []).length - 1, lv = q.criteria?.[Math.round(a.score)] ?? "";
      return el("div", { class: "jp-a" }, head, el("div", { class: "cx-row" }, el("span", { class: "jp-pick" }, `${(+a.score).toFixed(2)} of ${n}`), el("span", { class: "cx-muted" }, `≈ ${lv}`), conf(a.confidence)),
        el("div", { class: "jp-scale" }, (q.criteria || []).map((c, i) => el("span", { class: Math.round(a.score) === i ? "on" : "" }, c))),
        bars(Object.fromEntries(Object.entries(a.probabilities || {}).map(([k, v]) => [`${k}. ${(a.legend || {})[k] ?? q.criteria?.[+k] ?? ""}`, v])), `${Math.round(a.score)}. ${q.criteria?.[Math.round(a.score)] ?? ""}`)); }
    return el("div", { class: "jp-a" }, head, el("pre", {}, JSON.stringify(a, null, 2)));
  };
  const codeFor = (body) => {
    const j = JSON.stringify({ model: "jev-latest", ...body }, null, 2);
    return { "Typesafe API": `curl https://api.typesafe.ai/v1/systemone \\\n  -H "Authorization: Bearer $TYPESAFE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${j.replace(/'/g, "'\\''")}'`,
      "TypeScript": `import { TypeSafeClient } from "@typesafe-ai/sdk";\n\nconst client = new TypeSafeClient({ defaultModel: "jev-latest" });\nconst r = await client.systemOne(${JSON.stringify(body, null, 2)});\nconsole.log(r.answers);`,
      "Through OpenRouter": `curl https://openrouter.ai/api/alpha/decisions \\\n  -H "Authorization: Bearer $OPENROUTER_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ model: "typesafe/jev-1.14", ...body }, null, 2).replace(/'/g, "'\\''")}'` };
  };
  async function run(btn) {
    const qs = [...qbox.children].map((r) => r._get()).filter((q) => q.name || q.instructions);
    if (!state.value.trim()) return cxToast?.("Paste some text first.", false);
    if (!qs.length) return cxToast?.("Add a question.", false);
    const body = { state: state.value.trim(), questions: toApi(qs) };
    btn.disabled = true; btn.textContent = "Asking Jev…"; fill(out, el("div", { class: "jp-wait" }, el("i"), el("i"), el("i"), el("span", {}, "Jev is reading…")));
    try {
      const r = await post("/api/jev/play", body);
      const code = codeFor(body); let cur = Object.keys(code)[0]; const pre = el("pre", { class: "cx-code" }, code[cur]);
      const tabs = el("div", { class: "cx-tabs" }, Object.keys(code).map((k) => el("button", { type: "button", class: k === cur ? "on" : "", onclick: (e) => { cur = k; pre.textContent = code[k]; [...tabs.children].forEach((b) => b.classList.toggle("on", b === e.target)); } }, k)));
      fill(out, el("div", { class: "jp-meta" }, el("span", { class: "cx-chip ok" }, "Answered"), el("span", {}, `${r.model} via ${r.via}`), el("span", {}, `${r.seconds} s`), r.usage?.input_tokens != null ? el("span", {}, `${r.usage.input_tokens} tokens read`) : null,
          r.usage?.cost != null ? el("span", {}, `cost $${(+r.usage.cost).toFixed(6)}`) : null),
        Object.entries(r.questions).map(([k, q]) => answerCard(k, q, r.answers?.[k])),
        el("details", { class: "cx-adv jp-code" }, el("summary", {}, "Use this in code (same questions, ready to copy)"), tabs, el("div", { class: "cx-codewrap" }, pre)),
        el("details", { class: "cx-adv" }, el("summary", {}, "Raw answer"), el("pre", { class: "cx-code" }, JSON.stringify({ model: r.model, answers: r.answers, usage: r.usage }, null, 2))));
      loadHist(); window.loadBudget?.();
    } catch (e) { fill(out, el("div", { class: "jp-err" }, el("b", {}, "Jev couldn't answer"), el("span", {}, e.message),
        /budget|refused|testing key/i.test(e.message) ? el("small", {}, (typeof AUTH !== "undefined" ? AUTH : null)?.state?.user?.role === "admin" ? "Fix: press “Connect a Jev key” in the Status box above, or raise the test key's limit on OpenRouter." : "Ask a hub admin to raise the test budget or add a Typesafe key.") : null)); drawStatus(); }
    btn.disabled = false; btn.textContent = "Ask Jev →";
  }
  const load = (p) => { state.value = p.state; fill(qbox, p.questions.map(qRow)); fill(out, el("p", { class: "jp-empty" }, "> waiting for a question")); };
  async function loadHist() {
    const h = await api("/api/jev/play/history").catch(() => []);
    fill(hist, h.length ? h.slice(0, 6).map((x) => el("button", { class: "jp-h", type: "button", onclick: () => {
      state.value = typeof x.state === "string" ? x.state : JSON.stringify(x.state, null, 2);
      fill(qbox, Object.entries(x.questions).map(([k, q]) => qRow({ name: k, type: q.type, instructions: q.instructions, options: q.type === "choice" ? Object.entries(q.criteria).map(([a, b]) => `${a}: ${b}`).join("\n") : q.type === "score" ? q.criteria.join("\n") : "" }))); } },
      el("small", {}, new Date(x.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })), el("span", {}, Object.keys(x.questions).join(", ")))) : el("small", { class: "cx-muted" }, "Your last runs appear here."));
  }
  // ---- which key Jev runs on, and the inline "add your own key" box (admins)
  let statusBox;
  async function drawStatus() {
    const st = await api("/api/jev/play/status").catch(() => ({ via: "none" })), admin = (typeof AUTH !== "undefined" ? AUTH : null)?.state?.user?.role === "admin";
    const b = st.budget || {}, blocked = st.via === "openrouter" && b.blocked;
    const line = st.via === "typesafe" ? el("span", { class: "jp-ok" }, "● Running on your Typesafe key")
      : st.via === "none" ? el("span", { class: "jp-bad" }, "● No key set up")
      : blocked ? el("span", { class: "jp-bad" }, `● OpenRouter test budget used up until ${String(b.resets_at || "").slice(0, 10) || "the reset"}`)
      : el("span", { class: "jp-ok" }, `● OpenRouter test budget${b.left != null && isFinite(+b.left) ? `: $${(+b.left).toFixed(2)} left this week` : ""}`);
    const add = admin && st.via !== "typesafe" ? el("div", { class: "jp-addkey" },
        el("button", { class: "jp-btn ghost", type: "button", onclick: () => window.connectProvider?.("typesafe", () => drawStatus()) }, "Connect a Jev key"),
        el("small", {}, "Have a Typesafe key? Jev then runs on its own billing, not the OpenRouter test budget."))
      : !admin && (blocked || st.via === "none") ? el("small", { class: "jp-note" }, "Ask a hub admin to raise the test budget or connect a Typesafe key.") : null;
    fill(statusBox, line, add);
  }
  const win = (title, ...body) => el("div", { class: "jp-win" }, el("div", { class: "jp-tb" }, el("span", {}, title), el("i", { "aria-hidden": "true" }, "▢ ✕")), el("div", { class: "jp-wb" }, ...body));
  function draw() {
    host = document.getElementById("jev-play"); if (!host || host.dataset.drawn) return; host.dataset.drawn = "1";
    state = el("textarea", { class: "jp-in jp-state", rows: 9, placeholder: "Paste an email, a record (JSON), a page's text…", "aria-label": "Text for Jev" });
    qbox = el("div", { class: "jp-qs" }); out = el("div", { class: "jp-out", "aria-live": "polite" }); hist = el("div", { class: "jp-hist" }); statusBox = el("div", { class: "jp-status" });
    const go = el("button", { class: "jp-btn jp-go", type: "button", onclick: (e) => run(e.target) }, "Ask Jev →");
    fill(host, el("section", { class: "jp" },
      el("div", { class: "jp-frame" },
        el("header", { class: "jp-head" },
          el("div", { class: "jp-tag" }, "JEV.PLAYGROUND"),
          el("h3", {}, "Ask Jev", el("br"), el("span", { class: "jp-hl" }, "about any text")),
          el("div", { class: "jp-cols" },
            el("div", {}, el("small", {}, "Not chat"), el("p", {}, "Jev doesn't write text. It answers typed questions with probabilities and says how sure it is.")),
            el("div", {}, el("small", {}, "Three answer types"), el("p", {}, "Yes / no · Pick one · Score. Low confidence means a person should look.")),
            el("div", {}, el("small", {}, "Status"), statusBox))),
        el("div", { class: "jp-presets" }, el("span", { class: "jp-tag sm" }, "EXAMPLES · MADE-UP DATA"), PRESETS.map((p) => el("button", { class: "jp-chip", type: "button", onclick: () => load(p) }, "+ " + p.label))),
        el("div", { class: "jp-grid" },
          el("div", { class: "jp-colL" },
            win("STATE.TXT", state),
            win("QUESTIONS.JSON", qbox, el("div", { class: "jp-actions" }, el("button", { class: "jp-btn ghost", type: "button", onclick: () => qbox.append(qRow()) }, "+ Add question"), go),
              el("small", { class: "jp-note" }, "Use made-up examples. Real emails, keys and passwords are refused.")),
            win("RECENT.LOG", hist)),
          el("div", { class: "jp-colR" }, win("ANSWERS.OUT", out))))));
    load(PRESETS[0]); loadHist(); drawStatus();
  }
  const maybe = () => { if ((location.hash || "").startsWith("#jev")) setTimeout(draw, 50); };
  addEventListener("hashchange", maybe); maybe();
})();
