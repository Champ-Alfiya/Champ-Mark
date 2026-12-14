/** Cirrologix "Check a proof": someone brings a claim and its proof (code lines and/or links); the hub checks
 *  whether the proof is real and whether it actually supports the claim. The script is optional.
 *  Links: YouTube through its oEmbed service (real title + channel); other pages with a GET, public addresses only. */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const STOP = new Set("the a an and or of to in on for is are was were be it this that with by as at from into if then else when only all any each its their there here not no yes do does did has have had can will would should could may might must which who what how why also more most less very than so such these those them they he she we you i our your".split(" "));
const keyWords = (t: string) => [...new Set((t.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).filter((w) => !STOP.has(w)))];
const idents = (t: string) => [...new Set([...(t.match(/`([^`]{2,60})`/g) ?? []).map((x) => x.slice(1, -1)), ...(t.match(/\b\w+__[cr]\b|\b[A-Za-z_]\w*\.[A-Za-z_]\w*\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b|\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b/g) ?? [])])];

/** Only public internet addresses: never localhost or private networks. */
async function publicUrl(u: string): Promise<URL> {
  const url = new URL(u);
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http and https links can be checked.");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(url.hostname)) throw new Error("Internal addresses can't be checked.");
  const ips = isIP(url.hostname) ? [url.hostname] : (await lookup(url.hostname, { all: true })).map((r) => r.address);
  const bad = (ip: string) => /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || /^(::1|fc|fd|fe80:|::ffff:(127|10|192\.168)\.)/i.test(ip);
  if (!ips.length || ips.some(bad)) throw new Error("That address points to a private network, so it can't be checked.");
  return url;
}

export type LinkCheck = { url: string; kind: "video" | "page"; real: "yes" | "no" | "blocked" | "error"; title: string | null; source: string | null; matches: string[]; note: string };
async function checkLink(u: string, claimWords: string[]): Promise<LinkCheck> {
  const base = { url: u, title: null as string | null, source: null as string | null, matches: [] as string[] };
  try {
    const url = await publicUrl(u);
    const yt = /(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(url.hostname);
    if (yt) {
      const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(u)}&format=json`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return { ...base, kind: "video", real: "no", note: r.status === 401 ? "This video is private." : "YouTube says this video doesn't exist (or was removed)." };
      const d: any = await r.json();
      const matches = claimWords.filter((w) => `${d.title} ${d.author_name}`.toLowerCase().includes(w));
      return { ...base, kind: "video", real: "yes", title: String(d.title ?? ""), source: `YouTube · ${d.author_name ?? ""}`, matches, note: "YouTube confirms this video exists." };
    }
    let cur = url, r: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {   // follow redirects ourselves so each hop is checked too
      r = await fetch(cur, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (proof check)", Accept: "text/html,*/*" } });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { cur = await publicUrl(new URL(r.headers.get("location")!, cur).toString()); continue; }
      break;
    }
    if (!r) throw new Error("no answer");
    if (r.status === 404 || r.status === 410) return { ...base, kind: "page", real: "no", note: `The site says this page doesn't exist (${r.status}).` };
    if (r.status === 401 || r.status === 403 || r.status === 429) return { ...base, kind: "page", real: "blocked", source: cur.hostname, note: `${cur.hostname} blocks automatic checks (${r.status}), so open it yourself to confirm.` };
    if (!r.ok) return { ...base, kind: "page", real: "error", source: cur.hostname, note: `The site answered ${r.status}.` };
    const reader = r.body?.getReader(); let html = "", got = 0;
    if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; html += new TextDecoder().decode(value); if (got > 400_000) { await reader.cancel(); break; } }
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null;
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").toLowerCase();
    const matches = claimWords.filter((w) => text.includes(w));
    return { ...base, kind: "page", real: "yes", title, source: cur.hostname, matches, note: "The page exists." };
  } catch (e: any) {
    return { ...base, kind: /youtu/.test(u) ? "video" : "page", real: "error", note: String(e?.message ?? e).slice(0, 160) };
  }
}

export type CodeCheck = { lines: { n: number | null; text: string; found: "same_line" | "other_line" | "not_found" | "no_script"; at: number | null }[]; names: string[]; named_in_proof: string[]; missing_in_proof: string[] };
function checkCode(proof: string, claim: string, script: string | null): CodeCheck | null {
  const rows = proof.split("\n").map((l) => l.replace(/\r/g, "")).filter((l) => l.trim() && !/https?:\/\//.test(l));
  if (!rows.length) return null;
  const parsed = rows.map((l) => { const m = /^\s*(\d{1,6})\s*[|:.)\]]?\s(.*)$/.exec(l); return m ? { n: Number(m[1]), text: m[2]! } : { n: null, text: l }; });
  const src = script ? script.split("\n").map((l) => l.trim()) : null;
  const lines = parsed.map((p) => {
    const t = p.text.trim(); if (!src) return { ...p, found: "no_script" as const, at: null };
    if (p.n && src[p.n - 1] === t) return { ...p, found: "same_line" as const, at: p.n };
    const idx = src.findIndex((x) => x === t && t.length > 0);
    return { ...p, found: idx >= 0 ? ("other_line" as const) : ("not_found" as const), at: idx >= 0 ? idx + 1 : null };
  });
  const code = parsed.map((p) => p.text).join("\n").toLowerCase();
  const names = idents(claim);
  return { lines, names, named_in_proof: names.filter((n) => code.includes(n.split(".").pop()!.toLowerCase())), missing_in_proof: names.filter((n) => !code.includes(n.split(".").pop()!.toLowerCase())) };
}

export async function verifyProof(claim: string, proof: string, script: string | null) {
  const urls = [...new Set(proof.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [])].slice(0, 6);
  const words = keyWords(claim).slice(0, 25);
  const links = await Promise.all(urls.map((u) => checkLink(u, words)));
  const code = checkCode(proof, claim, script);
  // one plain verdict
  const parts: ("ok" | "weak" | "bad")[] = [];
  for (const l of links) parts.push(l.real === "no" ? "bad" : l.real === "yes" ? (l.matches.length >= Math.min(2, words.length) ? "ok" : "weak") : "weak");
  if (code) {
    const lineBad = code.lines.some((x) => x.found === "not_found"), lineMoved = code.lines.some((x) => x.found === "other_line");
    const nameOk = !code.names.length || code.named_in_proof.length > 0;
    parts.push(lineBad ? "bad" : !nameOk ? "weak" : lineMoved ? "weak" : "ok");
  }
  const verdict = !parts.length ? "nothing" : parts.includes("bad") ? "fake" : parts.includes("weak") ? "unclear" : "real";
  return { verdict, links, code, words };
}
