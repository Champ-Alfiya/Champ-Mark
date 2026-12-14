import { describe, expect, it } from "vitest";
import { pyRound, median, sortBy } from "../src/lib/py";

describe("pyRound matches Python's round()", () => {
  // expected values produced by CPython 3.12
  const cases: [number, number, number][] = [[2.675, 2, 2.67], [0.125, 2, 0.12], [0.375, 2, 0.38], [2.5, 0, 2], [3.5, 0, 4], [-2.5, 0, -2],
    [0.1 + 0.2, 2, 0.3], [1.005, 2, 1.0], [123.456, 1, 123.5], [0.0645, 4, 0.0645], [52.0469, 2, 52.05], [1234.5, -1, 1230], [1e-7, 4, 0]];
  for (const [x, n, want] of cases) it(`round(${x}, ${n}) = ${want}`, () => expect(pyRound(x, n)).toBe(want));
});

describe("median / sortBy", () => {
  it("median", () => { expect(median([3, 1, 2])).toBe(2); expect(median([4, 1, 2, 3])).toBe(2.5); });
  it("sortBy is stable and tuple-wise", () =>
    expect(sortBy([{ a: 1, b: "x" }, { a: 0, b: "y" }, { a: 1, b: "a" }], (o) => [o.a, o.b]).map((o) => o.b)).toEqual(["y", "a", "x"]));
});
