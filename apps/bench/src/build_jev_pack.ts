#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/jev/build_jev_pack.py: builds the Jev decision pack, keeping the three parts
 *  separate (as in the Jev 101 worksheet):
 *
 *    questions.json - each decision: the question text and its fixed options with definitions (no answers)
 *    goldens.json   - the answer key: one label + reason per record and question, with who labelled it
 *    policy.json    - what happens with an answer: confidence tiers, human-only overrides
 *
 *  All records are synthetic. Labels were written by one person (Alfiya) when the data was made and have NOT
 *  been independently reviewed: treat results as a smoke test until a second labeller and an adjudicator sign off. */
import { join } from "node:path";
import { BENCH } from "./lib/env";
import { dumps, F, loads, readText, splitWs, writeText } from "./lib/py";
import { isMain, print } from "./lib/runtime";
import { buildTasks } from "./build_tasks";

export function buildJevPack() {
  const HERE = join(BENCH, "jev");
  const ROOT = BENCH;
  const V = buildTasks();   // reuse the frozen task pack's records without re-writing tasks.json
  const load = V.load;
  // Option lists exactly as written in the task pack prompts (P1, P2, P4)
  const FUNCS = ["Marketing", "Sales", "Engineering", "Finance", "HR", "Operations", "IT"];
  const INDUSTRIES = ["Healthcare", "Financial Services", "Software/SaaS", "Manufacturing", "Retail/E-commerce", "Logistics"];
  const SPECIALTIES = ["Cardiology", "Oncology", "Orthopedics", "Pediatrics", "Family Medicine", "Internal Medicine", "Dermatology",
    "Neurology", "Radiology", "Psychiatry", "Obstetrics & Gynecology", "Anesthesiology", "Emergency Medicine"];
  const QUESTIONS: Record<string, any> = {}, GOLDENS: any[] = [], RECORDS: any[] = [];

  const question = (qid: string, qtype: string, instructions: string, criteria: Record<string, string> | null = null) => {
    QUESTIONS[qid] = { type: qtype, instructions, ...(criteria && Object.keys(criteria).length ? { criteria } : {}) };
  };
  const record = (rid: string, family: string, state: Record<string, unknown>, answers: Record<string, unknown>, reason = "") => {
    RECORDS.push({ id: rid, family, state, questions: Object.keys(answers) });
    for (const [q, a] of Object.entries(answers)) {
      GOLDENS.push({ record: rid, question: q, label: a, reason, labelled_by: "Alfiya (author of the synthetic data)", reviewed_by: null });
    }
  };
  const n2 = (n: number) => String(n).padStart(2, "0");

  // ---- 1. reply intent (AI SDR)
  question("reply_intent", "choice", "What does this prospect's reply to a sales email mean?", {
    INTERESTED: "Wants to talk, see pricing or book a time.",
    NOT_NOW: "Open to it but asks to come back later.",
    NOT_INTERESTED: "Declines; has another solution or no need.",
    UNSUBSCRIBE: "Asks to stop emails or be removed from the list.",
    REFERRAL: "Points to a different person to contact.",
    OUT_OF_OFFICE: "Automatic away message.",
    REVIEW: "Mixes several of these or is unclear.",
  });
  for (const [i, text, label] of V.replies) record(`reply-${i}`, "Reply intent", { reply: text }, { reply_intent: label });

  // ---- 2. ICP qualification (AI SDR)
  const icp = "Our ideal customer: US-based healthcare providers (hospitals, health systems, clinic groups) with 200 to 5,000 "
    + "employees, where the contact is a marketing or sales leader at Director level or above.";
  question("icp_status", "choice", icp + " Is this lead qualified?", {
    QUALIFIED: "Meets every part of the ideal customer description.",
    DISQUALIFIED: "Breaks at least one part of it.",
  });
  question("icp_reason", "choice", icp + " Which rule does the lead break first, checked in the order GEO, INDUSTRY, SIZE, ROLE?", {
    OK: "Breaks no rule.", GEO: "Not in the USA.", INDUSTRY: "Not a healthcare provider.",
    SIZE: "Fewer than 200 or more than 5,000 employees.", ROLE: "Not a marketing or sales leader at Director level or above.",
  });
  for (const [i, desc, status, reason] of V.leads) record(`lead-${i}`, "Lead qualification", { lead: desc }, { icp_status: status, icp_reason: reason });

  // ---- 3. job title (Parser)
  question("title_function", "choice", "Which business function does this job title belong to?",
    Object.fromEntries(FUNCS.map((f) => [f, `Work in ${f}.`])));
  question("title_seniority", "choice", "What seniority level is this job title?", {
    "C-Level": "Chief officer or founder-level executive.", VP: "Vice president, SVP, AVP or similar.",
    Director: "Director or head of a function.", Manager: "Manages a team or area, including supervisors and leads.",
    "Individual Contributor": "Does the work without managing a team.",
  });
  load("normalize_title").forEach((r, k) => record(`title-${n2(k + 1)}`, "Job title", { job_title: r.input },
    { title_function: r.gold.function, title_seniority: r.gold.seniority }));

  // ---- 4. industry (Parser)
  question("industry", "choice", "Which industry is this company in?", Object.fromEntries(INDUSTRIES.map((i) => [i, `The company's main business is ${i}.`])));
  load("classify_industry").forEach((r, k) => record(`industry-${n2(k + 1)}`, "Industry", { company_description: r.input }, { industry: r.gold.industry }));

  // ---- 5. physician specialty + credential (Parser, healthcare)
  question("specialty", "choice", "What is this healthcare provider's primary specialty?", Object.fromEntries(SPECIALTIES.map((s) => [s, s])));
  question("credential", "choice", "What is this provider's credential?", {
    MD: "Doctor of Medicine.", DO: "Doctor of Osteopathic Medicine.", NP: "Nurse practitioner, including FNP and PMHNP.",
    PA: "Physician assistant, including PA-C.",
  });
  load("physician_specialty").forEach((r, k) => record(`provider-${n2(k + 1)}`, "Provider specialty", { listing: r.input },
    { specialty: r.gold.specialty, credential: r.gold.credential }));

  // ---- 6. same person (yes/no)
  question("same_person", "noul", "Do Record A and Record B refer to the same real person? People change titles and emails get "
    + "reformatted, but different people can share a company, surname or main phone line.",
  { true: "The same human.", false: "Two different people." });
  load("dedupe_records").forEach((r, k) => record(`pair-${n2(k + 1)}`, "Same person", { record_a: r.input.a, record_b: r.input.b },
    { same_person: r.gold.same_person }));

  // ---- 7. architecture decisions
  for (const t of (loads(readText(join(ROOT, "pack", "tasks.json"))) as any[]).filter((t) => t.lane === "DECISION")) {
    const body = t.prompt.split("\nA) ")[0];
    const opts: Record<string, string> = {};
    for (const letter of "ABCD") {
      const parts = t.prompt.split(`\n${letter}) `);
      if (parts.length < 2) throw new Error("IndexError: list index out of range");
      const seg: string = parts.slice(1).join(`\n${letter}) `);
      const nxt = [..."ABCD"].map((x) => seg.indexOf(`\n${x}) `)).filter((i) => i > 0);
      opts[letter] = splitWs(nxt.length ? seg.slice(0, Math.min(...nxt)) : seg.split("\nAnswer in")[0]!).join(" ");
    }
    const qid = `decision_${t.id.toLowerCase()}`;
    question(qid, "choice", "Which option is the best decision for this situation?", opts);
    record(t.id, "Architecture decision", { situation: body }, { [qid]: t.core });
  }

  const POLICY = {
    note: "Tiers are the workshop's illustrative ones, not calibrated for our tasks. All outputs stay suggestions.",
    tiers: [{ name: "auto-suggest", min_confidence: 0.90 }, { name: "review", min_confidence: 0.60 },
      { name: "review (low)", min_confidence: F(0.0) }],
    always_review_labels: { reply_intent: ["UNSUBSCRIBE", "REVIEW"] },
    human_only: ["same_person: a 'yes' is a merge suggestion; a person approves every merge",
      "reply_intent UNSUBSCRIBE: suppression is done by a rule, never decided by a model"],
    missing_or_refused: "review",
  };
  return { HERE, QUESTIONS, GOLDENS, RECORDS, POLICY };
}

if (isMain(import.meta.url)) {
  const { HERE, QUESTIONS, GOLDENS, RECORDS, POLICY } = buildJevPack();
  writeText(join(HERE, "questions.json"), dumps({ questions: QUESTIONS, records: RECORDS }, { indent: 1 }));
  writeText(join(HERE, "goldens.json"), dumps(GOLDENS, { indent: 1 }));
  writeText(join(HERE, "policy.json"), dumps(POLICY, { indent: 1 }));
  print(`${RECORDS.length} records, ${GOLDENS.length} labelled decisions, ${Object.keys(QUESTIONS).length} question types`);
}
