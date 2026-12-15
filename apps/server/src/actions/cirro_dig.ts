/** Cirrologix dig mode: a code-backed, drill-down set of Archify diagrams for a pasted script.
 *    overview.html   the script on one map: entry, each function, the data it reads / saves / deletes / sends
 *    fn-<name>.html  click a function to dig into its logic (decisions with yes / no paths, actions), Back returns
 *  Every box cites file lines ("sources"). The script is committed to a throwaway git repo so Archify verifies each
 *  citation against the real bytes at a pinned revision; a citation it rejects is dropped, never shown. */
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logicEvents, toWorkflow } from "./cirro_flow";
import type { Fact } from "./cirro_lang";

const ARCHIFY = resolve(process.env.ARCHIFY_DIR ?? fileURLToPath(new URL("../../vendor/archify", import.meta.url)), "bin/archify.mjs");
const EXT: Record<string, string> = { apex: "cls", c: "c", cpp: "cpp", python: "py", js: "js", ts: "ts", java: "java", csharp: "cs", php: "php", sql: "sql", shell: "sh" };
const run = (cmd: string, args: string[], cwd: string) => new Promise<{ ok: boolean; out: string }>((res) =>
  execFile(cmd, args, { cwd, timeout: 40_000, maxBuffer: 8_000_000 }, (err, so, se) => res({ ok: !err, out: `${so}${se}` })));
const fieldWords = (f: string) => f.split(".").pop()!.replace(/__[cr]$/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "x";

type Fn = { name: string; start: number; end: number };
/** Each function's line range: braces for C-like code, indentation for Python. */
export function functionRanges(code: string, lang: string, starts: { name: string; line: number }[]): Fn[] {
  const lines = code.split("\n"), out: Fn[] = [];
  const sorted = [...starts].sort((a, b) => a.line - b.line).filter((f, i, a) => i === 0 || f.line !== a[i - 1]!.line);
  sorted.forEach((f, i) => {
    let end = (sorted[i + 1]?.line ?? lines.length + 1) - 1;
    if (lang !== "python") {
      let depth = 0, seen = false;
      for (let k = f.line; k <= lines.length; k++) {
        const t = (lines[k - 1] ?? "").replace(/\/\/.*$/, "").replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "");
        for (const ch of t) { if (ch === "{") { depth++; seen = true; } else if (ch === "}") depth--; }
        if (seen && depth <= 0) { end = k; break; }
      }
    } else {
      const ind = (lines[f.line - 1] ?? "").search(/\S/);
      for (let k = f.line + 1; k <= lines.length; k++) { const l = lines[k - 1] ?? ""; if (l.trim() && l.search(/\S/) <= ind) { end = k - 1; break; } end = k; }
    }
    while (end > f.line && !(lines[end - 1] ?? "").trim()) end--;
    out.push({ name: f.name, start: f.line, end });
  });
  return out;
}

/** Add verified-able sources to every node of a workflow built by toWorkflow. */
function withSources(wf: any, file: string, lineOf: Map<string, [number, number][]>) {
  for (const n of wf.nodes) { const r = lineOf.get(n.id); if (r?.length) n.sources = r.slice(0, 3).map(([a, b]) => ({ path: file, line: a, end_line: Math.max(a, b) })); }
  return wf;
}

export async function buildDig(code: string, R: { lang: string; lang_id: string; facts: Fact[]; methods: { name: string; line: number }[] }, outDir: string, title: string) {
  mkdirSync(outDir, { recursive: true });
  const repo = join(outDir, "src"), file = `script.${EXT[R.lang_id] ?? "txt"}`;
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, file), code.endsWith("\n") ? code : code + "\n");
  // a throwaway, never-pushed repo: Archify pins evidence to a commit and needs an origin to name it
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.email=cirrologix@example.invalid", "-c", "user.name=Cirrologix", "commit", "-qm", "script"], ["remote", "add", "origin", "https://example.invalid/cirrologix/script"]])
    if (!(await run("git", a, repo)).ok) throw new Error("couldn't prepare the code for Archify");
  const rev = (await run("git", ["rev-parse", "HEAD"], repo)).out.trim();
  const meta = (t: string, extra: object = {}) => ({ title: cut(t, 70), quality_profile: "standard", repository: { url: "https://example.invalid/cirrologix/script", revision: rev, link_mode: "local-only" }, ...extra });
  const total = code.split("\n").length;
  const fns = functionRanges(code, R.lang_id, R.methods.filter((m) => !/^(if|for|while|switch|catch)$/.test(m.name)));
  const pages: { name: string; type: "workflow" | "architecture"; doc: any }[] = [];

  // ---- dig pages: one per function (or the whole script when there are none)
  const units = fns.length ? fns : [{ name: "script", start: 1, end: total }];
  for (const f of units) {
    const all = logicEvents(code, R.lang_id, R.facts);
    const inside = all.filter((e) => e.kind !== "start" && e.kind !== "end" && e.line >= f.start && e.line <= f.end && !(e.kind === "loop" && e.line === f.start));
    const evs = [{ kind: "start" as const, text: fns.length ? `${fieldWords(f.name)} starts` : "Script starts", line: f.start, icon: "start", ntype: "external" }, ...inside, { kind: "end" as const, text: "Done", line: f.end, icon: "success", ntype: "external" }];
    const wf: any = toWorkflow(evs as any, `${fns.length ? fieldWords(f.name) : title}: the logic`);
    // which lines each node stands for (a decision covers its own line; merged action boxes cite every line)
    const lineOf = new Map<string, [number, number][]>();
    for (const n of wf.nodes) { const ls = String(n.explanation ?? "").match(/line (\d+)/g)?.map((m: string) => Number(m.slice(5))) ?? []; if (ls.length) lineOf.set(n.id, ls.map((l: number) => [l, l] as [number, number])); }
    withSources(wf, file, lineOf);
    const big = Math.max(...wf.nodes.map((n: any) => n.col)) > 5;
    const name = fns.length ? `fn-${slug(f.name)}` : "fn-script";
    if (!big) pages.push({ name, type: "workflow", doc: { ...wf, meta: meta(wf.meta.title, { output: `${name}.html`, parentHref: "overview.html" }) } });
    else pages.push({ name, type: "architecture", doc: { schema_version: 1, diagram_type: "architecture", meta: meta(wf.meta.title, { output: `${name}.html`, parentHref: "overview.html" }), layout: { mode: "auto" },
      components: wf.nodes.map((n: any) => ({ id: n.id, type: n.type, label: n.label, ...(n.sublabel ? { sublabel: n.sublabel } : {}), ...(n.icon ? { icon: n.icon } : {}), tag: n.tag, ...(n.explanation ? { explanation: n.explanation } : {}), ...(n.sources ? { sources: n.sources } : {}) })),
      connections: wf.edges.map((e: any) => ({ id: e.id, from: e.from, to: e.to, variant: e.variant, ...(e.label ? { label: e.label } : {}) })) } });
  }

  // ---- overview: entry, functions (each digs in), and the data they touch
  const comps: any[] = [], conns: any[] = [], ids = new Set<string>();
  const cid = (b: string) => { let id = slug(b).slice(0, 30), i = 2; const base = id; while (ids.has(id)) id = `${base}-${i++}`; ids.add(id); return id; };
  const entry = R.facts.find((f) => f.kind === "trigger") ?? R.facts.find((f) => f.kind === "class");
  const entryId = cid("entry");
  comps.push({ id: entryId, type: "external", icon: "start", label: cut(entry ? entry.text.replace(/\.$/, "").replace(/^Class /, "") : "Script starts", 34), sublabel: entry?.kind === "trigger" ? "runs automatically" : "starts here",
    sources: [{ path: file, line: entry?.lines[0] ?? 1, end_line: entry?.lines[1] ?? 1 }] });
  const fnId = new Map<string, string>();
  for (const f of units) {
    const id = cid(`fn-${f.name}`); fnId.set(f.name, id);
    const n = logicEvents(code, R.lang_id, R.facts).filter((e) => e.line >= f.start && e.line <= f.end);
    const checks = n.filter((e) => e.kind === "check").length, acts = n.filter((e) => e.kind === "act").length;
    comps.push({ id, type: "backend", icon: "flag", label: cut(fns.length ? fieldWords(f.name) : "The script", 34), sublabel: `${checks} check${checks === 1 ? "" : "s"} · ${acts} action${acts === 1 ? "" : "s"} · dig in`,
      tag: `lines ${f.start}-${f.end}`, sources: [{ path: file, line: f.start, end_line: f.end }],
      drilldowns: [{ href: `${fns.length ? `fn-${slug(f.name)}` : "fn-script"}.html`, label: `${fns.length ? fieldWords(f.name) : "Script"}: the logic`, diagram_type: pages.find((p) => p.name === (fns.length ? `fn-${slug(f.name)}` : "fn-script"))?.type ?? "workflow" }],
      explanation: `Lines ${f.start} to ${f.end}. Click to dig into its decisions and actions.` });
  }
  const owner = (line: number) => units.find((f) => line >= f.start && line <= f.end) ?? units[0]!;
  if (units[0]) conns.push({ id: cid("c-entry"), from: entryId, to: fnId.get((units.find((f) => f.name === "main") ?? units[0]).name)!, variant: "emphasis", label: "starts" });
  // function calls between functions
  const lines = code.split("\n");
  for (const f of units) for (const g of units) if (f !== g && fns.length) {
    const body = lines.slice(f.start, f.end).join("\n");
    if (new RegExp(`\\b${g.name}\\s*\\(`).test(body)) conns.push({ id: cid(`c-${f.name}-${g.name}`), from: fnId.get(f.name)!, to: fnId.get(g.name)!, variant: "default", label: "calls" });
  }
  // data the script touches, one box per object, with every line that touches it
  const dataBox = new Map<string, { id: string; lines: [number, number][]; verbs: Set<string> }>();
  for (const fct of R.facts) {
    if (!["read", "write", "delete", "callout", "email"].includes(fct.kind)) continue;
    const obj = fct.kind === "email" ? "Email" : fct.kind === "callout" ? (fct.text.match(/https?:\/\/[^\s/]+/)?.[0]?.replace(/^https?:\/\//, "") ?? "Outside service") : (fct.text.match(/^(?:Reads|Creates|Updates|Deletes|Creates or updates|Restores|Merges|Adds rows to the database table|Changes rows in the database table|Reads from the database table) (?:records of )?([\w ]+?)(?: records|\.|,| \(|$)/)?.[1] ?? fct.names[0] ?? "Data").trim();
    const verb = { read: "reads", write: "saves", delete: "deletes", callout: "sends", email: "emails" }[fct.kind]!;
    let d = dataBox.get(obj);
    if (!d) { d = { id: cid(`d-${obj}`), lines: [], verbs: new Set() }; dataBox.set(obj, d); }
    d.lines.push(fct.lines); d.verbs.add(verb);
    const from = fnId.get(owner(fct.lines[0]).name)!;
    if (!conns.some((c) => c.from === from && c.to === d!.id && c.label === verb)) conns.push({ id: cid(`c-${verb}-${obj}`), from, to: d.id, variant: fct.kind === "delete" ? "security" : fct.kind === "read" ? "default" : "emphasis", label: verb });
  }
  for (const [obj, d] of dataBox) comps.push({ id: d.id, type: /Email/.test(obj) || [...d.verbs].includes("sends") ? "cloud" : "database", icon: [...d.verbs].includes("deletes") ? "failure" : "database",
    label: cut(obj, 34), sublabel: [...d.verbs].join(" · "), sources: d.lines.slice(0, 3).map(([a, b]) => ({ path: file, line: a, end_line: Math.max(a, b) })) });
  pages.unshift({ name: "overview", type: "architecture", doc: { schema_version: 1, diagram_type: "architecture", meta: meta(`${title}: overview`, { output: "overview.html", subtitle: "Click a function to dig into its logic" }), layout: { mode: "auto" }, components: comps, connections: conns } });

  // ---- render, letting Archify verify every citation; drop any it rejects and retry once
  const rendered: string[] = [], dropped: string[] = [];
  for (const p of pages) {
    const inp = join(outDir, `${p.name}.json`), out = join(outDir, `${p.name}.html`);
    for (let attempt = 0; attempt < 2; attempt++) {
      writeFileSync(inp, JSON.stringify(p.doc));
      const r = await run(process.execPath, [ARCHIFY, "render", p.type, inp, out, "--quality", "standard", "--repo-root", repo], outDir);
      if (r.ok && existsSync(out)) { rendered.push(p.name); break; }
      const bad = [...r.out.matchAll(/\/(nodes|components)\/(\d+)\/sources/g)].map((m) => Number(m[2]));
      if (!bad.length || attempt) { dropped.push(`${p.name}: ${r.out.split("\n").filter(Boolean).slice(-1)[0]?.slice(0, 160)}`); break; }
      const arr = p.doc.nodes ?? p.doc.components; for (const i of bad) if (arr[i]) { dropped.push(`${p.name}: ${arr[i].label}`); delete arr[i].sources; }
    }
  }
  rmSync(repo, { recursive: true, force: true });
  for (const f of readdirSync(outDir)) if (f.endsWith(".json")) rmSync(join(outDir, f));
  return { pages: rendered, functions: units.length, data: dataBox.size, dropped, verified_at: rev.slice(0, 7) };
}

/** Old dig folders are removed after a day. */
export function sweepDigs(root: string) {
  try { for (const d of readdirSync(root)) { const p = join(root, d); if (Date.now() - statSync(p).mtimeMs > 24 * 3600_000) rmSync(p, { recursive: true, force: true }); } } catch { /* nothing yet */ }
}
