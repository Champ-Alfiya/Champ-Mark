/** Cirrologix: real outside proof for what the reasoning says (official docs, standards, real videos).
 *  Every link here was checked by hand on 14 Dec 2026, and the hub re-checks them on startup and daily:
 *  YouTube through its oEmbed service (answers only for videos that exist), pages with a plain GET.
 *  A link that comes back 404/410 or "video not found" is dropped. Salesforce's developer docs refuse
 *  automated checks (403), so those were confirmed through web search and are kept unless they return 404. */

export type Ref = { title: string; url: string; source: string; type: "doc" | "video"; thumb?: string; checked?: string };
type Entry = { id: string; match: RegExp; langs?: string[]; refs: Ref[] };

const yt = (id: string, title: string, channel: string): Ref => ({ title, url: `https://www.youtube.com/watch?v=${id}`, source: `YouTube · ${channel}`, type: "video", thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` });
const doc = (title: string, url: string, source: string): Ref => ({ title, url, source, type: "doc" });

const LIB: Entry[] = [
  { id: "loop", match: /inside (a|the) loop|in a loop|per row|per record|one (save|query) per|bulkif|governor|limits/i, langs: ["apex"], refs: [
    doc("Bulk Apex Triggers: keep queries and saves out of loops", "https://trailhead.salesforce.com/content/learn/modules/apex_triggers/apex_triggers_bulk", "Salesforce Trailhead"),
    doc("Apex Transactions and Governor Limits", "https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/apexcode/apex_limits_intro.htm", "Salesforce Apex Developer Guide"),
    doc("Running Apex within Governor Execution Limits", "https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/apexref/apex_limits_tips.htm", "Salesforce Apex Developer Guide") ] },
  { id: "sharing", match: /without sharing|sharing rules|records the user normally can't|sees? (all|every) records/i, langs: ["apex"], refs: [
    doc("Use the with sharing, without sharing, and inherited sharing keywords", "https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/api_rest/apex_classes_keywords_sharing.htm", "Salesforce Apex Developer Guide") ] },
  { id: "future", match: /@future|future method|runs later in the background|background job|asynchron/i, langs: ["apex"], refs: [
    doc("Future Methods", "https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/apex/apex_invoking_future_methods.htm", "Salesforce Apex Developer Guide"),
    doc("Use Future Methods (Asynchronous Apex)", "https://trailhead.salesforce.com/content/learn/modules/asynchronous_apex/async_apex_future_methods", "Salesforce Trailhead") ] },
  { id: "sqli", match: /sql injection|injection|gluing in values|built by gluing|glued|string concatenat/i, refs: [
    yt("ciNHn38EyRc", "Running an SQL Injection Attack", "Computerphile"),
    doc("SQL Injection", "https://owasp.org/www-community/attacks/SQL_Injection", "OWASP"),
    doc("SQL Injection Prevention Cheat Sheet", "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", "OWASP") ] },
  { id: "sqlite", match: /sqlite|sqlite3_exec|prepared statement/i, langs: ["c", "cpp"], refs: [
    doc("sqlite3_prepare: compile SQL safely with parameters", "https://www.sqlite.org/c3ref/prepare.html", "SQLite"),
    doc("sqlite3_exec: one-step query interface", "https://www.sqlite.org/c3ref/exec.html", "SQLite") ] },
  { id: "bof", match: /overflow|strcpy|strcat|sprintf|doesn't check the size|buffer/i, langs: ["c", "cpp"], refs: [
    yt("1S0aBV-Waeo", "Running a Buffer Overflow Attack", "Computerphile"),
    doc("CWE-120: Buffer Copy without Checking Size of Input", "https://cwe.mitre.org/data/definitions/120.html", "MITRE CWE") ] },
  { id: "gets", match: /\bgets\(\)|gets\b.*overflow/i, langs: ["c", "cpp"], refs: [
    doc("CWE-242: Use of Inherently Dangerous Function (gets)", "https://cwe.mitre.org/data/definitions/242.html", "MITRE CWE") ] },
  { id: "leak", match: /memory leak|given back 0|never freed|not freed|leak/i, langs: ["c", "cpp"], refs: [
    doc("CWE-401: Missing Release of Memory (memory leak)", "https://cwe.mitre.org/data/definitions/401.html", "MITRE CWE") ] },
  { id: "errors", match: /ignored|silently|swallow|caught and|failures won't show|empty catch|except.*pass/i, refs: [
    doc("CWE-390: Error Detected Without Action", "https://cwe.mitre.org/data/definitions/390.html", "MITRE CWE") ] },
  { id: "pyerrors", match: /ignored|silently|swallow|except/i, langs: ["python"], refs: [
    doc("Errors and Exceptions", "https://docs.python.org/3/tutorial/errors.html", "Python documentation") ] },
  { id: "cmd", match: /runs another program|runs a command|system\(|shell command|os\.system|subprocess|exec\(/i, refs: [
    doc("CWE-78: OS Command Injection", "https://cwe.mitre.org/data/definitions/78.html", "MITRE CWE") ] },
  { id: "cdelete", match: /deletes? (the )?(input |original )?files?|remove\(|unlink|deleted/i, langs: ["c", "cpp"], refs: [
    doc("remove: deletes a file", "https://en.cppreference.com/w/c/io/remove", "cppreference") ] },
  { id: "pydelete", match: /deletes? (the )?(input |original )?files?|os\.remove|unlink|rmtree|deleted/i, langs: ["python"], refs: [
    doc("os: files and directories (os.remove)", "https://docs.python.org/3/library/os.html", "Python documentation") ] },
  { id: "pyhttp", match: /network|web service|requests\.|http|timeout|api/i, langs: ["python"], refs: [
    doc("Requests quickstart: errors and timeouts", "https://requests.readthedocs.io/en/latest/user/quickstart/", "Requests documentation") ] },
];

// ---------- live checking
const STATUS = new Map<string, { ok: boolean; at: string }>();
async function checkOne(r: Ref): Promise<boolean> {
  try {
    if (r.type === "video") {
      const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(r.url)}&format=json`, { signal: AbortSignal.timeout(15000) });
      return res.ok;   // 404 / 401 = removed or private
    }
    const res = await fetch(r.url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (link check)" } });
    return !(res.status === 404 || res.status === 410);   // 403 = the site blocks robots, not a dead page
  } catch { return true; }   // network trouble here isn't proof the page is gone
}
export async function checkRefs() {
  const all = [...new Map(LIB.flatMap((e) => e.refs).map((r) => [r.url, r])).values()];
  for (const r of all) STATUS.set(r.url, { ok: await checkOne(r), at: new Date().toISOString() });
}
let started = false;
export function startRefChecks() {
  if (started) return; started = true;
  setTimeout(() => void checkRefs().catch(() => {}), 5_000);
  setInterval(() => void checkRefs().catch(() => {}), 24 * 3600_000).unref?.();
}

/** Real outside sources for one claim, live links only. */
export function refsFor(text: string, lang: string): Ref[] {
  const out: Ref[] = [], seen = new Set<string>();
  for (const e of LIB) {
    if (e.langs && !e.langs.includes(lang)) continue;
    if (!e.match.test(text)) continue;
    for (const r of e.refs) {
      const st = STATUS.get(r.url);
      if (st && !st.ok) continue;
      if (seen.has(r.url)) continue; seen.add(r.url);
      out.push({ ...r, checked: st?.at ?? "2026-12-14T00:00:00Z" });
    }
  }
  return out.slice(0, 4);
}
export const refStatus = () => [...STATUS.entries()].map(([url, s]) => ({ url, ...s }));
