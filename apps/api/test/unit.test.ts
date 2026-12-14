import { describe, expect, it } from "vitest";
import { DataTeamIn, IngestBatch, NoteIn, QueueIn } from "@hub/shared";
import { safeEqual } from "../src/lib/security";

describe("safeEqual", () => {
  it("matches equal strings only", () => {
    expect(safeEqual("a".repeat(32), "a".repeat(32))).toBe(true);
    expect(safeEqual("a".repeat(32), "a".repeat(31) + "b")).toBe(false);
    expect(safeEqual("short", "longer-token")).toBe(false);
  });
});

describe("input validation", () => {
  it("accepts a normal note and rejects a bad model id", () => {
    expect(NoteIn.safeParse({ by: "Alfiya", model: "openai/gpt-4o-mini", lane: "AI SDR", text: "Good at replies" }).success).toBe(true);
    expect(NoteIn.safeParse({ by: "Alfiya", model: "<script>", lane: "x", text: "y" }).success).toBe(false);
  });
  it("caps text length", () => {
    expect(NoteIn.safeParse({ by: "A", model: "a/b", lane: "x", text: "z".repeat(2001) }).success).toBe(false);
  });
  it("queue defaults", () => {
    const q = QueueIn.parse({ model: "qwen/qwen4-max" });
    expect(q.kind).toBe("model");
    expect(q.why).toBe("");
  });
  it("data team: at most 10 manual tools, valid ids", () => {
    expect(DataTeamIn.safeParse({ manual: [{ model: "openai/gpt-4o-mini", via: "ChatGPT" }] }).success).toBe(true);
    expect(DataTeamIn.safeParse({ manual: Array(11).fill({ model: "a/b" }) }).success).toBe(false);
  });
  it("ingest rejects unknown views and suites", () => {
    expect(IngestBatch.safeParse({ views: { overview: {} } }).success).toBe(true);
    expect(IngestBatch.safeParse({ views: { secrets: {} } }).success).toBe(false);
    expect(IngestBatch.safeParse({ runs: [{ suite: "nope", task: "x", model: "a/b", status: "ok" }] }).success).toBe(false);
  });
});
