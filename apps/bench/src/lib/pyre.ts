/** Python `re` patterns run on JS RegExp. Python str patterns are Unicode-aware (\w, \d, \s, \b), `.` and `$`
 *  only know "\n", and `$` also matches before a final newline; JS differs on all of these, so patterns are
 *  translated into explicit classes and lookarounds and compiled with the `u` flag. */
import { PY_WS } from "./pyjson";

export interface PyFlags { i?: boolean; m?: boolean; s?: boolean }

const W = "\\p{L}\\p{N}_";
const WORD = `[${W}]`;
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const NON_BOUNDARY = `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`;
const START = "(?<![\\s\\S])", END = "(?![\\s\\S])";
const JS_SYNTAX = new Set("^$\\.*+?()[]{}|/".split(""));

function translate(src: string, fl: PyFlags): { source: string; i: boolean } {
  const flags = { ...fl };
  let k = 0;
  // global inline flags at the start: (?im) etc.
  for (let m; (m = /^\(\?([aiLmsux]+)\)/.exec(src.slice(k))); k += m[0].length) {
    for (const f of m[1]!) {
      if (f === "i") flags.i = true; else if (f === "m") flags.m = true; else if (f === "s") flags.s = true;
      else if (f !== "u") throw new Error(`unsupported inline flag ${f}`);
    }
  }
  let out = "", inClass = false, lastClassEsc = false;
  const hex = (c: string) => "\\u{" + c.codePointAt(0)!.toString(16) + "}";
  while (k < src.length) {
    const ch = src[k]!;
    if (ch === "\\") {
      const e = src[k + 1];
      if (e === undefined) throw new Error("bad escape (end of pattern)");
      k += 2;
      let classEsc = false;
      switch (e) {
        case "w": out += inClass ? W : WORD; classEsc = true; break;
        case "W": if (inClass) throw new Error("\\W in class unsupported"); out += `[^${W}]`; break;
        case "d": out += "\\p{Nd}"; classEsc = true; break;
        case "D": out += "\\P{Nd}"; classEsc = true; break;
        case "s": out += inClass ? PY_WS : `[${PY_WS}]`; classEsc = true; break;
        case "S": if (inClass) throw new Error("\\S in class unsupported"); out += `[^${PY_WS}]`; break;
        case "b": out += inClass ? "\\x08" : BOUNDARY; break;
        case "B": if (inClass) throw new Error("bad escape \\B"); out += NON_BOUNDARY; break;
        case "A": out += START; break;
        case "Z": out += END; break;
        case "a": out += "\\x07"; break;
        case "n": case "t": case "r": case "f": case "v": out += "\\" + e; break;
        case "x": out += "\\x" + src.slice(k, k + 2); k += 2; break;
        case "u": out += "\\u" + src.slice(k, k + 4); k += 4; break;
        case "U": out += "\\u{" + src.slice(k, k + 8).replace(/^0+(?=.)/, "") + "}"; k += 8; break;
        default:
          if (/[0-9]/.test(e)) { out += "\\" + e; break; }   // backreference / \0
          if (/[A-Za-z]/.test(e)) throw new Error(`bad escape \\${e}`);
          out += JS_SYNTAX.has(e) || (inClass && e === "-") ? "\\" + e : hex(e);
      }
      lastClassEsc = inClass && classEsc;
      continue;
    }
    if (inClass) {
      if (ch === "]") { out += "]"; inClass = false; k++; continue; }
      if (ch === "[") { out += "\\["; k++; lastClassEsc = false; continue; }
      if (ch === "-" && (lastClassEsc || /^\\[wdsDWS]/.test(src.slice(k + 1)))) { out += "\\-"; k++; lastClassEsc = false; continue; }
      const cp = String.fromCodePoint(src.codePointAt(k)!);
      out += cp; k += cp.length; lastClassEsc = false;
      continue;
    }
    switch (ch) {
      case "[": {
        out += "["; k++; inClass = true; lastClassEsc = false;
        if (src[k] === "^") { out += "^"; k++; }
        if (src[k] === "]") { out += "\\]"; k++; }
        continue;
      }
      case ".": out += flags.s ? "[\\s\\S]" : "[^\\n]"; k++; continue;
      case "^": out += flags.m ? `(?:${START}|(?<=\\n))` : START; k++; continue;
      case "$": out += flags.m ? `(?=\\n|${END})` : `(?=\\n?${END})`; k++; continue;
      case "{": {
        const q = /^\{(\d*)(?:(,)(\d*))?\}/.exec(src.slice(k));
        if (q && (q[1] || q[3] || (q[2] && !q[1] && !q[3]))) {
          out += `{${q[1] || "0"}${q[2] ? "," + (q[3] ?? "") : ""}}`; k += q[0].length;
        } else { out += "\\{"; k++; }
        continue;
      }
      case "}": out += "\\}"; k++; continue;
      case "]": out += "\\]"; k++; continue;
      case "(": {
        const rest = src.slice(k);
        let m;
        if ((m = /^\(\?P<(\w+)>/.exec(rest))) { out += `(?<${m[1]}>`; k += m[0].length; continue; }
        if ((m = /^\(\?P=(\w+)\)/.exec(rest))) { out += `\\k<${m[1]}>`; k += m[0].length; continue; }
        if ((m = /^\(\?#[^)]*\)/.exec(rest))) { k += m[0].length; continue; }
        if (/^\(\?(?:[aiLmsux-]+:|\(|>)/.test(rest)) throw new Error("unsupported group " + rest.slice(0, 6));
        out += "("; k++; continue;
      }
      default: {
        const cp = String.fromCodePoint(src.codePointAt(k)!);
        out += cp; k += cp.length;
      }
    }
  }
  if (inClass) throw new Error("unterminated character set");
  return { source: out, i: !!flags.i };
}

const CACHE = new Map<string, RegExp>();
/** Compile a Python pattern. `g` gives a global regex (for findall / sub). */
export function pyRe(src: string, flags: PyFlags = {}, g = false): RegExp {
  const key = `${flags.i ? "i" : ""}${flags.m ? "m" : ""}${flags.s ? "s" : ""}${g ? "g" : ""}:${src}`;
  let re = CACHE.get(key);
  if (!re) {
    const t = translate(src, flags);
    re = new RegExp(t.source, "u" + (t.i ? "i" : "") + (g ? "g" : ""));
    CACHE.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

export const reSearch = (p: string, s: string, f: PyFlags = {}) => pyRe(p, f).exec(s);
export const reFindall = (p: string, s: string, f: PyFlags = {}) => [...s.matchAll(pyRe(p, f, true))];
export const reSub = (p: string, repl: string, s: string, f: PyFlags = {}) => s.replace(pyRe(p, f, true), () => repl);
