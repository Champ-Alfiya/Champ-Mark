/** Guardrails, with server.py's exact patterns run through the Python-regex translator (Unicode \w, \d, \b),
 *  paired with the messages in config.ts. */
import { BLOCK_IF_PRESENT, CAUTIONS } from "../config";
import { pyRe } from "../views/results/pyre";

const BLOCK_SRC: [string, boolean][] = [
  ["\\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})", false],
  ["\\bpassword\\s*[:=]\\s*\\S+", true],
  ["\\b\\d{3}-\\d{2}-\\d{4}\\b", false],
  ["[\\w.+-]+@[\\w-]+\\.[\\w.]+", false],
];
const CAUTION_SRC: string[] = [
  "\\b(patient|phi|diagnos|medical record|health record|clinical note)",
  "\\b(delete|merge|overwrite|refund|payment|send (the )?emails?)\\b",
  "\\b(client list|customer list|client data|mailbox|personal data|pii)\\b",
];

export const BLOCKS: [RegExp, string][] = BLOCK_SRC.map(([p, i], k) => [pyRe(p, { i }), BLOCK_IF_PRESENT[k]![1]]);
export const CAUTION_RES: [RegExp, string][] = CAUTION_SRC.map((p, k) => [pyRe(p, { i: true }), CAUTIONS[k]![1]]);

const hit = (re: RegExp, s: string) => { re.lastIndex = 0; return re.test(s); };
/** Messages of every block pattern found in the text. */
export const blockedBy = (s: string) => BLOCKS.filter(([re]) => hit(re, s)).map(([, m]) => m);
export const anyBlocked = (s: string) => BLOCKS.some(([re]) => hit(re, s));
export const cautionsFor = (s: string) => CAUTION_RES.filter(([re]) => hit(re, s)).map(([, m]) => m);
