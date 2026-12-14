import { describe, expect, it } from "vitest";
import { money, short, times } from "./format";

describe("format", () => {
  it("money picks sensible precision", () => {
    expect(money(52.0469)).toBe("$52.05");
    expect(money(0.065)).toBe("$0.065");
    expect(money(142.1, 0)).toBe("$142");
    expect(money(0.00001, 3)).toBe("<$0.001");
    expect(money(null)).toBe("—");
  });
  it("short drops provider and route suffix", () => {
    expect(short("anthropic/claude-opus-5.5")).toBe("claude-opus-5.5");
    expect(short("google/gemma-4-31b-it:free")).toBe("gemma-4-31b-it");
  });
  it("times", () => {
    expect(times(10, 2)).toBe("5.0×");
    expect(times(100, 2)).toBe("50×");
  });
});
