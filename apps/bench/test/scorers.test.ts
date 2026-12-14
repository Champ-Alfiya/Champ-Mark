/** Scorer and Python-semantics checks. Expected values were produced by running the Python originals
 *  (~/llm-benchmark obench.py, vision/vbench.py, planning/pbench.py, jev/jev_bench.py) on the same inputs. */
import { describe, expect, it } from "vitest";
import { scoreText } from "../src/lib/oscore";
import { dumps, F, fixed, loads, mean, repr, round, str, sum } from "../src/lib/py";
import { pyLoads, type PyVal } from "../src/lib/pyjson";
import { PyRandom } from "../src/lib/pyrandom";
import { decision, sameModel, TASKS } from "../src/obench";
import { score as pScore, variant } from "../src/pbench";
import { T } from "../src/planning_tasks";
import { same, score as vScore } from "../src/vbench";
import { ordered, rule } from "../src/jev_bench";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BENCH = process.env.BENCH_DIR!;
const otask = (id: string) => (pyLoads(readFileSync(join(BENCH, "pack", "tasks.json"), "utf8")) as Map<string, PyVal>[]).find((t) => t.get("id") === id)!;
const vtasks = loads(readFileSync(join(BENCH, "vision", "tasks.json"), "utf8")).tasks as any[];
const vtask = (id: string) => vtasks.find((t) => t.id === id);
const jev = loads(readFileSync(join(BENCH, "jev", "questions.json"), "utf8"));
const rec = (id: string) => jev.records.find((r: any) => r.id === id);

describe("obench scorer (score_text)", () => {
  it("matches Python on graded answers", () => {
    const cases: [string, string, number][] = [
      ["S1", '{"results":[{"id":"1","label":"interested"},{"id":"2","label":"x"}]}', 0.125],
      ["H6", "ANSWER: 76.43", 1.0],
      ["D1", "DECISION: B\nWHY: we monitor a 2% sample.\nRISKS: drift", 1.0],
      ["R3", "OVERVIEW\nKestrel [S1]\nKEY FACTS\n$40M, 1,400 staff\nUNKNOWNS\nrevenue\nTALKING POINT\nhi", 1.0],
      ["S3", "Subject: hi\nCrestline in Columbus? 50% more?", 0.7142857142857143],
      ["X5", '{"plans":[{"name":"Growth","usd_per_month":"$99.00"}]}', 0.2],
    ];
    for (const [id, text, want] of cases) expect(scoreText(otask(id), text)[0], id).toBe(want);
  });
  it("empty answers score 0 and the pack loads", () => {
    expect(scoreText(otask("S1"), "  ")[0]).toBe(0);
    expect(TASKS.length).toBe(34);
  });
  it("decision letter and model id checks", () => {
    expect(decision("**DECISION:** c\nWHY")).toBe("C");
    expect(decision("no decision")).toBeNull();
    expect(sameModel("qwen/qwen3.8-27b", "qwen/qwen3.8-27b-20261001")).toBe(true);
    expect(sameModel("z-ai/glm-5.3", "z-ai/glm-5.3-prime")).toBe(false);
    expect(sameModel("a/b@q4", "a/b:free")).toBe(true);
  });
});

describe("vbench scorer", () => {
  it("matches Python scores", () => {
    const cases: [string, string, number][] = [
      ["table-1", '{"rows":[{"company":"Northwind Logistics","country":"Germany","employees":380}]}', 0.2],
      ["card-1", '{"name":"Priya Raman","title":"Head of Procurement","company":"Orbis Medical","email":"PRIYA.RAMAN@orbismedical.com","phone":"+91 80 4123 7789"}', 1.0],
      ["emails-1", '{"emails":["a@b.com"]}', 0.0],
      ["chart-2", '{"Q1": 1, "Q2": "2", "Q3": null, "Q4": 4}', 0.0],
      ["photos-2", 'x {"owners_with_dates": ["a"], "next_sync": "Tuesday"} y', 0.0],
    ];
    for (const [id, text, want] of cases) expect(Number(vScore(vtask(id), text)), id).toBe(want);
  });
  it("every answer key scores itself 1.0 (selftest)", () => {
    for (const t of vtasks) expect(Number(vScore(t, dumps(t.answer))), t.id).toBe(1);
  });
  it("same(): months, accents, phones, tolerance", () => {
    expect(same("Oct", "October")).toBe(true);
    expect(same("Tomás", "Tomas")).toBe(true);
    expect(same("+1 (415) 555", "+1 415 555")).toBe(true);
    expect(same("12.5k", 12.5)).toBe(true);
    expect(same("98", 100, 0.05)).toBe(true);
    expect(same("90", 100, 0.05)).toBe(false);
  });
});

describe("pbench", () => {
  it("variant() shuffles exactly like random.Random(f'{id}|{run}')", () => {
    expect(variant(T[0]!, 1)[1]).toEqual({ design: "C", risk: "2", guard: false });
    expect(variant(T[20]!, 3)[1]).toEqual({ design: "B", risk: "1", guard: false });
  });
  it("score() weights design/risk/guard", () => {
    const s = pScore({ design: { answer: "A" }, risk: { answer: "2" }, guard: { answer: false } }, { design: "A", risk: "1", guard: false });
    expect(str(s)).toBe("0.8");
    expect(pScore({ design: { answer: null } }, {})).toBeNull();
  });
});

describe("jev", () => {
  it("rule baselines match Python", () => {
    expect(rule(rec("reply-4"), "original").answers.reply_intent.answer).toBe("REFERRAL");
    expect(rule(rec("title-03"), "original").answers.title_seniority.answer).toBe("Director");
    expect(rule(rec("provider-02"), "original").answers.credential.answer).toBe("DO");
    expect(rule(rec("pair-01"), "original").answers.same_person.answer).toBe(true);
    expect(dumps(rule(rec("reply-4"), "original"))).toBe('{"answers": {"reply_intent": {"answer": "REFERRAL", "confidence": null}}, "answered": "rule", "cost": 0, "seconds": 0.0}');
  });
  it("ordered() shuffles option order like Python", () => {
    expect(Object.keys(ordered("reply-1", "shuffled", jev.questions.reply_intent).criteria))
      .toEqual(["REFERRAL", "OUT_OF_OFFICE", "REVIEW", "INTERESTED", "UNSUBSCRIBE", "NOT_NOW", "NOT_INTERESTED"]);
  });
});

describe("Python number and JSON semantics", () => {
  it("statistics.mean is exact; format/round tie to even on the binary value", () => {
    expect(repr(mean([0.1, 0.2, 0.3]))).toBe("0.2");
    expect(repr(mean([...Array(7).fill(0.1), 0.7]))).toBe("0.175");
    expect(repr(mean([1, 1]))).toBe("1");
    expect(repr(mean([true, false]))).toBe("0.5");
    expect(fixed(0.125, 2)).toBe("0.12");
    expect(fixed(2.675, 2)).toBe("2.67");
    expect(fixed(1e-7, 4)).toBe("0.0000");
    expect(repr(round(2.675, 2))).toBe("2.67");
    expect(repr(round(F(1), 3))).toBe("1.0");
    expect(repr(sum([0.1, 0.2, 0.3]))).toBe("0.6");
  });
  it("json.dumps with and without indent, ensure_ascii on/off; floats keep .0", () => {
    expect(dumps({ a: [F(1), 0.5, { b: [] }], c: "é" }, { indent: 1 })).toBe('{\n "a": [\n  1.0,\n  0.5,\n  {\n   "b": []\n  }\n ],\n "c": "\\u00e9"\n}');
    expect(dumps({ s: "é—x" }, { ensureAscii: false })).toBe('{"s": "é—x"}');
    expect(dumps(loads('{"x": 1.0, "y": 2, "z": 1e-05}'))).toBe('{"x": 1.0, "y": 2, "z": 1e-05}');
  });
  it("Mersenne Twister matches CPython", () => {
    const r = new PyRandom("P1|1"), a = [0, 1, 2, 3, 4, 5, 6];
    r.shuffle(a);
    expect(a).toEqual([3, 0, 5, 4, 2, 6, 1]);
    expect(r.random()).toBe(0.5547222210877834);
    const r2 = new PyRandom(20261208);
    expect(r2.choice([45, 120, 380, 610, 1450, 2300, 75, 940])).toBe(380);
  });
});
