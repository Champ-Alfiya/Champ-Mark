/** Cirrologix: pull the text out of a customer's requirement file (Word, PDF, email, text) with Node's own zlib.
 *  No outside libraries; scanned PDFs (pictures of text) can't be read this way and say so. */
import { inflateRawSync, inflateSync } from "node:zlib";

const ent = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
const tidy = (s: string) => s.normalize("NFKC").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** Read one file out of a .zip (Word files are zips) using its central directory. */
function unzipOne(buf: Buffer, want: string): Buffer | null {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  let p = buf.readUInt32LE(eocd + 16); const n = buf.readUInt16LE(eocd + 10);
  for (let k = 0; k < n && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    if (name === want) {
      const ln = buf.readUInt16LE(off + 26), lx = buf.readUInt16LE(off + 28), start = off + 30 + ln + lx, data = buf.subarray(start, start + csize);
      return method === 0 ? data : method === 8 ? inflateRawSync(data) : null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

function docx(buf: Buffer): string {
  const xml = unzipOne(buf, "word/document.xml"); if (!xml) throw new Error("This Word file couldn't be opened.");
  const s = xml.toString("utf8")
    .replace(/<w:tab\/>/g, "\t").replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, (m) => m + "•MARK•")   // list items get a bullet
    .replace(/<\/w:p>/g, "\n").replace(/<\/w:tc>/g, " | ").replace(/<\/w:tr>/g, "\n")
    .replace(/<[^>]+>/g, "").replace(/•MARK•/g, "- ");
  return tidy(ent(s).split("\n").map((l) => l.replace(/^(.*?)- /, (m, pre) => (pre.trim() ? m : "- "))).join("\n"));
}

/** Read text out of a PDF: decode each object, follow every font's ToUnicode map, then walk the page text operators. */
function pdf(buf: Buffer): string {
  const raw = buf.toString("latin1");
  type Obj = { dict: string; stream: Buffer | null };
  const objs = new Map<number, Obj>();
  for (const m of raw.matchAll(/(\d+)\s+\d+\s+obj\b([\s\S]*?)\bendobj/g)) {
    const body = m[2]!, si = body.search(/\bstream\r?\n/);
    let stream: Buffer | null = null, dict = body;
    if (si >= 0) {
      dict = body.slice(0, si);
      const start = m.index! + m[0].indexOf(m[2]!) + si + (/stream\r\n/.test(body.slice(si, si + 8)) ? 8 : 7);
      const end = raw.indexOf("endstream", start), bytes = buf.subarray(start, end > 0 ? end : start);
      if (/FlateDecode/.test(dict)) { for (const cut of [0, 1, 2]) { try { stream = inflateSync(bytes.subarray(0, bytes.length - cut)); break; } catch { /* try a shorter tail */ } } }
      else if (!/\/Filter/.test(dict)) stream = bytes;
    }
    objs.set(+m[1]!, { dict, stream });
  }
  // fonts: resource name → ToUnicode map (code bytes → text)
  type CMap = { len: number; map: Map<string, string> };
  const hexText = (h: string) => { let t = ""; for (let k = 0; k + 4 <= h.length; k += 4) t += String.fromCharCode(parseInt(h.slice(k, k + 4), 16)); return t; };
  const cmapOf = (n: number): CMap | null => {
    const st = objs.get(n)?.stream?.toString("latin1"); if (!st) return null;
    const map = new Map<string, string>(); let len = 1;
    for (const b of st.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const x of b[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) { len = x[1]!.length / 2; map.set(x[1]!.toLowerCase(), hexText(x[2]!)); }
    for (const b of st.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const x of b[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      len = x[1]!.length / 2; const a = parseInt(x[1]!, 16), z = parseInt(x[2]!, 16), w = x[1]!.length;
      const arr = x[5] ? [...x[5].matchAll(/<([0-9a-fA-F]+)>/g)].map((y) => y[1]!) : null;
      for (let c = a; c <= z && c - a < 5000; c++) {
        const key = c.toString(16).padStart(w, "0");
        if (arr) { if (arr[c - a]) map.set(key, hexText(arr[c - a]!)); }
        else { const base = parseInt(x[4]!, 16) + (c - a); map.set(key, String.fromCodePoint(base)); }
      }
    }
    return { len, map };
  };
  const fonts = new Map<string, CMap | null>();
  const fontObjCMap = (n: number) => { const d = objs.get(n)?.dict ?? ""; const tu = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(d); return tu ? cmapOf(+tu[1]!) : null; };
  const readFontDict = (d: string) => { for (const f of d.matchAll(/\/([\w.+-]+)\s+(\d+)\s+\d+\s+R/g)) if (!fonts.has(f[1]!)) fonts.set(f[1]!, fontObjCMap(+f[2]!)); };
  for (const o of objs.values()) {
    const inline = /\/Font\s*<<([\s\S]*?)>>/.exec(o.dict); if (inline) readFontDict(inline[1]!);
    const ref = /\/Font\s+(\d+)\s+\d+\s+R/.exec(o.dict); if (ref) readFontDict(objs.get(+ref[1]!)?.dict ?? "");
  }
  // page text
  const decodeLit = (str: string) => str.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e) => ({ n: "\n", r: "", t: "\t", b: "", f: "", "(": "(", ")": ")", "\\": "\\" } as any)[e] ?? String.fromCharCode(parseInt(e, 8)));
  const show = (bytesHex: string, cm: CMap | null | undefined) => {
    if (!cm || !cm.map.size) { let t = ""; for (let k = 0; k + 2 <= bytesHex.length; k += 2) t += String.fromCharCode(parseInt(bytesHex.slice(k, k + 2), 16)); return t; }
    let t = ""; const w = cm.len * 2; for (let k = 0; k + w <= bytesHex.length; k += w) t += cm.map.get(bytesHex.slice(k, k + w)) ?? ""; return t;
  };
  const litHex = (str: string) => Buffer.from(decodeLit(str), "latin1").toString("hex");
  const out: string[] = [];
  for (const o of objs.values()) {
    const st = o.stream?.toString("latin1"); if (!st || !/\bT[Jj]\b/.test(st) || /\bbeginbfchar|beginbfrange\b/.test(st)) continue;
    let cur: CMap | null | undefined = null, t = "";
    for (const m of st.matchAll(/\/([\w.+-]+)\s+[\d.]+\s+Tf|\[((?:\\.|[^\]\\])*)\]\s*TJ|\(((?:\\.|[^)\\])*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]*)>\s*Tj|\b(T\*|Td|TD|Tm|ET)\b/g)) {
      if (m[1]) cur = fonts.get(m[1]);
      else if (m[2] !== undefined) t += [...m[2].matchAll(/\(((?:\\.|[^)\\])*)\)|<([0-9a-fA-F\s]*)>|(-?\d+(?:\.\d+)?)/g)]
        .map((x) => x[1] !== undefined ? show(litHex(x[1]), cur) : x[2] !== undefined ? show(x[2].replace(/\s/g, "").toLowerCase(), cur) : Number(x[3]) < -180 ? " " : "").join("");
      else if (m[3] !== undefined) t += show(litHex(m[3]), cur);
      else if (m[4] !== undefined) t += show(m[4].replace(/\s/g, "").toLowerCase(), cur);
      else if (m[5]) t += m[5] === "Td" || m[5] === "TD" ? " " : "\n";
    }
    out.push(t);
  }
  const t = tidy(out.join("\n").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n"));
  if (t.replace(/\s/g, "").length < 20) throw new Error("No text found in this PDF. If it's a scan (a picture of text), copy the text in by hand.");
  return t;
}

function eml(s: string): string {
  const [head, ...rest] = s.replace(/\r/g, "").split("\n\n");
  const subject = /^Subject:\s*(.*)$/im.exec(head ?? "")?.[1] ?? "";
  let body = rest.join("\n\n");
  const boundary = /boundary="?([^";\n]+)"?/i.exec(s)?.[1];
  if (boundary) {
    const parts = body.split("--" + boundary), plain = parts.find((p) => /content-type:\s*text\/plain/i.test(p)) ?? parts.find((p) => /content-type:\s*text\/html/i.test(p)) ?? "";
    body = plain.split("\n\n").slice(1).join("\n\n");
    if (/content-transfer-encoding:\s*base64/i.test(plain)) body = Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8");
  }
  if (/quoted-printable/i.test(s)) body = body.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  body = body.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "");
  return tidy((subject ? `Subject: ${subject}\n\n` : "") + ent(body).split("\n").filter((l) => !/^>/.test(l)).join("\n"));
}

export function extractText(name: string, data: Buffer): { text: string; kind: string } {
  const ext = (/\.(\w+)$/.exec(name.toLowerCase())?.[1] ?? "");
  if (ext === "docx") return { text: docx(data), kind: "Word" };
  if (ext === "pdf" || data.subarray(0, 5).toString() === "%PDF-") return { text: pdf(data), kind: "PDF" };
  if (ext === "eml") return { text: eml(data.toString("utf8")), kind: "Email" };
  if (ext === "doc") throw new Error("Old .doc files can't be read. Save it as .docx or PDF, or copy the text in.");
  if (["txt", "md", "csv", "rtf", "text", ""].includes(ext)) {
    let t = data.toString("utf8");
    if (ext === "rtf") t = t.replace(/\\par[d]?/g, "\n").replace(/\{\\\*[^}]*\}|\\[a-z]+-?\d* ?|[{}]/g, "");
    return { text: tidy(t), kind: "Text" };
  }
  throw new Error("Use a Word (.docx), PDF, email (.eml) or text file.");
}
