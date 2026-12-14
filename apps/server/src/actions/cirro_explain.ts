/** Cirrologix step 2: explain every line of the code in plain English, so nobody needs to know the language.
 *  Rules explain each line on their own (always complete, can't make things up); an AI, when available, writes
 *  better sentences for groups of lines. Any line the AI skips is filled in by the rules, so coverage is always 100%. */
import type { Fact } from "./cirro_lang";

export type Group = { lines: [number, number]; says: string; source: "ai" | "rules"; names: string[]; kind?: string; check?: string; why?: string };

export const words = (cond: string) => cond.trim()
  .replace(/&&/g, " and ").replace(/\|\|/g, " or ").replace(/===?/g, " is ").replace(/!==?/g, " is not ")
  .replace(/>=/g, " is at least ").replace(/<=/g, " is at most ").replace(/(?<![-=])>(?!=)/g, " is more than ").replace(/(?<!<)<(?![=<])/g, " is less than ")
  .replace(/!\s*(\w)/g, "not $1").replace(/\bNULL\b|\bnull\b|\bNone\b/g, "empty").replace(/\s+/g, " ").trim().slice(0, 90);
const short = (s: string, n = 60) => { const t = s.trim().replace(/\s+/g, " "); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

/** One plain-English sentence for one line, or null for lines that carry no meaning ({, }, blank). */
export function explainLine(line: string, lang: string, facts: Fact[], n: number): { says: string; kind: string } | null {
  const hashComment = ["python", "shell", "php"].includes(lang);
  const full = line.trim();
  // ignore a trailing comment when explaining the code part of a line
  const t = /^(\/\/|\/\*|\*|#|--)/.test(full) ? full : full.replace(/\s*\/\*.*?\*\/\s*$/, "").replace(/\s+\/\/.*$/, "").replace(hashComment ? /\s+#.*$/ : /$^/, "").trim();
  const onLine = facts.filter((f) => f.lines[0] === n && !["methods"].includes(f.kind));
  if (onLine.length) { const f = onLine.find((x) => x.kind !== "risk") ?? onLine[0]!; return { says: f.text.replace(/\.$/, ""), kind: f.kind === "risk" ? "risk" : f.kind }; }
  if (!t || /^[{}()\[\];,]+$/.test(t) || /^(end|fi|done|esac|\*\/)$/.test(t)) return null;
  let m: RegExpExecArray | null;
  if ((m = (hashComment ? /^(?:\/\/+|#(?!!)|--|\/\*+|\*)\s*(.*?)\s*(?:\*\/)?$/ : /^(?:\/\/+|--|\/\*+|\*)\s*(.*?)\s*(?:\*\/)?$/).exec(t))) return m[1] ? { says: `Note from the developer: "${short(m[1], 80)}"`, kind: "note" } : null;
  if ((m = /^#include\s*[<"]([^>"]+)[>"]/.exec(t))) return { says: `Uses the ${m[1]} library`, kind: "setup" };
  if ((m = /^(?:import|from)\s+([\w.]+)/.exec(t))) return { says: `Uses the ${m[1]} library`, kind: "setup" };
  if ((m = /^#define\s+(\w+)\s+(.*)$/.exec(t))) return { says: `Sets the fixed value ${m[1]} to ${short(m[2]!, 30)}`, kind: "setup" };
  if ((m = /^(?:typedef\s+)?struct\b|^(?:public|private|global)?\s*(?:class|interface|enum)\s+(\w+)/.exec(t))) return { says: m[1] ? `Starts the ${m[1]} definition` : "Defines a record with these fields", kind: "def" };
  if ((m = /^(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)/.exec(t)) || (m = /^(?:[\w*&<>\[\],:]+\s+)+\**(\w+)\s*\(([^;]*)\)\s*(?:const\s*)?\{?\s*$/.exec(t)) || (m = /function\s+(\w+)\s*\(([^)]*)\)/.exec(t))) {
    if (!/^(if|for|while|switch|catch|return)$/.test(m[1]!)) {
      let ps = m[2]!; while (/<[^<>]*>/.test(ps)) ps = ps.replace(/<[^<>]*>/g, "");
      const names = ps.split(",").map((x) => /(\w+)\s*(?:\[\])?\s*(?:=.*)?$/.exec(x.trim())?.[1]).filter((x): x is string => !!x && x !== "self" && x !== "void");
      return { says: `Starts the step "${m[1]}"${names.length ? `, which takes ${names.join(", ")}` : ""}`, kind: "def" };
    }
  }
  if ((m = /^}?\s*else\s+if\s*\((.*)\)\s*[{:]?$/.exec(t)) || (m = /^elif\s+(.*):$/.exec(t))) return { says: `Otherwise, if ${words(m[1]!)}`, kind: "if" };
  if (/^}?\s*else\s*[{:]?\s*$/.test(t)) return { says: "Otherwise", kind: "if" };
  if ((m = /^if\s*\((.*)\)\s*(.*)$/.exec(t)) || (m = /^if\s+(.*):\s*(.*)$/.exec(t))) {
    const then = m[2]!.replace(/^\{/, "").trim();
    return { says: `If ${words(m[1]!)}${then && then !== "{" ? `, then ${/^continue;?$/.test(then) ? "skip to the next one" : /^return\b/.test(then) ? "stop here" : short(then, 40)}` : ""}`, kind: "if" };
  }
  if ((m = /^for\s*\(\s*(?:[\w<>.]+\s+)?(\w+)\s*:\s*([^)]+)\)/.exec(t)) || (m = /^for\s+(\w+)\s+in\s+(.*):$/.exec(t)) || (m = /^for\s*\(\s*(?:const|let|var)\s+(\w+)\s+of\s+([^)]+)\)/.exec(t))) return { says: `Goes through each ${m[1]} in ${short(m[2]!, 40)}`, kind: "loop" };
  if (/^for\s*\(/.test(t)) return { says: "Repeats the next part a number of times", kind: "loop" };
  if ((m = /^while\s*\((.*)\)\s*\{?$/.exec(t)) || (m = /^while\s+(.*):$/.exec(t))) return { says: `Keeps going while ${words(m[1]!)}`, kind: "loop" };
  if (/^try\s*[{:]?$/.test(t)) return { says: "Tries the next part, ready to catch errors", kind: "flow" };
  if (/^}?\s*(catch|except)\b/.test(t)) return { says: "If something goes wrong in the part above", kind: "flow" };
  if (/^(finally)\b/.test(t)) return { says: "Always does this at the end", kind: "flow" };
  if (/^(continue|next)\s*;?$/.test(t)) return { says: "Skips to the next one", kind: "flow" };
  if (/^break\s*;?$/.test(t)) return { says: "Stops the loop", kind: "flow" };
  if ((m = /^return\s*(.*?);?$/.exec(t))) return { says: m[1] ? `Gives back ${short(m[1], 50)}` : "Stops here", kind: "flow" };
  if ((m = /^(?:printf|print|puts|System\.debug|console\.log|echo|log\.\w+)\s*\(?\s*["'`f]*([^"'`]*)/.exec(t))) return { says: `Shows a message${m[1] ? `: "${short(m[1].replace(/%\w|\\n/g, "").trim(), 50)}"` : ""}`, kind: "output" };
  if ((m = /^}\s*(\w+)\s*;$/.exec(t))) return { says: `Calls this record type ${m[1]}`, kind: "def" };
  if ((m = /^(?:(?:const|static|unsigned|signed|struct)\s+)*[A-Za-z_][\w.]*(?:<[^>]*>)?\s+\**\s*(\w+)\s*(?:\[(\w*)\])?\s*;$/.exec(t)) && !/^(return|break|continue|delete|throw)$/.test(t.split(/\s/)[0]!))
    return { says: m[2] !== undefined ? `Makes room for ${m[1]}${m[2] ? ` (up to ${m[2]} characters)` : ""}` : `Prepares ${m[1]} for later`, kind: "set" };
  if ((m = /^(\w+)\s*(\+\+|--);?$/.exec(t)) || (m = /^(\w+)\s*([+-])=\s*1;?$/.exec(t))) return { says: `${m[2]!.startsWith("+") ? "Adds 1 to" : "Takes 1 from"} ${m[1]}`, kind: "set" };
  if ((m = /^(?:[\w<>,\[\].*]+\s+)?\**([\w.\[\]>-]+)\s*([+\-*/]?=)\s*(.+?);?$/.exec(t)) && !/==/.test(m[2]!)) {
    const rhs = m[3]!.trim(), what = /^new\s+([\w.]+)(?:<([^>]*)>)?/.exec(rhs);
    const thing = what ? (/^(List|Set|ArrayList|HashSet)$/.test(what[1]!) && what[2] ? `an empty list of ${what[2]}` : /^(Map|HashMap)$/.test(what[1]!) ? "an empty lookup table" : `a new ${what[1]}`) : "";
    return { says: what ? `Makes ${thing} called ${m[1]}` : m[2] === "=" ? `Sets ${m[1]} to ${short(rhs, 45)}` : `Updates ${m[1]} using ${short(rhs, 40)}`, kind: "set" };
  }
  if ((m = /^(?:await\s+)?([\w.>-]+)\s*\((.*)\)\s*;?$/.exec(t))) return { says: `Runs ${m[1]}${m[2]!.trim() ? ` with ${short(m[2]!, 40)}` : ""}`, kind: "call" };
  return { says: `Does: ${short(t, 60)}`, kind: "other" };
}

/** Rule-based explanation for every meaningful line. */
export function explainByRules(code: string, lang: string, facts: Fact[]): Group[] {
  const out: Group[] = [];
  code.split("\n").forEach((l, i) => { const e = explainLine(l, lang, facts, i + 1); if (e) out.push({ lines: [i + 1, i + 1], says: e.says, source: "rules", names: [], kind: e.kind }); });
  return out;
}

/** Lines that carry meaning (so coverage counts only those). */
export const meaningfulLines = (code: string, lang: string) => code.split("\n").map((l, i) => (explainLine(l, lang, [], i + 1) ? i + 1 : 0)).filter(Boolean);

export const EXPLAIN_PROMPT = (lang: string, part: string, a: number, b: number, n: number, total: number, facts: string) => `Explain this ${lang} code to someone who cannot read code. This is part ${n} of ${total} (lines ${a}-${b}); each line starts with its number.
Go through it IN ORDER and cover EVERY line that does something. Group lines that do one thing together (at most 6 lines per group).
For each group write one plain-English sentence (under 20 words, no jargon: say "checks", "saves", "deletes", "sends", not "instantiates" or "DML").
Facts found by a rule-based reader (certain, use them):
${facts}
Output only JSON: {"groups":[{"lines":[start,end],"says":"...","names":["exact identifiers from the code you mention"]}]}

${part}`;
