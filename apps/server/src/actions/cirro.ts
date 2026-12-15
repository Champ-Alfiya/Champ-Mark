/** Cirrologix: summarise Salesforce Apex so people can trust the summary.
 *  1. Rules read the whole file (never cut off, can't make things up) → a fact sheet.
 *  2. An AI summarises the code in parts small enough to be read in full; every sentence cites its lines.
 *  3. Checks: every name the summary uses must exist in the code, cited lines must contain it,
 *     and facts the rules found but the summary skipped are listed as "left out".
 *  4. Benchmark: made-up Apex with planted facts, scored for found / made up / cut off (free models only). */
import { join } from "node:path";
import type { Context } from "hono";
import { CACHE, DATA } from "../config";
import { chatBody, chatTarget } from "../auth/userkeys";
import { ADVISOR_MODEL } from "../config";
import { BLOCKS } from "./guard";
import { pyFloatOf, readJsonSemi, writeJsonPy } from "./pyhelp";
import { SAMPLES } from "./cirro_samples";
import { detectLang, readGeneric, requirementPoints } from "./cirro_lang";
import { extractText } from "./cirro_files";
import { EXPLAIN_PROMPT, explainByRules, explainLine, meaningfulLines, words as condWords, type Group } from "./cirro_explain";
import { randomBytes } from "node:crypto";
import { refsFor, refStatus, startRefChecks } from "./cirro_refs";
import { verifyProof } from "./cirro_verify";
import { logicEvents, renderLogicMap, toDiagram } from "./cirro_flow";
import { buildDig, sweepDigs } from "./cirro_dig";
import { getPrefix } from "../routes";
import { readFileSync as readF, existsSync as fileExists } from "node:fs";
import { who } from "../auth/routes";

export type Fact = { kind: string; text: string; lines: [number, number]; names: string[]; level?: "high" | "medium" | "low" };
type Stmt = { text: string; lines: [number, number] | null; names: string[]; check?: string; why?: string; second?: string; second_why?: string; severity?: string };

// ------------------------------------------------------------------ reading Apex with rules
/** Blank out comments and string contents (same length, same line breaks) so structure rules don't trip on them. */
function strip(code: string): string {
  let out = "", i = 0;
  while (i < code.length) {
    const c = code[i]!, n = code[i + 1];
    if (c === "/" && n === "/") { while (i < code.length && code[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && n === "*") { out += "  "; i += 2; while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; } out += "  "; i += 2; continue; }
    if (c === "'") { out += "'"; i++; while (i < code.length && code[i] !== "'" && code[i] !== "\n") { if (code[i] === "\\") { out += " "; i++; } out += " "; i++; } out += "'"; i++; continue; }
    out += c; i++;
  }
  return out;
}

const lineAt = (starts: number[], idx: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m]! <= idx) lo = m; else hi = m - 1; } return lo + 1; };
const KEYWORDS = new Set("public private protected global static final override virtual abstract with without inherited sharing class interface trigger on before after insert update delete undelete upsert merge for while do if else return new void null true false this super try catch finally throw select from where and or not in limit order by asc desc group having like list set map string integer decimal double long boolean id date datetime object sobject system database test istest testsetup future transient webservice enum extends implements break continue instanceof get set".split(" "));

/** API names in words: Discount_Percent__c → Discount Percent, StageName → Stage Name. */
export const fieldWords = (f: string) => f.split(".").pop()!.replace(/__[cr]$/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
/** A SOQL WHERE clause in plain English: literals kept, bind variables (:accountIds) described, no syntax. */
export function soqlPlain(where: string): string {
  const parts = where.split(/\s+(AND|OR)\s+/i);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const c = parts[i]!.trim().replace(/^\(|\)$/g, ""), join = i ? (parts[i - 1]!.toUpperCase() === "OR" ? "or" : "and") : "";
    let m: RegExpExecArray | null, t: string;
    if ((m = /^(\w+(?:\.\w+)?)\s+(NOT\s+)?IN\s*:\s*(\w+)/i.exec(c))) t = `${fieldWords(m[1]!) === "Id" ? "only the ones" : `${fieldWords(m[1]!)}`} ${m[2] ? "not " : ""}in the ${fieldWords(m[3]!).toLowerCase()} list gathered earlier`;
    else if ((m = /^(\w+(?:\.\w+)?)\s*(=|!=)\s*:\s*(\w[\w.]*)/i.exec(c))) t = `${fieldWords(m[1]!) === "Id" ? "the one" : fieldWords(m[1]!)} ${m[2] === "!=" ? "not " : ""}matching ${fieldWords(m[3]!).toLowerCase()}`;
    else if ((m = /^(\w+(?:\.\w+)?)\s*([<>])\s*LAST_N_(DAYS|YEARS|MONTHS):(\d+)/i.exec(c))) t = `${fieldWords(m[1]!)} ${m[2] === "<" ? "older than" : "within the last"} ${m[4]} ${m[3]!.toLowerCase()}`;
    else if ((m = /^(\w+(?:\.\w+)?)\s*(=|!=|>=|<=|>|<)\s*(.+)$/i.exec(c))) { const op = { "=": "is", "!=": "is not", ">=": "is at least", "<=": "is at most", ">": "is more than", "<": "is less than" }[m[2]!]!; t = `${fieldWords(m[1]!)} ${op} ${m[3]!.replace(/^true$/i, "ticked").replace(/^false$/i, "not ticked").replace(/^null$/i, "empty")}`; }
    else t = c.replace(/:\w+/g, "a value from earlier");
    out.push(`${join ? join + " " : ""}${t}`);
  }
  const txt = out.join(" ");
  return /^(only the ones|the one)/.test(txt) ? txt : `where ${txt}`;
}

/** Read any code with rules: Apex gets the Salesforce reader, everything else the general one. */
export function readApex(code: string) {
  const L = detectLang(code);
  const r = L.id === "apex" ? readApexOnly(code) : readGeneric(code, L.id);
  return { ...r, lang: L.label, lang_id: L.id };
}
function readApexOnly(code: string) {
  const s = strip(code), lines = code.split("\n"), N = lines.length;
  const starts = [0]; for (let i = 0; i < code.length; i++) if (code[i] === "\n") starts.push(i + 1);
  const L = (idx: number) => lineAt(starts, idx);
  const facts: Fact[] = [];
  const names = new Set<string>();
  for (const m of code.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) names.add(m[0].toLowerCase());   // anywhere in the file, strings and comments included
  for (const m of code.matchAll(/'([^'\n]{1,120})'/g)) names.add(m[1]!.toLowerCase());   // endpoints, labels, picklist values

  // which lines sit inside a loop body (for SOQL / DML in a loop)
  const inLoop = new Array<boolean>(N + 2).fill(false);
  { let depth = 0, pending = false; const loops: number[] = [];
    for (let i = 0; i < s.length; i++) {
      if (/[fwd]/.test(s[i]!) && (i === 0 || !/\w/.test(s[i - 1]!))) { const w = /^(for|while|do)\b/.exec(s.slice(i, i + 6)); if (w) pending = true; }
      if (s[i] === "{") { depth++; if (pending) { loops.push(depth); pending = false; } }
      else if (s[i] === "}") { if (loops.length && loops[loops.length - 1] === depth) loops.pop(); depth--; }
      else if (s[i] === ";" && pending) pending = false;
      if (loops.length) inLoop[L(i)] = true;
    } }

  const kind = /^\s*trigger\b/m.test(s) ? "trigger" : /\bclass\b/.test(s) ? "class" : "script";
  for (const m of s.matchAll(/\btrigger\s+(\w+)\s+on\s+(\w+)\s*\(([^)]*)\)/gi)) {
    const ln = L(m.index!); facts.push({ kind: "trigger", text: `Trigger ${m[1]} runs on ${m[2]} records (${m[3]!.trim().replace(/\s+/g, " ")}).`, lines: [ln, ln], names: [m[1]!, m[2]!] }); }
  for (const m of s.matchAll(/\b((?:with|without|inherited)\s+sharing\s+)?class\s+(\w+)(\s+implements\s+[\w.,<>\s]+?)?(?=\s*(?:extends|\{))/gi)) {
    const ln = L(m.index!), sh = (m[1] ?? "").trim().toLowerCase(), impl = (m[3] ?? "").replace(/\s+implements\s+/i, "").trim();
    const what = /Batchable/i.test(impl) ? " It is a batch job (runs in the background over many records)." : /Queueable/i.test(impl) ? " It is a queued background job." : /Schedulable/i.test(impl) ? " It is a scheduled job." : "";
    facts.push({ kind: "class", text: `Class ${m[2]}${sh ? ` (${sh})` : ""}.${what}`, lines: [ln, ln], names: [m[2]!] });
    if (sh.startsWith("without")) facts.push({ kind: "risk", level: "medium", text: `${m[2]} runs "without sharing": it can see and change records the user normally can't.`, lines: [ln, ln], names: [m[2]!] });
  }
  const methods: { name: string; line: number }[] = [];
  for (const m of s.matchAll(/\b(?:public|private|protected|global)\s+(?:static\s+|override\s+|virtual\s+|abstract\s+)*(?:[\w.<>,\[\]]+\s+)(\w+)\s*\([^)]*\)\s*\{/g)) {
    if (KEYWORDS.has(m[1]!.toLowerCase())) continue; methods.push({ name: m[1]!, line: L(m.index!) }); }
  if (methods.length) facts.push({ kind: "methods", text: `${methods.length} method${methods.length > 1 ? "s" : ""}: ${methods.slice(0, 12).map((x) => x.name).join(", ")}${methods.length > 12 ? "…" : ""}.`, lines: [methods[0]!.line, methods[methods.length - 1]!.line], names: methods.slice(0, 12).map((x) => x.name) });
  for (const m of code.matchAll(/@future\s*(\(\s*callout\s*=\s*true\s*\))?/gi)) { const ln = L(m.index!); facts.push({ kind: "async", text: `Runs later in the background (@future${m[1] ? ", makes web calls" : ""}).`, lines: [ln, ln + 1], names: ["future"] }); }

  for (const m of s.matchAll(/\[\s*select\b/gi)) {
    const end = s.indexOf("]", m.index!); if (end < 0) continue;
    const full = code.slice(m.index! + 1, end).replace(/\s+/g, " ").trim();
    // pull subqueries out first, so "(SELECT Id FROM Opportunities WHERE …)" never leaks into the sentence
    const subs: string[] = []; let q = full, guard = 0;
    while (/\(\s*select\b/i.test(q) && guard++ < 10) q = q.replace(/\(\s*select\b[^()]*\)/i, (sq) => { const so = /\bfrom\s+(\w+)/i.exec(sq)?.[1] ?? "related records", sw = /\bwhere\s+(.*?)\)?\s*$/i.exec(sq.slice(0, -1))?.[1]; subs.push(`their ${fieldWords(so)}${sw ? " " + soqlPlain(sw) : ""}`); return ""; });
    const obj = /\bfrom\s+(\w+)/i.exec(q)?.[1] ?? "?", fields = (/select\s+(.*?)\s+from\b/i.exec(q)?.[1] ?? "").split(",").map((x) => x.trim()).filter((x) => x && !/^\(?$/.test(x));
    const where = /\bwhere\s+(.*?)(?:\s+(?:order|limit|group)\b|$)/i.exec(q)?.[1], a = L(m.index!), b = L(end);
    const wp = where ? soqlPlain(where) : "";
    facts.push({ kind: "read", text: `Reads ${fieldWords(obj)} records (${fields.slice(0, 6).map(fieldWords).join(", ")}${fields.length > 6 ? ", …" : ""})${subs.length ? `, with ${subs.join(" and ")}` : ""}${wp ? `, ${wp}` : ""}.`, lines: [a, b], names: [obj] });
    if (inLoop[a]) facts.push({ kind: "risk", level: "high", text: `A query on ${obj} sits inside a loop: with many records this hits Salesforce limits and fails.`, lines: [a, b], names: [obj] });
    if (!/\blimit\b/i.test(q) && !where) facts.push({ kind: "risk", level: "low", text: `The query on ${obj} has no filter and no limit: it reads every ${obj} record.`, lines: [a, b], names: [obj] });
  }
  // what type a variable holds: List<Project__c> projects → Project__c
  const typeOf = (v: string) => new RegExp(`(?:List|Set)\\s*<\\s*(\\w+)\\s*>\\s+${v}\\b|\\b(\\w+)\\s+${v}\\s*[=;]`, "i").exec(s)?.slice(1).find(Boolean);
  const what = (v: string) => { const t = typeOf(v); return t && !/^(list|set|map|string|integer|object)$/i.test(t) ? `${fieldWords(t)} records (${v})` : `records held in ${v}`; };
  // queries written as text: Database.query('SELECT …') / getQueryLocator('SELECT …')
  for (const m of code.matchAll(/(?:Database\s*\.\s*(?:query|getQueryLocator))\s*\(\s*'((?:[^'\\]|\\.)*)'/gi)) {
    const q = m[1]!.replace(/\\'/g, "'"), obj = /\bfrom\s+(\w+)/i.exec(q)?.[1] ?? "?", where = /\bwhere\s+(.*?)(?:\s+(?:order|limit|group)\b|$)/i.exec(q)?.[1], ln = L(m.index!);
    facts.push({ kind: "read", text: `Reads ${obj} records${where ? ` where ${where.slice(0, 90)}` : ""} (query written as text).`, lines: [ln, ln + 2], names: [obj] });
  }
  const VERB: Record<string, string> = { insert: "Creates", update: "Updates", upsert: "Creates or updates", delete: "Deletes", undelete: "Restores", merge: "Merges" };
  for (const m of s.matchAll(/(?:^|[;{}\s])(insert|update|upsert|delete|undelete|merge)\s+(\w+)\s*;/gim)) {
    const ln = L(m.index! + m[0].indexOf(m[1]!)), op = m[1]!.toLowerCase();
    facts.push({ kind: "write", text: `${VERB[op]} ${what(m[2]!)}.`, lines: [ln, ln], names: [m[2]!, ...(typeOf(m[2]!) ? [typeOf(m[2]!)!] : [])], ...(op === "delete" ? { level: "medium" as const } : {}) });
    if (inLoop[ln]) facts.push({ kind: "risk", level: "high", text: `"${op} ${m[2]}" runs inside a loop: one save per record, which hits Salesforce limits.`, lines: [ln, ln], names: [m[2]!] });
  }
  for (const m of s.matchAll(/\bDatabase\s*\.\s*(insert|update|upsert|delete|undelete)\s*\(\s*(\w+)/gi)) {
    const ln = L(m.index!); facts.push({ kind: "write", text: `${VERB[m[1]!.toLowerCase()]} ${what(m[2]!)} (Database.${m[1]}).`, lines: [ln, ln], names: [m[2]!] }); }
  for (const m of code.matchAll(/setEndpoint\s*\(\s*'([^']*)'/gi)) { const ln = L(m.index!); facts.push({ kind: "callout", text: `Calls an outside web service: ${m[1]}.`, lines: [ln, ln], names: [m[1]!] }); }
  if (/\bnew\s+Http\s*\(/i.test(s) && !/setEndpoint\s*\(\s*'/i.test(code)) { const ln = L(s.search(/\bnew\s+Http\s*\(/i)); facts.push({ kind: "callout", text: "Calls an outside web service (address set elsewhere).", lines: [ln, ln], names: ["Http"] }); }
  for (const m of s.matchAll(/\bMessaging\s*\.\s*sendEmail\b/gi)) { const ln = L(m.index!); facts.push({ kind: "email", text: "Sends email.", lines: [ln, ln], names: ["sendEmail"], level: "low" }); }
  for (const m of code.matchAll(/'(0[0-9A-Za-z]{14}(?:[0-9A-Za-z]{3})?)'/g)) { const ln = L(m.index!); facts.push({ kind: "risk", level: "medium", text: "A record Id is typed straight into the code: it breaks when moved to another org (e.g. sandbox to live).", lines: [ln, ln], names: [m[1]!] }); }
  for (const m of s.matchAll(/\bcatch\s*\(\s*\w+\s+\w+\s*\)\s*\{\s*\}/g)) { const ln = L(m.index!); facts.push({ kind: "risk", level: "medium", text: "An error is caught and silently ignored: failures won't show up anywhere.", lines: [ln, ln], names: ["catch"] }); }
  facts.sort((a, b) => a.lines[0] - b.lines[0]);
  return { kind, lines: N, chars: code.length, tokens: Math.ceil(code.length / 3.6), methods, facts, names };
}

// ------------------------------------------------------------------ privacy: hide secrets before anything leaves the hub
export function redact(code: string): { code: string; hidden: string[] } {
  const hidden: string[] = []; let out = code;
  const KIND = ["key", "password", "ID number", "email"];   // same order as the BLOCKS patterns
  BLOCKS.forEach(([re], k) => { const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    out = out.replace(g, (m) => { hidden.push(KIND[k] ?? "secret"); return "x".repeat(Math.min(m.length, 12)); }); });
  return { code: out, hidden };
}

// ------------------------------------------------------------------ splitting so every line is read
const CHUNK_LINES = 160;
export function chunks(code: string): [number, number][] {
  const lines = code.split("\n"), s = strip(code).split("\n"), out: [number, number][] = [];
  let start = 1, depth = 0;
  for (let i = 0; i < lines.length; i++) {
    for (const ch of s[i]!) { if (ch === "{") depth++; else if (ch === "}") depth--; }
    const size = i + 2 - start;
    if ((size >= CHUNK_LINES && depth <= 1) || size >= CHUNK_LINES * 1.6) { out.push([start, i + 1]); start = i + 2; }
  }
  if (start <= lines.length) out.push([start, lines.length]);
  return out;
}
const numbered = (lines: string[], a: number, b: number) => lines.slice(a - 1, b).map((t, k) => `${String(a + k).padStart(4)}| ${t}`).join("\n");

// ------------------------------------------------------------------ checks (no AI)
const IGNORE = new Set(["salesforce", "apex", "soql", "dml", "chatgpt", "json", "api", "id", "ids", "url", "http", "https", "the", "this", "it"]);
function namesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/`([^`]{1,80})`/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\b\w+__[cr]\b|\b[A-Za-z_]\w*\.[A-Za-z_]\w*\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b|\b[a-z]+[A-Z]\w*\b/g)) out.add(m[0]);
  return [...out];
}
export function checkStmt(st: Stmt, R: ReturnType<typeof readApex>, lines: string[]): Stmt {
  const all = [...new Set([...st.names, ...namesIn(st.text)])].filter((n) => !IGNORE.has(n.toLowerCase()));
  const has = (n: string) => n.split(/[.()\s]+/).filter(Boolean).every((p) => R.names.has(p.toLowerCase())) || R.names.has(n.toLowerCase());
  const missing = all.filter((n) => !has(n));
  if (missing.length) return { ...st, names: all, check: "made_up", why: `Not in the code: ${missing.slice(0, 4).join(", ")}` };
  if (!st.lines) return { ...st, names: all, check: "no_lines", why: "No line numbers given, so it can't be traced." };
  const [a, b] = st.lines;
  if (a < 1 || b > R.lines || a > b) return { ...st, names: all, check: "wrong_lines", why: `Lines ${a}–${b} don't exist (the file has ${R.lines}).` };
  if (all.length) {
    const near = lines.slice(Math.max(0, a - 4), Math.min(R.lines, b + 3)).join("\n").toLowerCase();
    if (!all.some((n) => near.includes(n.toLowerCase().split(".").pop()!))) return { ...st, names: all, check: "wrong_lines", why: `Lines ${a}–${b} don't mention ${all.slice(0, 2).join(" or ")}.` };
  }
  return { ...st, names: all, check: "ok" };
}
/** Facts the rules found that no summary sentence covers. */
export function leftOut(facts: Fact[], stmts: Stmt[]): Fact[] {
  const VERBS: Record<string, RegExp> = { write: /creat|insert|updat|sav|delet|remov|upsert|restor|merg|writ|chang|set/i, read: /read|quer|fetch|get|look|select|load|find/i, callout: /call|request|web|http|endpoint|api|service|send/i, email: /email|mail|notif/i, trigger: /trigger|runs|fires|when/i, risk: /./ };
  return facts.filter((f) => f.kind !== "methods" && f.kind !== "class").filter((f) => {
    const keyNames = f.names.map((n) => n.toLowerCase());
    return !stmts.some((s) => { const t = (s.text + " " + s.names.join(" ")).toLowerCase();
      const lineHit = s.lines && s.lines[0] <= f.lines[1] + 2 && s.lines[1] >= f.lines[0] - 2;
      const nameHit = keyNames.some((n) => t.includes(n.split("/").pop()!.slice(0, 40)));
      return (lineHit || nameHit) && (VERBS[f.kind] ?? /./).test(s.text); });
  });
}

// ------------------------------------------------------------------ the AI
const factLines = (fs: Fact[]) => fs.length ? fs.map((f) => `- [${f.kind}${f.level ? "/" + f.level : ""}] lines ${f.lines[0]}-${f.lines[1]}: ${f.text}`).join("\n") : "- (none)";
const PROMPT = (part: string, a: number, b: number, n: number, total: number, facts: Fact[], lang: string) => `You are summarising ${lang} code for a person who needs to understand exactly what it does.
This is part ${n} of ${total} (lines ${a}-${b}). Each line starts with its line number.
FACTS ALREADY FOUND BY A RULE-BASED READER (certain; use them, never contradict them, and explain what they mean for the business):
${factLines(facts)}

Write plain-English statements about what THIS PART does: what records it reads, creates, updates or deletes, when it runs, outside calls, emails, and anything risky.
Rules: only describe what is in these lines. Every statement must give the line range it comes from. In "names" list the exact identifiers from the code you mention (object, field, class, method or variable names), spelled exactly as in the code.
Output only JSON: {"statements":[{"text":"...","lines":[start,end],"names":["..."]}]}

${part}`;

async function ask(model: string | null, prompt: string, maxTokens = 1800, effort?: "high" | "low", system?: string): Promise<{ text: string; model: string; via: string; cost: number }> {
  const t = chatTarget(model ?? ADVISOR_MODEL);
  if (!t.key) throw new Error("No AI key is connected.");
  const res = await fetch(t.url, { method: "POST", signal: AbortSignal.timeout(effort === "high" ? 300_000 : 150_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.key}`, "X-Title": "AI Model Hub" },
    body: JSON.stringify(chatBody(t, { model: model ?? ADVISOR_MODEL, ...(effort ? { reasoning: { effort } } : { temperature: 0 }), max_tokens: maxTokens, usage: { include: true }, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }] })) });
  const d: any = await res.json().catch(() => null);
  if (!res.ok || !d) { const e: any = new Error(`${res.status}: ${String(d?.error?.message ?? "no answer").slice(0, 140)}`); e.status = res.status; throw e; }
  return { text: String(d.choices?.[0]?.message?.content ?? ""), model: t.model, via: t.via, cost: +(d.usage?.cost ?? 0) };
}
const parseJson = (t: string): any => { const m = /\{[\s\S]*\}/.exec(t); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };

export async function summarise(code: string, model: string | null) {
  const lines = code.split("\n"), parts = chunks(code), stmts: Stmt[] = [], partsOut: any[] = [], R = readApex(code);
  let used = "", via = "", cost = 0;
  for (let i = 0; i < parts.length; i++) {
    const [a, b] = parts[i]!;
    try {
      const facts = R.facts.filter((f) => (f.lines[1] >= a && f.lines[0] <= b) || f.kind === "trigger" || f.kind === "class");
      const r = await ask(model, PROMPT(numbered(lines, a, b), a, b, i + 1, parts.length, facts, R.lang)); used = r.model; via = r.via; cost += r.cost;
      const j = parseJson(r.text), got: Stmt[] = (Array.isArray(j?.statements) ? j.statements : []).slice(0, 40).map((x: any) => ({
        text: String(x?.text ?? "").slice(0, 400), names: Array.isArray(x?.names) ? x.names.map(String).slice(0, 8) : [],
        lines: Array.isArray(x?.lines) && x.lines.length >= 1 ? [Number(x.lines[0]) || 0, Number(x.lines[1] ?? x.lines[0]) || 0] as [number, number] : null })).filter((x: Stmt) => x.text);
      stmts.push(...got); partsOut.push({ lines: [a, b], ok: !!j, statements: got.length });
    } catch (e: any) { partsOut.push({ lines: [a, b], ok: false, error: String(e.message ?? e).slice(0, 160), status: e.status ?? null }); }
  }
  const read = partsOut.filter((p) => p.ok).reduce((n, p) => n + p.lines[1] - p.lines[0] + 1, 0);
  return { stmts, parts: partsOut, read, model: used, via, cost };
}

async function secondOpinion(code: string, stmts: Stmt[], model: string) {
  const lines = code.split("\n");
  const items = stmts.map((s, i) => { const [a, b] = s.lines ?? [1, Math.min(lines.length, 40)];
    return `#${i}: "${s.text}"\nCode (lines ${Math.max(1, a - 3)}-${Math.min(lines.length, b + 3)}):\n${numbered(lines, Math.max(1, a - 3), Math.min(lines.length, b + 3))}`; }).join("\n\n");
  const r = await ask(model, `Check each statement about this code against the code shown with it. Say "correct" only if the code clearly shows it; "wrong" if the code shows something different; "unclear" otherwise.\nOutput only JSON: {"checks":[{"i":0,"verdict":"correct|wrong|unclear","why":"short reason"}]}\n\n${items}`, 2500);
  const j = parseJson(r.text); return { checks: Array.isArray(j?.checks) ? j.checks : [], model: r.model, cost: r.cost };
}

// ------------------------------------------------------------------ step 2: every line in plain English
export async function explainCode(code: string, model: string | null) {
  const R = readApex(code), lines = code.split("\n"), parts = chunks(code), rules = explainByRules(code, R.lang_id, R.facts as any);
  const ai: Group[] = []; let used = "", via = "", err: string | null = null;
  for (let i = 0; i < parts.length && !err; i++) {
    const [a, b] = parts[i]!, facts = R.facts.filter((f) => f.lines[1] >= a && f.lines[0] <= b);
    try {
      const r = await ask(model, EXPLAIN_PROMPT(R.lang, numbered(lines, a, b), a, b, i + 1, parts.length, factLines(facts)), 3000); used = r.model; via = r.via;
      const j = parseJson(r.text);
      for (const g of (Array.isArray(j?.groups) ? j.groups : []).slice(0, 120)) {
        const l: [number, number] | null = Array.isArray(g?.lines) && g.lines.length ? [Number(g.lines[0]) || 0, Number(g.lines[1] ?? g.lines[0]) || 0] : null;
        if (!l || l[0] < a || l[1] > b || l[0] > l[1]) continue;
        const st = checkStmt({ text: String(g?.says ?? "").slice(0, 300), lines: l, names: Array.isArray(g?.names) ? g.names.map(String).slice(0, 6) : [] }, R, lines);
        ai.push({ lines: l, says: st.text, source: "ai", names: st.names, check: st.check, why: st.why });
      }
    } catch (e: any) { err = String(e.message ?? e).slice(0, 160); }
  }
  // every meaningful line is explained: AI where it covered it, rules for the rest
  const covered = new Set<number>(); ai.forEach((g) => { for (let n = g.lines[0]; n <= g.lines[1]; n++) covered.add(n); });
  const groups = [...ai, ...rules.filter((g) => !covered.has(g.lines[0]))].sort((x, y) => x.lines[0] - y.lines[0]);
  const meaningful = meaningfulLines(code, R.lang_id), byAi = meaningful.filter((n) => covered.has(n)).length;
  const risks = R.facts.filter((f) => f.kind === "risk").map((f) => { const rf = refsFor(f.text, R.lang_id); return rf.length ? { ...f, refs: rf } : f; });
  for (const g of groups) if (["risk", "delete", "async", "exec"].includes(g.kind ?? "") || /risk|overflow|inject|leak|ignored|without sharing|loop/i.test(g.says)) { const rf = refsFor(g.says, R.lang_id); if (rf.length) (g as any).refs = rf; }
  return { lang: R.lang, lines: R.lines, groups, facts: R.facts, risks, model: used || null, via: via || null, ai_error: err,
    coverage: { lines: meaningful.length, explained: meaningful.length, by_ai: byAi } };
}

// ------------------------------------------------------------------ guess the requirement from the code alone
/** Rules' guess: what the code clearly does, phrased as a customer would ask for it. Always provable. */
function guessByRules(R: ReturnType<typeof readApex>): Stmt[] {
  const seen = new Set<string>(), out: Stmt[] = [];
  const add = (text: string, f: Fact) => { const k = text.toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push({ text, lines: f.lines, names: f.names, check: "ok" }); };
  for (const f of R.facts) {
    const t = f.text, obj = f.names[0] ?? "";
    if (f.kind === "trigger") { const m = /runs on (\w+) records \(([^)]*)\)/.exec(t); add(m ? `Run automatically when ${m[1]} records are ${m[2]!.replace(/before |after /g, "").replace(/,/g, " or")}d` : t, f); }
    else if (f.kind === "class" && /batch job|scheduled job|queued/.test(t)) add(/scheduled/.test(t) ? "Run on a schedule" : "Run in the background over many records", f);
    else if (f.kind === "read") add(/database table/.test(t) ? t.replace(/^Reads from the database table (\w+)\.?$/, "Read data from the $1 table") : /file/.test(t) ? "Read the input file" : t.replace(/^Reads /, "Look up ").replace(/ \([^)]*\)/, "").replace(/ \(query written as text\)/, "").replace(/\.$/, ""), f);
    else if (f.kind === "write") add(t.replace(/\.$/, "").replace(/ \((\w+)\)$/, "").replace(/^Adds rows to the database table (\w+)/, "Save the records into the $1 table").replace(/^Writes to a file.*/, "Write the results to a file"), f);
    else if (f.kind === "delete") add(/files/.test(t) ? "Delete the input file afterwards" : t.replace(/\.$/, ""), f);
    else if (f.kind === "callout") add(/web address|outside web service: /.test(t) ? `Send the data to ${t.replace(/^.*?(https?:\/\/\S+?)\.?$/, "$1")}` : "Send the data to another system", f);
    else if (f.kind === "email") add("Send an email notification", f);
    else if (f.kind === "async") add("Do the work in the background", f);
    else if (f.kind === "input" && /command-line/.test(t)) add("Take the file name when the script is started", f);
  }
  const plain = (x: string) => x.replace(/^Creates /, "Create ").replace(/^Updates /, "Update ").replace(/^Deletes /, "Delete ").replace(/^Creates or updates /, "Create or update ").replace(/^Restores /, "Restore ")
    .replace(/(\w+) < LAST_N_DAYS:(\d+)/g, "$1 older than $2 days").replace(/(\w+) < LAST_N_YEARS:(\d+)/g, "$1 older than $2 years").replace(/(\w+) > LAST_N_DAYS:(\d+)/g, "$1 in the last $2 days")
    .replace(/(\w+) = true/g, "$1 is ticked").replace(/(\w+) = false/g, "$1 is not ticked").replace(/(\w+) != '([^']*)'/g, "$1 is not '$2'").replace(/(\w+) = '([^']*)'/g, "$1 is '$2'").replace(/\bAND\b/g, "and").replace(/\bOR\b/g, "or")
    .replace(/ where [^']*?:\w[\w.]*.*$/, "");   // conditions that only link to other variables say nothing to a customer
  // the logic itself: each function/method, the conditions inside it, what it gives back and shows
  const src = (R as any).__code as string | undefined;
  if (src) {
    const lines = src.split("\n"), ms = [...(R.methods ?? [])].sort((a, b) => a.line - b.line);
    const words = (n: string) => n.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_+/g, " ").trim().toLowerCase().replace(/^./, (c) => c.toUpperCase());
    const skip = /^(main|execute|start|finish|run|init|setup|__init__|constructor|handle|on[A-Z]\w*)$/;
    const body = (i: number): [number, number] => [ms[i]!.line, (ms[i + 1]?.line ?? lines.length + 1) - 1];
    const inside = (a: number, b: number, kind: string) => { const res: { says: string; n: number }[] = [];
      for (let n = a + 1; n <= b; n++) { const e = explainLine(lines[n - 1] ?? "", R.lang_id, [], n); if (e && e.kind === kind) res.push({ says: e.says, n }); } return res; };
    const field = (f: string) => { const last = f.split(".").pop()!.replace(/__c$/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim(); return last.replace(/^./, (c) => c.toUpperCase()); };
    const fw = (t: string) => t
      .replace(/\b(?:[a-z]\w*\.)?(\w+)\.size\(\)/g, (_m, f) => `the number of ${field(f)}`).replace(/!\s*(?:[a-z]\w*\.)?(\w+)\.isEmpty\(\)/g, (_m, f) => `there are ${field(f).toLowerCase()}`).replace(/\b(?:[a-z]\w*\.)?(\w+)\.isEmpty\(\)/g, (_m, f) => `there are no ${field(f).toLowerCase()}`)
      .replace(/\b[a-z]\w*\.([A-Za-z_]\w*)/g, (_m, f) => field(f)).replace(/\b(\w+)__c\b/g, (_m, f) => field(f))
      .replace(/\b([a-z]+[A-Z]\w*) is not empty\b/g, (_m, v) => `${field(v).toLowerCase()} exists`).replace(/\b([a-z]+[A-Z]\w*) is empty\b/g, (_m, v) => `there is no ${field(v).toLowerCase()}`)
      .replace(/\b([a-z]+[A-Z]\w*)\b/g, (_m, v) => field(v).toLowerCase());
    const give = (x: string) => fw(condWords(x.replace(/;$/, ""))).replace(/\*/g, "×");
    const cw = (x: string) => fw(condWords(x));
    const balanced = (x: string) => (x.match(/\(/g) ?? []).length === (x.match(/\)/g) ?? []).length;
    /** Walk a block with real { } tracking: each statement gets the conditions it really sits under,
     *  and local variables are followed so "Discount = discount" says what discount was in each branch. */
    const walk = (a: number, b: number, name: string | null, cap: number) => {
      const stack: { cond: string; depth: number }[] = []; let depth = 0, pendingElse: string | null = null, n = 0, lastIf: string | null = null;
      const locals = new Map<string, { text: string; lines: [number, number] }[]>();
      const condNow = () => stack.map((x) => x.cond).filter((c) => c !== "loop").join(", and ");
      const lead = (c: string) => (c ? (c.startsWith("otherwise") ? `${c}, ` : `when ${c}, `) : "");
      const pref = name ? `${name}: ` : "";
      const isLocal = (v: string) => /^[a-z]\w*$/.test(v) && !/__c$/i.test(v);
      for (let k = a; k <= b && n < cap; k++) {
        const raw = (lines[k - 1] ?? "").replace(/\/\/.*$/, "").replace(/'(?:\\.|[^'\\])*'/g, (q) => q.replace(/[{}]/g, " ")).trim();
        const opens = (raw.match(/{/g) ?? []).length, closes = (raw.match(/}/g) ?? []).length;
        const leadClose = /^}/.test(raw) ? 1 : 0;
        // a closing brace at the start ends the block before anything else on the line
        if (leadClose) { depth -= 1; while (stack.length && stack[stack.length - 1]!.depth > depth) stack.pop(); }
        let mm: RegExpExecArray | null, push: string | null = null;
        const body = raw.replace(/^}\s*/, "");
        if ((mm = /^else\s+if\s*\((.*)\)\s*{?$/.exec(body))) { push = cw(mm[1]!); lastIf = push; }
        else if (/^else\s*{?$/.test(body)) push = "otherwise";
        else if ((mm = /^if\s*\((.*)\)\s*{\s*$/.exec(body))) { push = cw(mm[1]!); lastIf = push; }
        else if (/^(for|while)\s*\(.*\)\s*{\s*$/.test(body)) push = "loop";
        else if ((mm = /^if\s*\((.*)\)\s*return\s+(.+?);\s*$/.exec(body))) { add(`${pref}${lead([condNow(), cw(mm[1]!)].filter(Boolean).join(", and "))}give back ${give(mm[2]!)}`, { kind: "logic", text: "", lines: [k, k], names: [] }); n++; }
        else if ((mm = /^if\s*\((.*)\)\s*([\w.]+)\s*=\s*([^=].*?);\s*$/.exec(body))) { add(`${pref}${lead([condNow(), cw(mm[1]!)].filter(Boolean).join(", and "))}set ${field(mm[2]!)} to ${give(mm[3]!)}`, { kind: "logic", text: "", lines: [k, k], names: [mm[2]!.split(".").pop()!] }); n++; }
        else if ((mm = /^return\s+(.+?);\s*$/.exec(body))) {
          if (balanced(mm[1]!) && !(!condNow() && /^(0|1|-1|true|false|null|None|NULL)$/i.test(mm[1]!) && n === 0)) { add(`${pref}${lead(condNow())}give back ${give(mm[1]!)}`, { kind: "logic", text: "", lines: [k, k], names: [] }); n++; }
        }
        else if ((mm = /^(?:[A-Z][\w<>,.\s]*?\s+)?([A-Za-z_]\w*)\s*([+\-*/]?=)\s*([^=].*?);\s*$/.exec(body)) && isLocal(mm[1]!) && balanced(mm[3]!) && !/^new\s|^\[|\(\s*$/.test(mm[3]!) && !/\.(get|put|add|size)\(/.test(mm[3]!)) {
          // a local variable: remember what it becomes in this branch
          const v = mm[1]!, c = condNow(), val = give(mm[3]!), op = mm[2]!;
          const text = op === "=" ? `${c ? lead(c) : ""}${field(v).toLowerCase()} ${c ? "becomes" : "starts at"} ${val}` : `${lead(c)}${op === "+=" ? `add ${val} to` : op === "-=" ? `take ${val} off` : `change`} ${field(v).toLowerCase()}`;
          (locals.get(v) ?? locals.set(v, []).get(v)!).push({ text, lines: [k, k] });
        }
        else if ((mm = /^([\w]+(?:\.[\w]+)+|[\w]+__c)\s*([+\-*]?=)\s*(.+?);\s*$/.exec(body)) && balanced(mm[3]!) && !/^new\s/.test(mm[3]!)) {
          const target = field(mm[1]!), rhs = mm[3]!.trim();
          if (isLocal(rhs) && locals.has(rhs)) {
            // the field takes a worked-out value: say how it was worked out, branch by branch
            for (const st of locals.get(rhs)!) add(`${pref}${target}: ${st.text}`, { kind: "logic", text: "", lines: st.lines, names: [rhs] });
            add(`${pref}${lead(condNow())}set ${target} to the resulting ${field(rhs).toLowerCase()}`, { kind: "logic", text: "", lines: [k, k], names: [mm[1]!.split(".").pop()!] });
            locals.delete(rhs); n++;
          } else { add(`${pref}${lead(condNow())}${mm[2] === "=" ? `set ${target} to ${give(rhs)}` : `${mm[2] === "+=" ? "add" : "change"} ${give(rhs)} ${mm[2] === "+=" ? "to" : "on"} ${target}`}`, { kind: "logic", text: "", lines: [k, k], names: [mm[1]!.split(".").pop()!] }); n++; }
        }
        else if ((mm = /\bnew\s+(\w+)\s*\(\s*$/.exec(body)) || (mm = /\bnew\s+(\w+)\s*\((.*)$/.exec(body))) {
          // a record built over several lines: name it by its Subject / Name
          let j2 = k, label: string | null = null;
          for (; j2 <= Math.min(b, k + 15); j2++) { const t2 = lines[j2 - 1] ?? ""; const lm = /\b(Subject|Name|Title)\s*=\s*'([^']+)'/.exec(t2); if (lm && !label) label = lm[2]!; if (/\)\s*;/.test(t2)) break; }
          if (label) { add(`${pref}${lead(condNow())}create a ${fieldWords(mm[1]!)} "${label}"`, { kind: "logic", text: "", lines: [k, j2], names: [mm[1]!] }); n++; }
        }
        else { const e = explainLine(lines[k - 1] ?? "", R.lang_id, [], k); if (e && e.kind === "output" && /: ".+"/.test(e.says)) { add(e.says.replace(/^Shows/, "Show"), { kind: "logic", text: "", lines: [k, k], names: [] }); n++; } }
        // open new blocks after reading the line; close any that end later on it
        const netOpen = opens - (closes - leadClose);
        if (push && opens) { depth += 1; stack.push({ cond: push, depth }); depth += netOpen - 1; }
        else depth += netOpen;
        while (stack.length && stack[stack.length - 1]!.depth > depth) stack.pop();
        if (pendingElse) pendingElse = null;
      }
    };
    const named = ms.filter((m) => !skip.test(m.name)).length;
    ms.forEach((m, i) => {
      const [a, b] = body(i), title = skip.test(m.name) ? null : words(m.name), name = named > 1 ? title : null;
      if (title && named > 1) add(title, { kind: "logic", text: "", lines: [a, Math.min(b, a + 12)] as [number, number], names: [m.name] });
      walk(a + 1, b, name, 6);
    });
    if (!ms.length) walk(1, lines.length, null, 12);   // a script with no functions (e.g. anonymous Apex)
    if (out.length < 3) {   // no functions? take the top-level conditions, loops and messages
      lines.forEach((l, k) => { if (out.length >= 10) return; const e = explainLine(l, R.lang_id, [], k + 1);
        if (e && ["if", "loop", "output"].includes(e.kind) && !/^Otherwise/.test(e.says) && !/message: ""$|^Shows a message$/.test(e.says)) add(e.says.replace(/^If /, "When ").replace(/^Shows a message/, "Show a message"), { kind: "logic", text: "", lines: [k + 1, k + 1], names: [] }); });
    }
    if (!out.length) { const first = lines.findIndex((l) => explainLine(l, R.lang_id, [], 1)); if (first >= 0) add(explainLine(lines[first]!, R.lang_id, [], first + 1)!.says, { kind: "logic", text: "", lines: [first + 1, first + 1], names: [] }); }
  }
  const res = out.map((x) => ({ ...x, text: plain(x.text).replace(/^./, (c) => c.toUpperCase()) }));
  return (res.some((x) => /^Send the data to http/.test(x.text)) ? res.filter((x) => x.text !== "Send the data to another system") : res).sort((a, b) => (a.lines?.[0] ?? 0) - (b.lines?.[0] ?? 0)).slice(0, 12);
}
/** The model that writes requirements from code when none were given (free tier; override with CIRRO_GUESS_MODEL). */
export const GUESS_MODEL = process.env.CIRRO_GUESS_MODEL || "meta/muse-ember-1.1:free";
export const GUESS_SYSTEM = `You turn source code into the customer requirements it implements, for business people who cannot read code.

RULES (all mandatory):
1. Write each requirement as one plain-English sentence a customer would say, under 25 words.
2. NEVER include code or query syntax: no SOQL/SQL keywords (SELECT, FROM, WHERE, IN), no bind variables (:name), no API suffixes (__c, __r), no dots between names (opp.Amount), no operators (==, !=, &&, ||, >=, +=), no brackets, semicolons or method calls. Write field names as words: "Discount_Percent__c" -> "Discount Percent", "StageName" -> "Stage", "AccountId" -> "account".
3. Group each if / else-if / else chain into ONE requirement that states every branch and its outcome.
4. Follow local variables through the code. When a field is set from a variable, state the variable's actual value in each branch (e.g. "discount is 10%, plus 5% for repeat customers, but 0% for Government accounts"), never "set X to discount".
5. Keep thresholds, picklist values and limits exactly as in the code (100000, 'Negotiation', more than 2).
6. Include what is read, created, updated, deleted, sent or emailed, and when the code runs.
7. Do not invent anything. Every requirement must cite the line range that implements it and the exact identifiers from the code it relies on (identifiers go ONLY in "names", never in "text").

Output ONLY this JSON, nothing else:
{"points":[{"text":"plain-English requirement","lines":[start,end],"names":["exactIdentifierFromCode"]}]}`;
const GUESS_USER = (lang: string, code: string, analysis: unknown) => `Language: ${lang}

STATIC ANALYSIS (certain facts from a rule-based reader, and its draft requirements; use them, fix their wording):
${JSON.stringify(analysis, null, 1)}

CODE (each line starts with its number):
${code}`;
/** Last line of defence: any point that still carries code or query syntax is cleaned, or dropped if it can't be. */
export function plainOrNull(t: string): string | null {
  let x = t.trim().replace(/\b([A-Za-z]\w*?)__[cr]\b/g, (_m, f) => fieldWords(f)).replace(/\b[a-z]\w*\.([A-Za-z_]\w*)\b/g, (_m, f) => fieldWords(f)).replace(/\s+/g, " ").replace(/\.$/, "");
  if (/\b(SELECT|FROM\s+\w+\s+WHERE|LIMIT\s+\d)\b|(^|\s):[A-Za-z_]\w*|==|!=|&&|\|\||[{}]|\);|;\s*$|\b\w+\(\)|\+=|-=/.test(x)) return null;
  return x.length > 3 ? x.replace(/^./, (c) => c.toUpperCase()) : null;
}
export async function guessRequirement(code: string, model: string | null) {
  const R = readApex(code), lines = code.split("\n");
  (R as any).__code = code;
  const rules = guessByRules(R);
  try {
    if (code.length > 120_000) throw new Error("too long for one read; using the rules");
    const analysis = { facts: R.facts.filter((f) => f.kind !== "methods").map((f) => ({ kind: f.kind, lines: f.lines, text: f.text })), draft_requirements: rules.map((r) => ({ text: r.text, lines: r.lines })) };
    const r = await ask(model ?? GUESS_MODEL, GUESS_USER(R.lang, numbered(lines, 1, lines.length), analysis), 8000, "low", GUESS_SYSTEM);
    const j = parseJson(r.text);
    if (process.env.CIRRO_DEBUG) console.error("GUESS RAW:", r.model, r.text.slice(0, 4000));
    let unclean = 0;
    const pts = (Array.isArray(j?.points) ? j.points : []).slice(0, 15).map((x: any) => {
      const clean = plainOrNull(String(x?.text ?? "").slice(0, 300)); if (!clean) { unclean++; return null; }
      return checkStmt({ text: clean, lines: Array.isArray(x?.lines) && x.lines.length ? [Number(x.lines[0]) || 0, Number(x.lines[1] ?? x.lines[0]) || 0] : null, names: Array.isArray(x?.names) ? x.names.map(String).slice(0, 8) : [] }, R, lines);
    }).filter((x: Stmt | null): x is Stmt => !!x && !!x.text);
    // the names it relies on must exist and its lines must show them; names in the sentence itself are now plain words
    const proven = pts.filter((p: Stmt) => p.check === "ok" || (p.check === "made_up" && p.names.every((n) => R.names.has(n.toLowerCase().split(".").pop()!))));
    if (proven.length) return { points: proven, dropped: pts.length - proven.length + unclean, by: r.model, source: "ai", lang: R.lang };
    throw new Error(unclean ? "the AI's points still contained code syntax" : "no proven points");
  } catch (e: any) {
    return { points: rules, dropped: 0, by: "fixed rules", source: "rules", lang: R.lang, ai_error: String(e?.message ?? e).slice(0, 140) };
  }
}

// ------------------------------------------------------------------ high reasoning
// input (code + customer requirement) + outputs (logic the rules derived) → a reasoning model → checked verdict per requirement
// reasoning models straight from the live OpenRouter catalog (refreshed on a schedule), so new ones appear by themselves
type Reasoner = { id: string; label: string; free: boolean; tier: "free" | "low" | "premium"; per_check: number; context: number };
const PER_CHECK_IN = 6_000, PER_CHECK_OUT = 8_000;   // a typical check: ~6k tokens in, ~8k out with thinking
export function liveReasoners(): { models: Reasoner[]; updated: string | null } {
  const cat: any = readJsonSemi<any>(join(CACHE, "catalog.json"), {});
  const all = Object.values<any>(cat?.models ?? {});
  const flagged = all.some((m) => typeof m?.reasoning === "boolean");
  const models = all.filter((m) => typeof m?.id === "string" && !m.id.startsWith("~") && !/:(extended|beta|batch)$/.test(m.id) && !/(^openrouter\/auto$|-router$)/.test(m.id)
      && (flagged ? m.reasoning : /reason|think|\bo\d\b|\br1\b/i.test(`${m.id} ${m.description ?? ""}`))
      && (m.output ?? ["text"]).includes("text") && !(m.output ?? []).includes("image") && (m.input ?? ["text"]).includes("text") && Number(m.context ?? 0) >= 32_000)
    .map((m) => { const pin = m.in_per_m == null ? NaN : pyFloatOf(m.in_per_m), pout = m.out_per_m == null ? NaN : pyFloatOf(m.out_per_m);
      const free = m.id.endsWith(":free") || (pin === 0 && pout === 0);
      const per = free ? 0 : Number.isFinite(pin) && Number.isFinite(pout) ? +((PER_CHECK_IN * pin + PER_CHECK_OUT * pout) / 1e6).toFixed(4) : NaN;
      return { id: m.id, label: String(m.name ?? m.id).replace(/\s*\(free\)\s*$/i, ""), free, tier: free ? "free" : per <= 0.02 ? "low" : "premium", per_check: per, context: Number(m.context ?? 0) } as Reasoner; })
    .filter((m) => m.free || (Number.isFinite(m.per_check) && m.per_check > 0))
    .sort((a, b) => (a.tier === b.tier ? (a.free ? b.context - a.context : a.per_check - b.per_check) : ["free", "low", "premium"].indexOf(a.tier) - ["free", "low", "premium"].indexOf(b.tier)));
  const at = cat?.at ?? cat?.updated ?? cat?.hot_checked ?? null;
  return { models, updated: typeof at === "string" ? at : null };
}
const findReasoner = (id: string) => liveReasoners().models.find((m) => m.id === id) ?? null;
const REASON_MAX_CHARS = 180_000;   // past this, only the rule facts and the checked summary go in
/** House rules for every reasoning answer: ponytail-review findings, Matt Pocock's spec/grilling rules,
 *  Simplified Technical English (wait-what) and one fixed glossary (domain-modeling). */
export const REASON_SYSTEM = `You review code for business people who cannot read code. You think like the senior developer who will be paged when it breaks, and like the laziest one in the room: the best fix is the smallest one, and deleting code beats adding it.

WRITING RULES (Simplified Technical English):
- One idea per sentence. At most 20 words per sentence. Active voice, present tense, everyday words.
- Explain a technical term in plain words the first time you use it. No idioms, no filler ("seamless", "robust", "leverage").
- Never put code syntax in any "text" field: write field names as words ("Discount Percent", not "Discount_Percent__c").

GLOSSARY (use only these labels):
- Requirement point: one thing the customer asked for. Avoid: feature, story, spec item.
- Finding: one concrete thing that can go wrong in real use. Avoid: issue, concern, smell.
- Not asked for: something the code does that no requirement point mentions. Avoid: scope creep, extra feature.
- Proof: the code lines that show a claim is true.
- Question: a decision only the customer or developer can make. Avoid: clarification.

HARD RULES:
- Quote the customer's exact words for every requirement point.
- Every finding needs a concrete case: "this input or situation leads to this wrong result". No case, no finding. No vague worries, no style taste.
- Mark a finding "judgement" when it depends on how the code is used; only "hard" findings may say "will".
- Never ask a question the code can answer. Ask only decisions. Word each question so "yes" accepts your recommended answer.
- Cite line numbers for everything. For something missing, cite where it should be.`;

const REASON_PROMPT = (lang: string, code: string | null, lines: number, facts: Fact[], stmts: Stmt[], req: string[]) => `Decide whether this ${lang} code does what the customer asked. Think it through step by step first.

1. THE CUSTOMER REQUIREMENT, split into numbered points:
${req.length ? req.map((r, i) => `R${i + 1}. ${r}`).join("\n") : "(none given: judge the code on its own)"}
2. FACTS from a rule-based reader. These are certain. Never contradict them.
${factLines(facts)}
3. A SUMMARY by another AI, already checked (✓ = verified against the code, ✗ = failed a check, don't trust it):
${stmts.length ? stmts.map((s) => `- ${s.check === "ok" ? "✓" : "✗"} ${s.lines ? `lines ${s.lines[0]}-${s.lines[1]}: ` : ""}${s.text}`).join("\n") : "- (no AI summary)"}
4. ${code ? `THE CODE (${lines} lines, numbered):\n${code}` : `THE CODE is too long to include (${lines} lines); reason from the facts and the summary.`}

Answer in JSON only:
{"explanation":"your full reasoning, as long as it needs to be, same writing rules",
 "tldr":["at most 3 points a busy manager must know"],
 "requirements":[{"r":1,"requirement_quote":"the customer's exact words for this point","status":"met|partial|missing|conflict|implemented_wrong","text":"how the code does or doesn't do it","edge_case":"one 'what if' this point must survive, with the answer the code gives","lines":[a,b],"names":["exact identifiers"]}],
 "flow":[{"text":"one step of what the code really does, in order","lines":[a,b],"names":[]}],
 "extra":[{"text":"something the code does that no requirement point mentions","lines":[a,b],"names":[]}],
 "findings":[{"group":"must|should|nice","kind":"hard|judgement","title":"short name of the problem","context":"what this part of the code is for, 12 words or fewer","problem":"what goes wrong","trigger":"the concrete case: this input or situation","fix":"the smallest fix; prefer deleting code","if_we_skip":"what happens to the business","how_to_confirm":"one test a non-programmer can ask a developer to run","lines":[a,b],"names":[]}],
 "lean":[{"text":"code that should not exist or can be smaller, and why","lines":[a,b],"names":[]}],
 "questions":[{"id":"q1","question":"a yes/no decision; yes accepts your recommendation","recommended":"yes, because ...","depends_on":[]}]}
Every requirement point R1..Rn appears exactly once. "conflict" = the code does the opposite. "implemented_wrong" = it looks done but behaves differently from what was asked.
"must" = wrong result, security hole, data loss, or breaks at real load. "should" = risky with no test, real slowness, duplication. "nice" = small wins.`;

export function reasonPrompt(code: string, stmts: Stmt[], requirement: string) {
  const R = readApex(code), lines = code.split("\n"), req = requirementPoints(requirement), withCode = code.length <= REASON_MAX_CHARS;
  return { prompt: REASON_PROMPT(R.lang, withCode ? numbered(lines, 1, lines.length) : null, R.lines, R.facts, stmts, req), withCode };
}
export async function reasonDeep(code: string, stmts: Stmt[], model: string | null, requirement: string) {
  const { prompt } = reasonPrompt(code, stmts, requirement);
  const r = await ask(model, prompt, 12000, "high", REASON_SYSTEM);
  return parseReason(code, requirement, r.text, { model: r.model, via: r.via, cost: r.cost });
}
/** Check a reasoning answer (from a model, or pasted from a chat app) against the code. */
export function parseReason(code: string, requirement: string, text: string, meta: { model: string; via: string; cost: number }) {
  const R = readApex(code), lines = code.split("\n"), req = requirementPoints(requirement), withCode = code.length <= REASON_MAX_CHARS;
  const r = { ...meta, text };
  const j = parseJson(r.text) ?? {};
  const item = (x: any): Stmt => checkStmt({ text: String(x?.text ?? "").slice(0, 500), names: Array.isArray(x?.names) ? x.names.map(String).slice(0, 8) : [],
    lines: Array.isArray(x?.lines) && x.lines.length ? [Number(x.lines[0]) || 0, Number(x.lines[1] ?? x.lines[0]) || 0] : null, ...(x?.severity ? { severity: String(x.severity) } : {}) } as Stmt, R, lines);
  const list = (k: string) => (Array.isArray(j[k]) ? j[k] : []).slice(0, 25).map(item).filter((x: Stmt) => x.text);
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const reqs = req.map((point, i) => { const x = (Array.isArray(j.requirements) ? j.requirements : []).find((y: any) => Number(y?.r) === i + 1);
    const st = ["met", "partial", "missing", "conflict", "implemented_wrong"].includes(x?.status) ? x.status : "unclear";
    // the quote must really be the customer's words (code-review: "quote the spec line for each finding")
    const quote = String(x?.requirement_quote ?? "").slice(0, 300), quote_ok = !!quote && norm(requirement).includes(norm(quote).slice(0, 120));
    const extraFields = { quote: quote || null, quote_ok, edge_case: String(x?.edge_case ?? "").slice(0, 300) || null };
    const it: Stmt = x ? item(x) : { text: "The model didn't answer this point.", lines: null, names: [], check: "no_lines" };
    // a "missing" point may name things that should exist but don't: that's expected, not made up
    if (st === "missing" && it.check === "made_up") { it.why = `Confirmed: ${it.why?.replace(/^Not in the code: /, "") ?? "it"} is not in the code.`; it.check = "absent"; }
    return { r: i + 1, point, status: st, ...it, ...extraFields }; });
  const flow = list("flow"), extra = list("extra"), lean = list("lean");
  // ponytail-review findings: each needs a concrete trigger (no case, no finding); "judgement" ones say "possible"
  const s300 = (v: unknown) => String(v ?? "").slice(0, 300);
  const findings = (Array.isArray(j.findings) ? j.findings : Array.isArray(j.risks) ? j.risks : []).slice(0, 20)
    .filter((x: any) => s300(x?.trigger || x?.text).trim().length > 8)
    .map((x: any) => { const kind = x?.kind === "hard" ? "hard" : "judgement", group = ["must", "should", "nice"].includes(x?.group) ? x.group : x?.severity === "high" ? "must" : x?.severity === "low" ? "nice" : "should";
      const title = s300(x?.title || x?.text).slice(0, 120);
      const st = item({ text: s300(x?.problem || x?.text), lines: x?.lines, names: x?.names });
      return { ...st, group, kind, severity: group === "must" ? "high" : group === "should" ? "medium" : "low",
        title: kind === "judgement" && !/^possible/i.test(title) ? `Possible: ${title.replace(/^./, (c) => c.toLowerCase())}` : title,
        context: s300(x?.context).slice(0, 120) || null, trigger: s300(x?.trigger) || null, fix: s300(x?.fix) || null, if_we_skip: s300(x?.if_we_skip) || null, how_to_confirm: s300(x?.how_to_confirm) || null }; })
    .sort((a: any, b: any) => ["must", "should", "nice"].indexOf(a.group) - ["must", "should", "nice"].indexOf(b.group));
  const risks = findings;
  // grilling: only decisions, "yes" accepts the recommendation; dependent ones wait for their parents
  const questions = (Array.isArray(j.questions) ? j.questions : []).slice(0, 12).map((q: any, k: number) => typeof q === "string"
    ? { id: `q${k + 1}`, question: q.slice(0, 300), recommended: null, depends_on: [] as string[] }
    : { id: String(q?.id ?? `q${k + 1}`).slice(0, 10), question: s300(q?.question), recommended: s300(q?.recommended) || null, depends_on: Array.isArray(q?.depends_on) ? q.depends_on.map(String).slice(0, 5) : [] })
    .filter((q: any) => q.question.length > 5);
  // proof match: share of the AI's claims that hold up against the code (names exist, cited lines show them)
  const claims = [...reqs, ...flow, ...extra, ...risks, ...lean], ok = claims.filter((c) => c.check === "ok" || c.check === "absent").length;
  const factsCovered = R.facts.filter((f) => !["methods", "class"].includes(f.kind));
  const allText = claims.map((c) => (c.text + " " + c.names.join(" ")).toLowerCase()).join("\n");
  const covered = factsCovered.filter((f) => f.names.some((n) => n && allText.includes(n.toLowerCase().split("/").pop()!.slice(0, 40))) || claims.some((c) => c.lines && c.lines[0] <= f.lines[1] && c.lines[1] >= f.lines[0])).length;
  const match = { verified: ok, claims: claims.length, pct: claims.length ? Math.round((ok / claims.length) * 100) : 0,
    facts_covered: covered, facts: factsCovered.length, facts_pct: factsCovered.length ? Math.round((covered / factsCovered.length) * 100) : 100, bar: 90 };
  for (const x of [...reqs, ...flow, ...extra, ...risks] as any[]) { const rf = refsFor(`${x.point ?? ""} ${x.text}`, R.lang_id); if (rf.length) x.refs = rf; }
  return { model: r.model, via: r.via, cost: r.cost, with_code: withCode, parsed: !!parseJson(r.text), lang: R.lang, match,
    tldr: (Array.isArray(j.tldr) ? j.tldr : []).slice(0, 3).map((t: any) => String(t).slice(0, 200)),
    explanation: String(j.explanation ?? "").slice(0, 12_000),
    requirements: reqs, flow, extra, risks, lean, questions,
    verdict: ["ready", "fix_first", "not_ready"].includes(j.verdict) ? j.verdict : "fix_first", why: String(j.why ?? "").slice(0, 400) };
}

// ------------------------------------------------------------------ benchmark (made-up Apex with an answer key; free models only)
const BENCH_FILE = () => join(DATA, "cirro_bench.json");
const freeModels = (): string[] => {
  const cat: any = readJsonSemi<any>(join(CACHE, "catalog.json"), {})?.models ?? {};
  return Object.values<any>(cat).filter((m) => typeof m?.id === "string" && m.id.endsWith(":free") && !m.id.startsWith("~") && !/toolcall|vl\b|omni|-vl:/.test(m.id))
    .sort((a, b) => (b.context_length ?? b.context ?? 0) - (a.context_length ?? a.context ?? 0)).slice(0, 6).map((m) => m.id);
};
export function scoreRun(sample: (typeof SAMPLES)[number], stmts: Stmt[], read: number) {
  const R = readApex(sample.code), lines = sample.code.split("\n");
  const checked = stmts.map((s) => checkStmt(s, R, lines));
  const text = checked.map((s) => s.text.toLowerCase()).join("\n");
  const found = sample.facts.filter((f) => f.any.some((alt) => alt.every((w) => text.includes(w.toLowerCase()))));
  const madeUp = checked.filter((s) => s.check === "made_up").length;
  const traps = sample.traps.filter((t) => text.includes(t.toLowerCase()));
  return { found: found.length, of: sample.facts.length, missed: sample.facts.filter((f) => !found.includes(f)).map((f) => f.label),
    made_up: madeUp + traps.length, statements: checked.length, coverage: R.lines ? Math.round((read / R.lines) * 100) : 0 };
}
let BENCH_RUN: { running: boolean; done: number; total: number; log: string[] } = { running: false, done: 0, total: 0, log: [] };
async function runBench(models: string[]) {
  const out: any = readJsonSemi<any>(BENCH_FILE(), {}); out.runs ??= {};
  BENCH_RUN = { running: true, done: 0, total: models.length * SAMPLES.length, log: [] };
  for (const m of models) {
    const per: any[] = [];
    for (const sm of SAMPLES) {
      try { const r = await summarise(sm.code, m); per.push({ sample: sm.id, ...scoreRun(sm, r.stmts, r.read), errors: r.parts.filter((p: any) => !p.ok).map((p: any) => p.error) }); }
      catch (e: any) { per.push({ sample: sm.id, error: String(e.message ?? e).slice(0, 140) }); }
      BENCH_RUN.done++; BENCH_RUN.log.unshift(`${m} · ${sm.id} done`);
    }
    const ok = per.filter((p) => !p.error && !(p.errors?.length && p.statements === 0));
    out.runs[m] = { at: new Date().toISOString(), per, ok: ok.length, found: ok.reduce((n, p) => n + p.found, 0), of: SAMPLES.reduce((n, s) => n + s.facts.length, 0),
      made_up: ok.reduce((n, p) => n + p.made_up, 0), coverage: ok.length ? Math.round(ok.reduce((n, p) => n + p.coverage, 0) / ok.length) : 0 };
    writeJsonPy(BENCH_FILE(), out);
  }
  BENCH_RUN.running = false;
}

// ------------------------------------------------------------------ reasoning benchmark (free and paid reasoning models)
const RBENCH = () => join(DATA, "cirro_reason_bench.json");
const RSAMPLES = () => SAMPLES.filter((s) => s.requirement && s.expect);
const PAID_CAP = 3;   // dollars per run, at most
export function estimateRun(models: string[]) {
  const n = RSAMPLES().length;
  return models.map((id) => { const m = findReasoner(id); return { id, free: !!m?.free, cost: m ? +(m.per_check * n).toFixed(3) : null }; });
}
let RRUN: { running: boolean; done: number; total: number; current: string | null } = { running: false, done: 0, total: 0, current: null };
async function runReasonBench(models: string[]) {
  const out: any = readJsonSemi<any>(RBENCH(), {}); out.runs ??= {};
  const samples = RSAMPLES();
  RRUN = { running: true, done: 0, total: models.length * samples.length, current: null };
  for (const m of models) {
    const per: any[] = []; let cost = 0, secs = 0;
    for (const sm of samples) {
      RRUN.current = `${m} · ${sm.title}`; const t0 = Date.now();
      try {
        const r = await reasonDeep(sm.code, [], m, sm.requirement!);
        const right = r.requirements.filter((q, i) => sm.expect![i]?.includes(q.status)).length;
        per.push({ sample: sm.id, right, of: r.requirements.length, proof: r.match.pct, seconds: +((Date.now() - t0) / 1000).toFixed(1), cost: r.cost, parsed: r.parsed });
        cost += r.cost; secs += (Date.now() - t0) / 1000;
      } catch (e: any) { per.push({ sample: sm.id, error: String(e.message ?? e).slice(0, 140) }); }
      RRUN.done++;
    }
    const ok = per.filter((p) => !p.error && p.parsed);
    const right = ok.reduce((n, p) => n + p.right, 0), of = samples.reduce((n, s) => n + s.expect!.length, 0);
    out.runs[m] = { at: new Date().toISOString(), per, ok: ok.length, samples: samples.length, right, of,
      accuracy: of ? Math.round((right / of) * 100) : 0, proof: ok.length ? Math.round(ok.reduce((n, p) => n + p.proof, 0) / ok.length) : 0,
      seconds: ok.length ? +(secs / ok.length).toFixed(1) : null, cost: +cost.toFixed(4), free: !!findReasoner(m)?.free };
    writeJsonPy(RBENCH(), out);
  }
  RRUN = { running: false, done: RRUN.total, total: RRUN.total, current: null };
}

// ------------------------------------------------------------------ spot check: a claim + its proof, without the script, judged blind
const CLAIMS = () => join(DATA, "cirro_claims.json"), SPOT = () => join(DATA, "cirro_spot.json");
type Claim = { id: string; at: string; lang: string; claim: string; status?: string; check: string; names: string[]; lines: [number, number]; code: { n: number; t: string }[]; refs?: any[]; src: "check" | "example" };
const snippet = (code: string, l: [number, number]) => { const src = code.split("\n"); const out: { n: number; t: string }[] = []; for (let n = l[0]; n <= Math.min(l[1], l[0] + 7, src.length); n++) out.push({ n, t: (src[n - 1] ?? "").slice(0, 300) }); return out; };
/** Keep the AI's claims (with their proof lines) from every check, for blind spot checks later. */
export function keepClaims(code: string, r: any) {
  const lang = r.lang ?? "";
  const items: Claim[] = [...r.requirements.map((q: any) => ({ ...q, claim: `${q.point}: ${q.text}` })), ...r.risks.map((x: any) => ({ ...x, claim: x.text })), ...r.extra.map((x: any) => ({ ...x, claim: x.text }))]
    .filter((x: any) => x.lines && x.lines[0] > 0).slice(0, 20)
    .map((x: any) => ({ id: randomBytes(5).toString("hex"), at: new Date().toISOString(), lang, claim: String(x.claim).slice(0, 400), status: x.status, check: x.check ?? "ok", names: x.names ?? [], lines: x.lines, code: snippet(code, x.lines), refs: x.refs, src: "check" as const }));
  if (!items.length) return;
  const all = readJsonSemi<Claim[]>(CLAIMS(), []); all.unshift(...items); writeJsonPy(CLAIMS(), all.slice(0, 3000));
}
/** Built-in claims from the made-up examples, so spot checks work from day one. */
function exampleClaims(): Claim[] {
  return SAMPLES.flatMap((sm) => { const R = readApex(sm.code);
    return R.facts.filter((f) => f.kind !== "methods" && f.kind !== "class").map((f, i) => ({ id: `ex-${sm.id}-${i}`, at: "", lang: R.lang, claim: f.text, check: "ok", names: f.names, lines: f.lines, code: snippet(sm.code, f.lines), refs: refsFor(f.text, R.lang_id), src: "example" as const })); });
}
/** The hub's own check, run on whatever proof lines are shown: do the claim's names appear in them? */
function hubVerdict(c: Claim, code: { n: number; t: string }[]): "backs" | "doesnt" {
  const text = code.map((x) => x.t).join("\n").toLowerCase();
  const ns = c.names.map((n) => String(n).split(".").pop()!.toLowerCase()).filter((n) => n.length > 1);
  if (!ns.length) { const words = (c.claim.match(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g) ?? []).filter((w) => /[A-Z_]|__/.test(w)).map((w) => w.toLowerCase()); return words.some((w) => text.includes(w)) ? "backs" : "doesnt"; }
  return ns.some((n) => text.includes(n)) ? "backs" : "doesnt";
}
const SPOTS = new Map<string, { decoy: boolean; hub: "backs" | "doesnt"; claim: string; at: number }>();

// ------------------------------------------------------------------ routes
type Reg = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
const MAX = 400_000;
export function registerCirro(r: Reg) {
  startRefChecks();
  r.get("/api/cirro/refs", () => ({ links: refStatus() }));
  r.get("/api/cirro/examples", () => SAMPLES.filter((s) => s.example).map((s) => ({ id: s.id, title: s.title, code: s.code, requirement: s.requirement ?? "" })));
  r.post("/api/cirro/read", (c, b) => {
    const code = String(b?.code ?? ""); if (!code.trim()) return c.json({ error: "Paste some Apex first." }, 400);
    if (code.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    const R = readApex(code), { hidden } = redact(code);
    return { kind: R.lang, req_points: requirementPoints(String(b?.requirement ?? "")).length, lines: R.lines, chars: R.chars, tokens: R.tokens, parts: chunks(code).length, facts: R.facts, methods: R.methods.length, hidden };
  });
  r.post("/api/cirro/summarise", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some Apex first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    const { code, hidden } = redact(raw);
    const R = readApex(code), lines = code.split("\n");
    const s = await summarise(code, null);
    if (!s.stmts.length) {
      const why = s.parts.find((p: any) => p.error)?.error ?? "no answer";
      return { offline: true, lang: R.lang, reason: /402/.test(why) ? "no_credit" : /No AI key/.test(why) ? "no_key" : "unavailable", error: why, facts: R.facts, lines: R.lines, hidden,
        parts: s.parts, read: 0 };
    }
    let stmts = s.stmts.map((st) => checkStmt(st, R, lines));
    let second: any = null;
    if (b?.second !== false) {
      try { const so = await secondOpinion(code, stmts, b?.second_model || "google/gemma-4-31b-it:free"); second = { model: so.model };
        for (const ch of so.checks) { const st = stmts[Number(ch?.i)]; if (st && ["correct", "wrong", "unclear"].includes(ch?.verdict)) { st.second = ch.verdict; st.second_why = String(ch.why ?? "").slice(0, 200); } } }
      catch (e: any) { second = { error: String(e.message ?? e).slice(0, 120) }; }
    }
    const missed = leftOut(R.facts, stmts);
    return { offline: false, lang: R.lang, model: s.model, via: s.via, cost: +s.cost.toFixed(5), lines: R.lines, read: s.read, parts: s.parts, statements: stmts, facts: R.facts, left_out: missed, second, hidden };
  });
  // a customer's requirement file → plain text (stays on the hub; nothing is sent anywhere here)
  r.post("/api/cirro/extract", (c, b) => {
    const name = String(b?.name ?? "").slice(0, 200), data = typeof b?.data === "string" ? Buffer.from(b.data, "base64") : null;
    if (!data || !data.length) return c.json({ error: "No file received." }, 400);
    if (data.length > 8_000_000) return c.json({ error: "That file is over 8 MB." }, 400);
    try { const r = extractText(name, data); return { ...r, text: r.text.slice(0, 20_000), points: requirementPoints(r.text).length, cut: r.text.length > 20_000 }; }
    catch (e: any) { return c.json({ error: String(e.message ?? e).slice(0, 200) }, 400); }
  });
  r.post("/api/cirro/guess-req", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some code first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    // requirement writing always uses the dedicated model (or the person's own Gemini key)
    return guessRequirement(redact(raw).code, chatTarget("").via === "gemini" ? null : GUESS_MODEL);
  });
  // the code's logic as an interactive Archify diagram (decisions, yes / no paths, what it sets, saves and sends)
  r.post("/api/cirro/flow", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some code first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    const code = redact(raw).code, R = readApex(code), evs = logicEvents(code, R.lang_id, R.facts as any);
    const d = toDiagram(evs, String(b?.title ?? "Logic map").slice(0, 70) || "Logic map");
    const out = await renderLogicMap(d.doc, d.type);
    if (!out.html) return c.json({ error: `The map couldn't be drawn: ${out.error}` }, 500);
    return { html: out.html, type: d.type, steps: evs.length, checks: evs.filter((e) => e.kind === "check").length };
  });
  // dig mode: a code-backed overview, and one page per function to dig into (Archify drill-downs)
  const DIGS = () => join(DATA, "cirro_digs");
  r.post("/api/cirro/dig", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some code first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    sweepDigs(DIGS());
    const code = redact(raw).code, R = readApex(code) as any, id = randomBytes(8).toString("hex");
    try { const out = await buildDig(code, R, join(DIGS(), id), String(b?.title ?? "").slice(0, 60) || "The script");
      if (!out.pages.includes("overview")) return c.json({ error: `Archify couldn't draw it: ${out.dropped.join("; ").slice(0, 200)}` }, 500);
      return { id, ...out, url: `/api/cirro/dig/${id}/overview.html` }; }
    catch (e: any) { return c.json({ error: String(e?.message ?? e).slice(0, 200) }, 500); }
  });
  getPrefix("/api/cirro/dig/", (c) => {
    const m = /^\/api\/cirro\/dig\/([a-f0-9]{16})\/([a-z0-9-]{1,60}\.html)$/.exec(c.req.path);
    const f = m ? join(DIGS(), m[1]!, m[2]!) : null;
    if (!f || !fileExists(f)) return c.text("Not found", 404);
    return new Response(readF(f), { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "frame-ancestors 'self'" } });
  });
  r.post("/api/cirro/explain", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some code first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    const { code, hidden } = redact(raw);
    const model = b?.model === "gemini" ? null : findReasoner(String(b?.model ?? ""))?.id ?? null;
    return { ...(await explainCode(code, model)), hidden };
  });
  // ---------- human vs AI: a person's own call per requirement point, next to the AI's, and later who was right
  const HVA = () => join(DATA, "cirro_hva.json");
  const ST = ["met", "partial", "missing", "conflict"];
  r.get("/api/cirro/hva", (c) => {
    const rows = readJsonSemi<any[]>(HVA(), []);
    const pts = rows.flatMap((r) => r.points.map((p: any) => ({ ...p, by: r.by, at: r.at })));
    const agree = pts.filter((p) => p.human === p.ai).length, judged = pts.filter((p) => p.right);
    const won = (k: string) => judged.filter((p) => p.right === k || p.right === "both").length;
    return { rows: rows.slice(0, 30).map((r) => ({ id: r.id, at: r.at, by: r.by, title: r.title, model: r.model, points: r.points })),
      stats: { checks: rows.length, points: pts.length, agree, agree_pct: pts.length ? Math.round((agree / pts.length) * 100) : 0,
        disagree: pts.length - agree, judged: judged.length, ai_right: won("ai"), human_right: won("human"), neither: judged.filter((p) => p.right === "neither").length,
        // where both agreed and the AI's point had proof in the code, count it as right for both
        ai_proof_pct: pts.length ? Math.round((pts.filter((p) => p.proof).length / pts.length) * 100) : 0 } };
  });
  r.post("/api/cirro/hva", (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const pts = (Array.isArray(b?.points) ? b.points : []).slice(0, 25).map((p: any) => ({ point: String(p?.point ?? "").slice(0, 300),
      human: ST.includes(p?.human) ? p.human : null, note: String(p?.note ?? "").slice(0, 300) || null, ai: ST.includes(p?.ai) ? p.ai : null, proof: !!p?.proof, right: p?.human === p?.ai ? "both" : null,
      // the AI's proof, kept with the comparison so it can be shown later even without the code
      ai_text: String(p?.ai_text ?? "").slice(0, 500) || null, lines: Array.isArray(p?.lines) ? p.lines.slice(0, 2).map(Number) : null, names: Array.isArray(p?.names) ? p.names.slice(0, 6).map(String) : [],
      code: Array.isArray(p?.code) ? p.code.slice(0, 8).map((x: any) => ({ n: Number(x?.n) || 0, t: String(x?.t ?? "").slice(0, 300) })) : [],
      refs: Array.isArray(p?.refs) ? p.refs.slice(0, 4).filter((r: any) => /^https:\/\//.test(String(r?.url))).map((r: any) => ({ title: String(r.title).slice(0, 140), url: String(r.url).slice(0, 300), source: String(r.source ?? "").slice(0, 80), type: r.type === "video" ? "video" : "doc", thumb: typeof r.thumb === "string" && /^https:\/\/i\.ytimg\.com\//.test(r.thumb) ? r.thumb : undefined })) : [] }));
    if (!pts.length || pts.some((p: any) => !p.human)) return c.json({ error: "Give your own answer for every point first." }, 400);
    const row = { id: randomBytes(6).toString("hex"), at: new Date().toISOString(), by: w.user.name, title: String(b?.title ?? "").slice(0, 100) || "Untitled", model: String(b?.model ?? "").slice(0, 80), points: pts };
    const all = readJsonSemi<any[]>(HVA(), []); all.unshift(row); writeJsonPy(HVA(), all.slice(0, 1000));
    return { ok: true, row };
  });
  r.post("/api/cirro/hva/judge", (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const all = readJsonSemi<any[]>(HVA(), []), row = all.find((r) => r.id === b?.id), p = row?.points?.[Number(b?.i)];
    if (!p) return c.json({ error: "Not found." }, 404);
    if (!["ai", "human", "both", "neither"].includes(b?.right)) return c.json({ error: "Pick who was right." }, 400);
    p.right = b.right; p.judged_by = w.user.name; writeJsonPy(HVA(), all); return { ok: true };
  });
  // reasoning models: live from the market, with benchmark scores when we have them
  r.get("/api/cirro/reasoners", () => {
    const t = chatTarget(""), live = liveReasoners(), rb = readJsonSemi<any>(RBENCH(), {}).runs ?? {};
    const scored = Object.entries<any>(rb).filter(([, v]) => v.ok).sort((a, b) => b[1].accuracy - a[1].accuracy || b[1].proof - a[1].proof);
    const best = scored[0]?.[0] ?? null, bestFree = scored.find(([id]) => live.models.find((m) => m.id === id)?.free)?.[0] ?? null;
    const gem = t.via === "gemini" ? [{ id: "gemini", label: `Gemini, your Google key (${t.model})`, free: true, tier: "yours", per_check: 0, context: 0 }] : [];
    const models = [...gem, ...live.models.map((m) => ({ ...m, score: rb[m.id]?.ok ? { accuracy: rb[m.id].accuracy, proof: rb[m.id].proof } : null, best: m.id === best }))];
    return { models, updated: live.updated, best, default: gem[0]?.id ?? bestFree ?? live.models.find((m) => m.free)?.id ?? ADVISOR_MODEL };
  });
  r.post("/api/cirro/reason", async (c, b) => {
    const raw = String(b?.code ?? ""); if (!raw.trim()) return c.json({ error: "Paste some code first." }, 400);
    if (raw.length > MAX) return c.json({ error: "That's over 400,000 characters. Split it into files." }, 400);
    const model = b?.model === "gemini" ? null : findReasoner(String(b?.model ?? ""))?.id ?? (liveReasoners().models.find((m) => m.free)?.id ?? ADVISOR_MODEL);
    const { code } = redact(raw), req = redact(String(b?.requirement ?? "").slice(0, 8000)).code;
    const stmts: Stmt[] = (Array.isArray(b?.statements) ? b.statements : []).slice(0, 60).map((x: any) => ({ text: String(x?.text ?? "").slice(0, 400),
      lines: Array.isArray(x?.lines) ? [Number(x.lines[0]), Number(x.lines[1])] as [number, number] : null, names: [], check: String(x?.check ?? "ok") }));
    try { return await reasonDeep(code, stmts, model, req); }
    catch (e: any) { return c.json({ error: String(e.message ?? e).slice(0, 200), status: e.status ?? null }, e.status === 402 ? 402 : 502); }
  });
  r.post("/api/cirro/verify", async (c, b) => {
    const claim = String(b?.claim ?? "").slice(0, 4000), proof = String(b?.proof ?? "").slice(0, 20000), script = String(b?.code ?? "").slice(0, MAX) || null;
    if (!claim.trim() || !proof.trim()) return c.json({ error: "Give the claim and its proof." }, 400);
    return verifyProof(claim, proof, script ? redact(script).code : null);
  });
  r.get("/api/cirro/spot", () => {
    const kept = readJsonSemi<Claim[]>(CLAIMS(), []).filter((c) => c.code?.length), ex = exampleClaims();
    const pool = kept.length >= 8 ? [...kept, ...ex.slice(0, 10)] : [...kept, ...ex];
    const pick = pool[Math.floor(Math.random() * pool.length)]!;
    // about one in three is a planted fake: the claim shown with another claim's lines
    let decoy = false, code = pick.code, lines = pick.lines, refs = pick.refs ?? [];
    if (Math.random() < 0.34) {
      const others = pool.filter((o) => o.id !== pick.id && hubVerdict(pick, o.code) === "doesnt" && o.code.length);
      const o = others[Math.floor(Math.random() * others.length)];
      if (o) { decoy = true; code = o.code; lines = o.lines; refs = []; }
    }
    const token = randomBytes(8).toString("hex"), hub = hubVerdict(pick, code);
    SPOTS.set(token, { decoy, hub, claim: pick.claim, at: Date.now() });
    for (const [k, v] of SPOTS) if (Date.now() - v.at > 3600_000) SPOTS.delete(k);
    return { token, claim: pick.claim, status: pick.status ?? null, lang: pick.lang, lines, code, refs, names: pick.names, from: pick.src === "example" ? "a built-in example" : "a real check" };
  });
  r.post("/api/cirro/spot/answer", (c, b) => {
    const w = who(c); const s = SPOTS.get(String(b?.token ?? "")); if (!s) return c.json({ error: "That spot check expired. Take another one." }, 404);
    SPOTS.delete(String(b.token));
    const says = b?.says === "backs" ? "backs" : "doesnt", truth = s.decoy ? "doesnt" : "backs";
    const row = { at: new Date().toISOString(), by: w?.user.name ?? "", decoy: s.decoy, human: says, hub: s.hub, human_right: says === truth, hub_right: s.hub === truth };
    const all = readJsonSemi<any[]>(SPOT(), []); all.unshift(row); writeJsonPy(SPOT(), all.slice(0, 5000));
    return { ...row, truth };
  });
  r.get("/api/cirro/spot/stats", () => {
    const all = readJsonSemi<any[]>(SPOT(), []), real = all.filter((x) => !x.decoy), fake = all.filter((x) => x.decoy);
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
    return { total: all.length, real_held: pct(real.filter((x) => x.human === "backs").length, real.length), people_caught: pct(fake.filter((x) => x.human === "doesnt").length, fake.length),
      hub_caught: pct(fake.filter((x) => x.hub === "doesnt").length, fake.length), hub_right: pct(all.filter((x) => x.hub_right).length, all.length), people_right: pct(all.filter((x) => x.human_right).length, all.length), fakes: fake.length, reals: real.length };
  });
  r.get("/api/cirro/reason-bench", () => ({ results: readJsonSemi<any>(RBENCH(), {}).runs ?? {}, run: RRUN, samples: RSAMPLES().length, points: RSAMPLES().reduce((n, s) => n + s.expect!.length, 0), cap: PAID_CAP }));
  r.post("/api/admin/cirro/reason-bench/estimate", (c, b) => { const ms = (Array.isArray(b?.models) ? b.models.map(String) : []).filter((x: string) => findReasoner(x)); const e = estimateRun(ms); return { models: e, total: +e.reduce((n, x) => n + (x.cost ?? 0), 0).toFixed(3), cap: PAID_CAP }; });
  r.post("/api/admin/cirro/reason-bench/run", (c, b) => {
    if (RRUN.running) return c.json({ error: "A run is already going." }, 409);
    const ms: string[] = (Array.isArray(b?.models) ? b.models.map(String) : []).filter((x: string) => findReasoner(x)).slice(0, 12);
    if (!ms.length) return c.json({ error: "Pick at least one model from the list." }, 400);
    const e = estimateRun(ms);
    if (e.some((x) => !x.free && !(typeof x.cost === "number" && Number.isFinite(x.cost)))) return c.json({ error: "One of these models has no known price, so it can't be run safely." }, 400);
    const total = e.reduce((n, x) => n + (x.cost ?? 0), 0);
    if (e.some((x) => !x.free) && b?.confirm_paid !== true) return c.json({ error: `This run costs about $${total.toFixed(2)}. Confirm to go ahead.`, needs_confirm: true, total }, 402);
    if (total > PAID_CAP) return c.json({ error: `About $${total.toFixed(2)} is over the $${PAID_CAP} cap for one run. Pick fewer or cheaper models.` }, 400);
    void runReasonBench(ms); return { ok: true, models: ms, estimate: +total.toFixed(3) };
  });
  r.get("/api/cirro/bench", () => ({ results: readJsonSemi<any>(BENCH_FILE(), {}).runs ?? {}, free_models: freeModels(), samples: SAMPLES.map((s) => ({ id: s.id, title: s.title, lines: s.code.split("\n").length, facts: s.facts.length })), run: BENCH_RUN }));
  r.post("/api/admin/cirro/bench/run", (c, b) => {
    if (BENCH_RUN.running) return c.json({ error: "A run is already going." }, 409);
    const allowed = new Set(freeModels()), models = (Array.isArray(b?.models) ? b.models.map(String) : [...allowed].slice(0, 3)).filter((m: string) => allowed.has(m));
    if (!models.length) return c.json({ error: "Pick free models only (names ending in :free)." }, 400);
    void runBench(models); return { ok: true, models };
  });
}
