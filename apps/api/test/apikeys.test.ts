import { describe, expect, it } from "vitest";
import { KEY_RE, newKey, prefixOf, sha256Hex } from "../src/lib/apikeys";

describe("API keys", () => {
  it("have the documented format and are unique", () => {
    const keys = new Set(Array.from({ length: 500 }, () => newKey()));
    expect(keys.size).toBe(500);
    for (const k of keys) expect(k).toMatch(KEY_RE);
  });
  it("use only base62 characters with no visible bias toward the first symbols", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 400; i++) for (const ch of newKey().slice(4)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect(counts.size).toBe(62);
    const vals = [...counts.values()], mean = vals.reduce((a, b) => a + b) / vals.length;
    expect(Math.max(...vals) / mean).toBeLessThan(1.35);   // 16,000 draws / 62 symbols ≈ 258 each
  });
  it("hash deterministically to 64 hex chars, and the prefix is 8 chars after hub_", async () => {
    const k = "hub_" + "a".repeat(40);
    expect(await sha256Hex(k)).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex(k)).toBe(await sha256Hex(k));
    expect(prefixOf(k)).toBe("aaaaaaaa");
  });
  it("rejects malformed keys", () => {
    for (const bad of ["hub_short", "sk-or-v1-" + "a".repeat(40), "hub_" + "a".repeat(39) + "!", "HUB_" + "a".repeat(40)]) expect(KEY_RE.test(bad)).toBe(false);
  });
});
