/** Cirrologix: language detection and a rule-based reader for code that isn't Apex
 *  (C/C++, Python, JavaScript/TypeScript, Java, C#, PHP, SQL, shell). Rules only: they can't make things up. */
export type Fact = { kind: string; text: string; lines: [number, number]; names: string[]; level?: "high" | "medium" | "low" };

export function detectLang(code: string): { id: string; label: string } {
  const t = code.slice(0, 60_000);
  if (/\btrigger\s+\w+\s+on\s+\w+\s*\(|\b\w+__c\b|\[\s*SELECT\b|\bwith\s+sharing\b|\bSystem\.debug\b|\bDatabase\.(insert|update|query)\b/i.test(t)) return { id: "apex", label: "Apex" };
  if (/<\?php/.test(t)) return { id: "php", label: "PHP" };
  if (/^\s*#include\s*[<"]/m.test(t)) return /\bstd::|\bcout\b|\bclass\s+\w+\s*[{:]|\bnamespace\b/.test(t) ? { id: "cpp", label: "C++" } : { id: "c", label: "C" };
  if (/^\s*using\s+System\b|\bnamespace\s+[\w.]+\s*\{/m.test(t)) return { id: "csharp", label: "C#" };
  if (/\bpublic\s+static\s+void\s+main\b|^\s*import\s+java\./m.test(t)) return { id: "java", label: "Java" };
  if (/^\s*(def|class)\s+\w+.*:\s*$|^\s*(import|from)\s+[\w.]+/m.test(t) && !/[;{]\s*$/m.test(t.split("\n").slice(0, 30).join("\n"))) return { id: "python", label: "Python" };
  if (/^#!.*\b(ba|z)?sh\b/m.test(t) || (/^\s*(echo|export|fi|done)\b/m.test(t) && !/[{};]\s*$/m.test(t))) return { id: "shell", label: "Shell" };
  if (/\b(const|let)\s+\w+\s*=|=>|\brequire\(|\bconsole\.log\b|\bexport\s+(default|function|const)\b/.test(t)) return /:\s*(string|number|boolean)\b|\binterface\s+\w+/.test(t) ? { id: "ts", label: "TypeScript" } : { id: "js", label: "JavaScript" };
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|MERGE)\b/im.test(t) && !/[{}]/.test(t)) return { id: "sql", label: "SQL" };
  return { id: "code", label: "Code" };
}

/** Blank out comments and string contents (same length, same line breaks). */
export function stripGeneric(code: string, lang: string): string {
  const hash = ["python", "shell", "php"].includes(lang), dash = lang === "sql";
  let out = "", i = 0;
  while (i < code.length) {
    const c = code[i]!, n = code[i + 1];
    if ((c === "/" && n === "/" && !hash) || (c === "#" && hash) || (c === "-" && n === "-" && dash)) { while (i < code.length && code[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && n === "*") { out += "  "; i += 2; while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; } out += "  "; i += 2; continue; }
    if (c === '"' || c === "'" || c === "`") { const q = c; out += q; i++; while (i < code.length && code[i] !== q && (q === "`" || code[i] !== "\n")) { if (code[i] === "\\") { out += " "; i++; } out += code[i] === "\n" ? "\n" : " "; i++; } out += q; i++; continue; }
    out += c; i++;
  }
  return out;
}

const KW = new Set("if for while switch return sizeof catch else do new delete typeof await yield elif with try except finally lambda print printf".split(" "));
type Rule = { re: RegExp; kind: string; text: (m: RegExpExecArray) => string; level?: Fact["level"]; inStrings?: boolean; langs?: string[] };
const RULES: Rule[] = [
  // where data comes from
  { re: /\b(scanf|gets|getchar|input|raw_input|readline|prompt)\s*\(|\b(fgets|getline)\s*\([^)]*\bstdin\b/, kind: "input", text: (m) => `Reads input typed by the user (${m[1] ?? m[2]}).` },
  { re: /\b(sys\.argv|argv\[|process\.argv|args\[)/, kind: "input", text: () => "Reads command-line arguments." },
  { re: /\b(getenv|os\.environ|process\.env|System\.getenv)\b/, kind: "input", text: () => "Reads settings from environment variables." },
  // files
  { re: /\b(fopen|open|File\.ReadAll\w*|fs\.(?:readFile\w*|createReadStream)|new\s+FileReader|Files\.read\w*|file_get_contents)\s*\(/, kind: "read", text: (m) => `Opens or reads a file (${m[1]}).` },
  { re: /\b(fwrite|fprintf|fputs|fs\.(?:writeFile\w*|appendFile\w*|createWriteStream)|Files\.write\w*|file_put_contents|File\.WriteAll\w*)\s*\(/, kind: "write", text: (m) => `Writes to a file (${m[1]}).` },
  // deleting
  { re: /\b(remove|unlink|os\.remove|os\.unlink|shutil\.rmtree|fs\.(?:unlink|rm|rmdir)\w*|File\.Delete|Files\.delete\w*)\s*\(/, kind: "delete", level: "medium", text: (m) => `Deletes files (${m[1]}).` },
  { re: /(^|\s)rm\s+-\w*[rf]/, kind: "delete", level: "high", text: () => "Deletes files with rm -rf." , langs: ["shell"] },
  { re: /\b(DELETE\s+FROM|DROP\s+TABLE|TRUNCATE\s+TABLE?)\s+[`"[]?(\w+)/i, kind: "delete", level: "high", inStrings: true, text: (m) => `Deletes database data: ${m[1]!.toUpperCase().replace(/\s+/g, " ")} ${m[2]}.` },
  // database
  { re: /\bSELECT\s+[\s\S]{1,200}?\bFROM\s+[`"[]?(\w+)/i, kind: "read", inStrings: true, text: (m) => `Reads from the database table ${m[1]}.` },
  { re: /\bINSERT\s+(?:INTO\s+)?[`"[]?(\w+)/i, kind: "write", inStrings: true, text: (m) => `Adds rows to the database table ${m[1]}.` },
  { re: /\bUPDATE\s+[`"[]?(\w+)[`"\]]?\s+SET\b/i, kind: "write", inStrings: true, text: (m) => `Changes rows in the database table ${m[1]}.` },
  // network and outside services
  { re: /\b(socket|connect|curl_easy_perform|requests\.(?:get|post|put|delete|patch)|fetch|axios(?:\.\w+)?|http\.request|urllib\.request\.urlopen|HttpClient|WebClient|urlopen)\s*\(/, kind: "callout", text: (m) => `Talks to another system over the network (${m[1]}).` },
  { re: /(?:^|[^\w])(curl|wget)\s/, kind: "callout", text: (m) => `Talks to another system over the network (${m[1]}).`, langs: ["shell"] },
  { re: /\b(smtplib|sendmail|nodemailer|mail)\s*[.(]/, kind: "email", text: () => "Sends email." },
  // running other programs
  { re: /\b(system|popen|exec[lv]?p?e?|subprocess\.\w+|os\.system|child_process|Runtime\.getRuntime\(\)\.exec|shell_exec|eval)\s*\(/, kind: "exec", level: "medium", text: (m) => `Runs another program or command (${m[1]}).` },
  // C memory safety
  { re: /\b(gets)\s*\(/, kind: "risk", level: "high", text: () => "gets() can overflow its buffer: any long input crashes the program or is a security hole.", langs: ["c", "cpp"] },
  { re: /\b(strcpy|strcat|sprintf)\s*\(/, kind: "risk", level: "medium", text: (m) => `${m[1]}() doesn't check the size: long data can overflow the buffer.`, langs: ["c", "cpp"] },
  // silent failures
  { re: /\bexcept\s*(Exception\s*)?:\s*(pass)?\s*$/, kind: "risk", level: "medium", text: () => "Errors are caught and ignored: failures won't show up anywhere.", langs: ["python"] },
  { re: /\bcatch\s*\([^)]*\)\s*\{\s*\}/, kind: "risk", level: "medium", text: () => "Errors are caught and ignored: failures won't show up anywhere." },
];

export function readGeneric(code: string, lang: string) {
  const s = stripGeneric(code, lang), lines = code.split("\n"), sl = s.split("\n"), N = lines.length;
  const facts: Fact[] = [], names = new Set<string>();
  for (const m of code.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) names.add(m[0].toLowerCase());
  for (const m of code.matchAll(/["'`]([^"'`\n]{1,120})["'`]/g)) names.add(m[1]!.toLowerCase());

  // which lines are inside a loop: braces for C-like languages, indentation for Python
  const inLoop = new Array<boolean>(N + 2).fill(false);
  if (lang === "python") {
    const stack: number[] = [];
    sl.forEach((t, i) => { if (!t.trim()) return; const ind = t.length - t.trimStart().length;
      while (stack.length && ind <= stack[stack.length - 1]!) stack.pop();
      if (stack.length) inLoop[i + 1] = true;
      if (/^\s*(for|while)\b.*:\s*$/.test(t)) stack.push(ind); });
  } else {
    let depth = 0, pending = false; const loops: number[] = [];
    sl.forEach((t, i) => {
      if (/\b(for|while|do|foreach)\b/.test(t)) pending = true;
      for (const ch of t) { if (ch === "{") { depth++; if (pending) { loops.push(depth); pending = false; } } else if (ch === "}") { if (loops.length && loops[loops.length - 1] === depth) loops.pop(); depth--; } }
      if (loops.length) inLoop[i + 1] = true;
      if (pending && /;\s*$/.test(t)) pending = false;
    });
  }

  // functions
  const fns: { name: string; line: number }[] = [];
  sl.forEach((t, i) => {
    let m = lang === "python" ? /^\s*(?:async\s+)?def\s+(\w+)/.exec(t)
      : lang === "shell" ? /^\s*(?:function\s+)?(\w+)\s*\(\)\s*\{?/.exec(t)
      : /^\s*(?:[\w*&<>\[\],:]+\s+)+\**&?(\w+)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$/.exec(t) ?? /\bfunction\s+(\w+)\s*\(|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>/.exec(t);
    const nm = m ? (m[1] ?? m[2]) : null;
    if (nm && !KW.has(nm)) fns.push({ name: nm, line: i + 1 });
  });
  if (fns.length) facts.push({ kind: "methods", text: `${fns.length} function${fns.length > 1 ? "s" : ""}: ${fns.slice(0, 12).map((f) => f.name).join(", ")}${fns.length > 12 ? "…" : ""}.`, lines: [fns[0]!.line, fns[fns.length - 1]!.line], names: fns.slice(0, 12).map((f) => f.name) });
  const main = fns.find((f) => f.name === "main") ?? (/__name__\s*==\s*["']__main__["']/.test(code) ? { name: "__main__", line: code.split("\n").findIndex((l) => /__name__\s*==/.test(l)) + 1 } : null);
  if (main) facts.push({ kind: "class", text: "Starts running from main.", lines: [main.line, main.line], names: ["main"] });

  // rules, line by line (string-based rules look at the original line, others at the stripped one)
  const seen = new Set<string>();
  lines.forEach((orig, i) => {
    for (const r of RULES) {
      if (r.langs && !r.langs.includes(lang)) continue;
      const m = r.re.exec(r.inStrings ? orig : sl[i]!); if (!m) continue;
      const text = r.text(m), key = r.kind === "input" ? text : text + "@" + (i + 1); if (seen.has(key)) continue; seen.add(key);
      const nm = (m[2] ?? m[1] ?? "").trim();
      facts.push({ kind: r.kind, text, lines: [i + 1, i + 1], names: nm ? [nm] : [], ...(r.level ? { level: r.level } : {}) });
      if (inLoop[i + 1] && ["read", "write", "callout", "delete"].includes(r.kind) && r.inStrings)
        facts.push({ kind: "risk", level: "medium", text: "A database call sits inside a loop: one round-trip per row, slow with lots of data.", lines: [i + 1, i + 1], names: nm ? [nm] : [] });
    }
    // SQL built by gluing text together → SQL injection
    if (/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(orig) && (/["']\s*\+\s*\w|\w\s*\+\s*["']|\bf["'][^"']*\{|%s|sprintf|\.format\(|\$\{/.test(orig)))
      facts.push({ kind: "risk", level: "high", text: "A database command is built by gluing in values: risk of SQL injection (bad data can run its own commands).", lines: [i + 1, i + 1], names: [] });
    for (const m of orig.matchAll(/https?:\/\/[^\s"'`)]+/g)) facts.push({ kind: "callout", text: `Uses the web address ${m[0]}.`, lines: [i + 1, i + 1], names: [m[0]] });
  });
  if (lang === "c" || lang === "cpp") {
    const allocs = (s.match(/\b(malloc|calloc|realloc)\s*\(/g) ?? []).length, frees = (s.match(/\bfree\s*\(/g) ?? []).length;
    if (allocs > frees) { const ln = sl.findIndex((t) => /\b(malloc|calloc|realloc)\s*\(/.test(t)) + 1; facts.push({ kind: "risk", level: "medium", text: `Memory is taken ${allocs} time${allocs > 1 ? "s" : ""} but given back ${frees} time${frees === 1 ? "" : "s"}: possible memory leak.`, lines: [ln, ln], names: ["malloc"] }); }
    const opens = (s.match(/\bfopen\s*\(/g) ?? []).length, closes = (s.match(/\bfclose\s*\(/g) ?? []).length;
    if (opens > closes) { const ln = sl.findIndex((t) => /\bfopen\s*\(/.test(t)) + 1; facts.push({ kind: "risk", level: "low", text: "A file is opened but not always closed.", lines: [ln, ln], names: ["fopen"] }); }
  }
  facts.sort((a, b) => a.lines[0] - b.lines[0]);
  return { kind: lang, lines: N, chars: code.length, tokens: Math.ceil(code.length / 3.6), methods: fns, facts, names };
}

/** Split a customer requirement into separate points (bullets, numbered lines, or sentences). */
export function requirementPoints(req: string): string[] {
  const t = req.trim(); if (!t) return [];
  const BUL = /^\s*(?:[-*•▪◦]|\d+[.)]|[a-z][.)])\s+/i;
  const raw = t.split(/\n+/).filter((x) => x.trim().length > 2);
  const bullets = raw.filter((x) => BUL.test(x));
  // a file with a bullet list: the bullets are the requirements (skip headings, greetings, signatures)
  const byLine = (bullets.length >= 2 ? bullets : raw).map((x) => x.replace(BUL, "").trim()).filter((x) => x.length > 2 && !/^(subject|from|to|hi|hello|dear|thanks|regards)\b/i.test(x));
  const pts = byLine.length > 1 ? byLine : t.split(/(?<=[.!?;])\s+(?=[A-Z])/).map((x) => x.trim()).filter((x) => x.length > 2);
  return pts.slice(0, 25).map((x) => x.slice(0, 400));
}
