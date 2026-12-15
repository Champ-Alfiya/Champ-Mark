/** Cirrologix logic map: the code's logic as an Archify workflow diagram (https://github.com/tt-a1i/archify,
 *  Apache-2.0, vendored in apps/server/vendor/archify). Rules read the code; Archify draws and validates it.
 *  Start -> what it reads -> each "if" as a decision with yes / no paths -> what it sets, saves, deletes or sends. */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { explainLine, words as condWords } from "./cirro_explain";
import type { Fact } from "./cirro_lang";

const ARCHIFY = resolve(process.env.ARCHIFY_DIR ?? fileURLToPath(new URL("../../vendor/archify", import.meta.url)), "bin/archify.mjs");
export const archifyReady = () => existsSync(ARCHIFY);

type Ev = { kind: "start" | "read" | "check" | "loop" | "act" | "end"; text: string; sub?: string; line: number; icon?: string; ntype?: string; block?: number; branch?: "yes" | "no" };
const fieldWords = (f: string) => f.split(".").pop()!.replace(/__[cr]$/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
const plain = (t: string) => condWords(t.replace(/!\s*(?:[a-z]\w*\.)?(\w+)\.isEmpty\(\)/g, (_m, f) => `there are ${fieldWords(f).toLowerCase()}`).replace(/\b(?:[a-z]\w*\.)?(\w+)\.isEmpty\(\)/g, (_m, f) => `there are no ${fieldWords(f).toLowerCase()}`)).replace(/\b(?:[a-z]\w*\.)?(\w+)\.size\(\)/g, (_m, f) => `number of ${fieldWords(f)}`)
  .replace(/\b[a-z]\w*\.([A-Za-z_]\w*)/g, (_m, f) => fieldWords(f)).replace(/\b(\w+)__c\b/g, (_m, f) => fieldWords(f))
  .replace(/\b([a-z]+[A-Z]\w*)\b/g, (_m, v) => fieldWords(v).toLowerCase()).replace(/\*/g, "×").replace(/\s+/g, " ").trim();
/** Long labels break between words: a short first line, the rest underneath. */
const splitLabel = (t: string) => { if (t.length <= 34) return { label: t }; const at = t.lastIndexOf(" ", 34); const i = at > 12 ? at : 34; return { label: t.slice(0, i).trim(), sublabel: cut(t.slice(i).trim(), 46) }; };
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);

/** Read the code into a flat list of logic events with real { } block tracking. */
export function logicEvents(code: string, lang: string, facts: Fact[]): Ev[] {
  const lines = code.split("\n"), evs: Ev[] = [];
  const factAt = new Map<number, Fact>(); facts.forEach((f) => { if (!["methods", "class", "risk"].includes(f.kind)) factAt.set(f.lines[0], f); });
  const trig = facts.find((f) => f.kind === "trigger"), main = facts.find((f) => f.kind === "class");
  evs.push({ kind: "start", text: trig ? cut(trig.text.replace(/\.$/, ""), 60) : main ? cut(main.text.replace(/\.$/, ""), 60) : "Script starts", line: trig?.lines[0] ?? main?.lines[0] ?? 1, icon: "start", ntype: "external" });
  const stack: { kind: "if" | "loop" | "other"; depth: number; block: number; branch: "yes" | "no" }[] = [];
  let depth = 0, blocks = 0, lastIf: number | null = null;
  const cur = () => [...stack].reverse().find((s) => s.kind === "if");
  const seenFact = new Set<number>();
  for (let k = 1; k <= lines.length; k++) {
    const raw = (lines[k - 1] ?? "").replace(/\/\/.*$/, "").replace(/'(?:\\.|[^'\\])*'/g, (q) => q.replace(/[{}]/g, " ")).trim();
    if (!raw) continue;
    const opens = (raw.match(/{/g) ?? []).length, closes = (raw.match(/}/g) ?? []).length, lead = /^}/.test(raw) ? 1 : 0;
    if (lead) { depth -= 1; while (stack.length && stack[stack.length - 1]!.depth > depth) stack.pop(); }
    const body = raw.replace(/^}\s*/, "");
    let m: RegExpExecArray | null, push: { kind: "if" | "loop" | "other"; block: number; branch: "yes" | "no" } | null = null;
    const where = cur();
    if ((m = /^else\s+if\s*\((.*)\)\s*{?$/.exec(body))) { const b = ++blocks; evs.push({ kind: "check", text: cut(`${plain(m[1]!)}?`, 70), line: k, icon: "decision", ntype: "security", block: b, ...(lastIf ? { sub: `else of check ${lastIf}` } : {}) }); push = { kind: "if", block: b, branch: "yes" }; lastIf = b; }
    else if (/^else\s*{?$/.test(body)) { push = { kind: "if", block: lastIf ?? 0, branch: "no" }; }
    else if ((m = /^if\s*\((.*)\)\s*{\s*$/.exec(body)) || (m = /^if\s+(.*):\s*$/.exec(body))) { const b = ++blocks; evs.push({ kind: "check", text: cut(`${plain(m[1]!)}?`, 70), line: k, icon: "decision", ntype: "security", block: b, ...(where ? { block: b } : {}) }); push = { kind: "if", block: b, branch: "yes" }; lastIf = b; }
    else if (!where && ((m = /^(?:public|private|protected|global|static|\s)*(?:[\w<>\[\],.*&]+\s+)+\**(\w+)\s*\([^;]*\)\s*\{\s*$/.exec(body)) || (m = /^(?:async\s+)?def\s+(\w+)\s*\(.*\)\s*:\s*$/.exec(body))) && !/^(if|for|while|switch|catch)$/.test(m[1]!)) {
      // a function starts: label it, so helpers aren't mistaken for the main flow
      evs.push({ kind: "loop", text: m[1] === "main" ? "Main program starts" : `Step: ${fieldWords(m[1]!).toLowerCase()}`, line: k, icon: "flag", ntype: "frontend" }); push = { kind: "other", block: 0, branch: "yes" };
    }
    else if ((m = /^for\s*\(\s*(?:[\w<>.]+\s+)?(\w+)\s*:\s*([^)]+)\)/.exec(body)) || (m = /^for\s+(\w+)\s+in\s+(.*):$/.exec(body))) { evs.push({ kind: "loop", text: cut(`For each ${fieldWords(m[1]!).toLowerCase()} in ${plain(m[2]!)}`, 60), line: k, icon: "active", ntype: "messagebus" }); push = { kind: "loop", block: 0, branch: "yes" }; }
    else if (/^(for|while)\b/.test(body)) { evs.push({ kind: "loop", text: "Repeat", line: k, icon: "active", ntype: "messagebus" }); push = { kind: "loop", block: 0, branch: "yes" }; }
    else {
      const f = factAt.get(k);
      const inIf = where ? { block: where.block, branch: where.branch } : {};
      if (f && !seenFact.has(k)) {
        seenFact.add(k);
        const t = f.text.replace(/\.$/, "").replace(/ \((\w+)\)$/, "").replace(/ \(query written as text\)/, "");
        const read = f.kind === "read" || f.kind === "input";
        evs.push({ kind: read ? "read" : "act", text: cut(t, 70), line: k, icon: read ? "database" : f.kind === "delete" ? "failure" : f.kind === "email" || f.kind === "callout" ? "cloud" : "database", ntype: read ? "database" : f.kind === "email" || f.kind === "callout" ? "cloud" : "database", ...inIf });
      } else if ((m = /^return\s+(.+?);?\s*$/.exec(body))) {
        evs.push({ kind: "act", text: cut(`Give back ${plain(m[1]!)}`, 60), line: k, icon: "success", ntype: "backend", ...inIf });
      } else if ((m = /^(?:[\w<>,.\[\]]+\s+)?([\w]+(?:\.[\w]+)+|[\w]+__c)\s*([+\-*]?=)\s*([^=].*?);\s*$/.exec(body)) && !/^new\s/.test(m[3]!)) {
        evs.push({ kind: "act", text: cut(`${m[2] === "+=" ? `Add ${plain(m[3]!)} to` : "Set"} ${fieldWords(m[1]!)}${m[2] === "=" ? ` to ${/^[a-z]\w*$/.test(m[3]!.trim()) ? `the worked-out ${fieldWords(m[3]!).toLowerCase()}` : plain(m[3]!)}` : ""}`, 60), line: k, icon: "backend", ntype: "backend", ...inIf });
      } else if ((m = /^(?:[A-Z][\w<>,.\s]*?\s+)?([a-z]\w*)\s*([+\-]?=)\s*([^=].*?);\s*$/.exec(body)) && where && !/^new\s|\.(get|add|put)\(/.test(m[3]!)) {
        evs.push({ kind: "act", text: cut(`${m[2] === "+=" ? `Add ${plain(m[3]!)} to` : m[2] === "-=" ? `Take ${plain(m[3]!)} off` : `${fieldWords(m[1]!)} =`} ${m[2] === "=" ? plain(m[3]!) : fieldWords(m[1]!).toLowerCase()}`, 60), line: k, icon: "backend", ntype: "backend", ...inIf });
      } else if ((m = /\bnew\s+(\w+)\s*\(\s*$/.exec(body))) {
        let label: string | null = null; for (let j = k; j <= Math.min(lines.length, k + 15); j++) { const lm = /\b(Subject|Name|Title)\s*=\s*'([^']+)'/.exec(lines[j - 1] ?? ""); if (lm) { label = lm[2]!; break; } if (/\)\s*;/.test(lines[j - 1] ?? "")) break; }
        if (label) evs.push({ kind: "act", text: cut(`Make a ${fieldWords(m[1]!)}: "${label}"`, 60), line: k, icon: "backend", ntype: "backend", ...inIf });
      } else { const e = explainLine(lines[k - 1] ?? "", lang, [], k); if (e && e.kind === "output" && /: ".+"/.test(e.says)) evs.push({ kind: "act", text: cut(e.says.replace(/^Shows/, "Show"), 60), line: k, icon: "neutral", ntype: "frontend", ...inIf }); }
    }
    const net = opens - (closes - lead);
    if (push && opens) { depth += 1; stack.push({ ...push, depth }); depth += net - 1; } else depth += net;
    while (stack.length && stack[stack.length - 1]!.depth > depth) stack.pop();
  }
  evs.push({ kind: "end", text: "Done", line: lines.length, icon: "success", ntype: "external" });
  return evs;
}

/** Lay the events out as an Archify workflow: decisions on the "Checks" lane, their yes-actions on "Actions",
 *  data reads and saves on "Data"; the main path runs left to right. */
export function toWorkflow(evs: Ev[], title: string) {
  const nodes: any[] = [], edges: any[] = [], main: string[] = [];
  let col = 0, prev: string | null = null, pendingNo: { from: string; label: string }[] = [];
  const ids = new Set<string>();
  const nid = (base: string) => { let id = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "n"; let i = 2; const b = id; while (ids.has(id)) id = `${b}-${i++}`; ids.add(id); return id; };
  const lane = (e: Ev) => (e.kind === "check" ? "checks" : e.kind === "read" || /database|failure|cloud/.test(e.icon ?? "") ? "data" : e.kind === "start" || e.kind === "end" || e.kind === "loop" ? "flow" : "actions");
  const node = (e: Ev, c: number, ln = lane(e)) => { const id = nid(`${e.kind}-${e.text}`); nodes.push({ id, lane: ln, col: c, type: e.ntype ?? "backend", icon: e.icon ?? "neutral", ...splitLabel(e.text), tag: `line ${e.line}`, width: 176, explanation: `${e.text} (line ${e.line})` }); return id; };
  const link = (from: string, to: string, label?: string, variant = "default", role?: string) => { const id = nid(`e-${from}-${to}`); edges.push({ id, from, to, variant, ...(label ? { label } : {}), ...(role ? { role } : {}) }); };
  // collapse: actions that belong to a decision hang under it; everything else is the main path
  const byBlock = new Map<number, { yes: Ev[]; no: Ev[] }>();
  for (const e of evs) if (e.kind === "act" && e.block) { const b = byBlock.get(e.block) ?? { yes: [], no: [] }; b[e.branch ?? "yes"].push(e); byBlock.set(e.block, b); }
  const flowEvs = evs.filter((e) => !(e.kind === "act" && e.block) && !(e.kind === "loop" && evs.indexOf(e) > 0 && evs[evs.indexOf(e) - 1]?.kind === "loop" && evs[evs.indexOf(e) - 1]?.text === e.text)).slice(0, 26);
  for (const e of flowEvs) {
    const id = node(e, col);
    main.push(id);
    if (prev) link(prev, id, undefined, e.kind === "end" ? "dashed" : "emphasis");
    for (const p of pendingNo) link(p.from, id, p.label, "dashed");
    pendingNo = [];
    if (e.kind === "check" && e.block) {
      const b = byBlock.get(e.block);
      const yes = b?.yes ?? [], no = b?.no ?? [];
      if (yes.length) {
        const y = { ...yes[0]!, text: yes.length > 1 ? `${yes[0]!.text} (+${yes.length - 1} more)` : yes[0]!.text, kind: "act" as const };
        const yid = node(y, col, "actions"); link(id, yid, "yes", "emphasis");
        if (yes.length > 1) nodes[nodes.length - 1].explanation = yes.map((x) => `${x.text} (line ${x.line})`).join("; ");
        pendingNo.push({ from: yid, label: "then" });
      }
      if (no.length) {
        const n0 = { ...no[0]!, text: no.length > 1 ? `${no[0]!.text} (+${no.length - 1} more)` : no[0]!.text, kind: "act" as const };
        const nid2 = node(n0, col + 1, "actions"); link(id, nid2, "no", "dashed", "error");
        if (no.length > 1) nodes[nodes.length - 1].explanation = no.map((x) => `${x.text} (line ${x.line})`).join("; ");
        pendingNo.push({ from: nid2, label: "then" });
        col += 1;
      }
      if (!yes.length && !no.length) prev = id;   // nothing inside this check: the flow simply carries on
      else { if (!no.length) pendingNo.push({ from: id, label: "no" }); prev = null; }   // the next main step is reached from the yes / no sides
    } else prev = id;
    col += 1;
  }
  return { schema_version: 2, diagram_type: "workflow",
    meta: { title: cut(title, 70), visual_preset: "signal-flow", quality_profile: "standard", output: "flow.html" },
    lanes: [{ id: "flow", label: "Steps" }, { id: "checks", label: "Checks" }, { id: "actions", label: "Actions" }, { id: "data", label: "Data" }].filter((l) => nodes.some((n) => n.lane === l.id)),
    mainPath: main, nodes, edges };
}

/** Longer logic doesn't fit Archify's six workflow columns: the same graph as an auto-laid-out architecture map. */
export function toDiagram(evs: Ev[], title: string): { type: "workflow" | "architecture"; doc: any } {
  const wf = toWorkflow(evs, title);
  if (Math.max(...wf.nodes.map((n: any) => n.col)) <= 5) return { type: "workflow", doc: wf };
  const comps = wf.nodes.map((n: any) => ({ id: n.id, type: n.type, label: n.label, ...(n.sublabel ? { sublabel: n.sublabel } : {}), ...(n.icon ? { icon: n.icon } : {}), ...(n.tag ? { tag: n.tag } : {}), ...(n.explanation ? { explanation: n.explanation } : {}) }));
  const conns = wf.edges.map((e: any) => ({ id: e.id, from: e.from, to: e.to, variant: e.variant, ...(e.label ? { label: e.label } : {}) }));
  return { type: "architecture", doc: { schema_version: 1, diagram_type: "architecture", meta: { title: wf.meta.title, output: "flow.html", quality_profile: "standard" }, layout: { mode: "auto" }, components: comps, connections: conns } };
}

/** Render with Archify; returns the self-contained HTML page (or why it couldn't). */
export function renderLogicMap(wf: unknown, type: "workflow" | "architecture" = "workflow"): Promise<{ html: string | null; error: string | null }> {
  return new Promise((res) => {
    if (!archifyReady()) return res({ html: null, error: "Archify isn't installed on this server." });
    const dir = mkdtempSync(join(tmpdir(), "cirro-flow-")), inp = join(dir, "flow.json"), out = join(dir, "flow.html");
    writeFileSync(inp, JSON.stringify(wf));
    execFile(process.execPath, [ARCHIFY, "render", type, inp, out, "--quality", "standard"], { timeout: 30_000, cwd: dir, maxBuffer: 4_000_000 }, (err, _so, se) => {
      let html: string | null = null; try { html = readFileSync(out, "utf8"); } catch { /* not written */ }
      rmSync(dir, { recursive: true, force: true });
      res(html ? { html, error: null } : { html: null, error: String(se || err?.message || "render failed").split("\n").filter(Boolean).slice(0, 4).join(" ").slice(0, 300) });
    });
  });
}
