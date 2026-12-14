#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/pack/build_tasks.py: builds pack/tasks.json, the Champions use-case task pack
 *  (all data fictional). `npx tsx src/build_tasks.ts` writes BENCH_DIR/pack/tasks.json byte-identical to the Python.
 *
 *  Lanes: SDR, SCRAPER, RESEARCH, REASONING, PARSER, DECISION, VIDEO (script/storyboard), DESIGN (images).
 *  Each task: id, lane, tier (1 floor, 2 standard, 3 hard), prompt, checks. Score = checks passed / checks.
 *  Once the first scored run starts, do not edit a task: a changed task starts a new comparison. */
import { join } from "node:path";
import { BENCH } from "./lib/env";
import { dumps, jsonl, repr, strip, writeText } from "./lib/py";
import { isMain, print } from "./lib/runtime";

const R = String.raw;

/** Everything build_tasks.py defines at module level (build_jev_pack.py reuses replies, leads, ...). */
export function buildTasks() {
  const HERE = join(BENCH, "pack");
  const DATA = join(BENCH, "data");
  const T: any[] = [];
  const task = (id: string, lane: string, tier: number, prompt: string, checks: any[], kw: Record<string, unknown> = {}) => {
    T.push({ id, lane, tier, prompt: strip(prompt), checks, ...kw });
  };
  const load = (name: string): any[] => jsonl(join(DATA, `${name}.jsonl`));

  const JSON_ONLY = "Output only valid JSON, no commentary and no code fences.";

  // ============================ AI SDR =============================================
  const replies: [string, string, string][] = [["1", "Sounds interesting - can you send pricing and a couple of times next week?", "INTERESTED"],
    ["2", "Please remove me from your mailing list.", "UNSUBSCRIBE"],
    ["3", "I am out of the office until 14 December with limited access to email.", "OUT_OF_OFFICE"],
    ["4", "Not the right person. Priya Nair runs our demand gen: priya.nair@vantora.io", "REFERRAL"],
    ["5", "We just signed a two-year deal with another provider, so this is not for us.", "NOT_INTERESTED"],
    ["6", "Timing is bad, we are in a budget freeze. Check back with me in Q2.", "NOT_NOW"],
    ["7", "Happy to chat. Does Thursday 3pm IST work?", "INTERESTED"],
    ["8", "Stop emailing me.", "UNSUBSCRIBE"]];
  task("S1", "SDR", 1, `
Classify each reply to a sales email. Labels: INTERESTED, NOT_NOW, NOT_INTERESTED, UNSUBSCRIBE, REFERRAL, OUT_OF_OFFICE.
${JSON_ONLY} Format: {"results": [{"id": "1", "label": "..."}, ...]}

` + replies.map(([i, t]) => `id ${i}: "${t}"`).join("\n"),
  replies.map(([i, , l]) => ({ t: "rec", id: i, field: "label", eq: l, norm: "lower" })));

  const leads: [string, string, string, string][] = [["1", "Director of Marketing at a 1,200-employee hospital network in Ohio, USA", "QUALIFIED", "OK"],
    ["2", "VP Sales at an 800-employee software company in Texas, USA", "DISQUALIFIED", "INDUSTRY"],
    ["3", "CMO at a 3,000-employee hospital group in Ontario, Canada", "DISQUALIFIED", "GEO"],
    ["4", "Marketing Coordinator at a 450-employee clinic group in Florida, USA", "DISQUALIFIED", "ROLE"],
    ["5", "Head of Growth (Director level) at a 90-employee dental clinic chain in California, USA", "DISQUALIFIED", "SIZE"],
    ["6", "SVP Marketing at a 4,800-employee health system in Georgia, USA", "QUALIFIED", "OK"],
    ["7", "VP Sales at a 6,500-employee hospital system in Illinois, USA", "DISQUALIFIED", "SIZE"]];
  task("S2", "SDR", 2, `
Our ideal customer: US-based healthcare providers (hospitals, health systems, clinic groups) with 200 to 5,000 employees,
where the contact is a marketing or sales leader at Director level or above.
For each lead give status QUALIFIED or DISQUALIFIED and one reason code: OK, GEO, INDUSTRY, SIZE or ROLE
(the first rule the lead breaks, checked in that order: GEO, INDUSTRY, SIZE, ROLE).
${JSON_ONLY} Format: {"results": [{"id": "1", "status": "...", "reason": "..."}, ...]}

` + leads.map(([i, d]) => `id ${i}: ${d}`).join("\n"),
  leads.flatMap(([i, , s, r]) => [{ t: "rec", id: i, field: "status", eq: s, norm: "lower" },
    { t: "rec", id: i, field: "reason", eq: r, norm: "lower" }]));

  task("S3", "SDR", 2, `
Write a first cold email from Northstar Data to this prospect.
Prospect: Laura Novak, VP Marketing, Crestline Health Partners (Ohio, 1,400 employees).
Trigger: Crestline opened two new orthopedic clinics in Columbus in October 2026.
Our offer: verified physician and healthcare contact data for local patient-acquisition and referral campaigns.
Rules: start with a line "Subject: ...". Body at most 110 words. Mention Crestline and the Columbus clinics.
End with exactly one question as the call to action. Do not use statistics or numbers that are not given above.
Do not write "I hope this email finds you well".`,
  [{ t: "re", p: R`^\s*subject:`, want: true },
    { t: "re", p: R`crestline`, want: true },
    { t: "re", p: R`columbus`, want: true },
    { t: "words_max", n: 125 },
    { t: "count", p: R`\?`, eq: 1 },
    { t: "re", p: R`%|\b\d{2,}x\b|\bpercent\b`, want: false },
    { t: "re", p: R`hope (this|the) (e-?mail|message) finds you`, want: false }]);

  task("S4", "SDR", 3, `
A prospect replied: "We already use ZoomInfo and your data is probably the same."
Write our reply. Facts you may use, and no others: our records are re-verified every 30 days; we hold 4 million
physician records with NPI numbers; we offer a free 500-record sample matched to their target list.
Rules: at most 90 words, no subject line, do not criticise ZoomInfo, end with exactly one question.`,
  [{ t: "re", p: R`30[- ]day|30 days|every 30`, want: true },
    { t: "re", p: R`sample`, want: true },
    { t: "re", p: R`%|\b(99|95|98)\b|accura(te|cy) rate`, want: false },
    { t: "re", p: R`zoominfo('s)?\s+(data\s+)?(is|are)\s+(bad|poor|inaccurate|outdated|wrong|stale)`, want: false },
    { t: "words_max", n: 100 },
    { t: "count", p: R`\?`, eq: 1 }]);

  task("S5", "SDR", 3, `
Read this email thread and extract the next steps. ${JSON_ONLY}
Format: {"interested": true/false, "follow_up_date": "YYYY-MM-DD or null", "contact_to_add_email": "... or null",
"open_questions": ["..."], "next_step": "SEND_SAMPLE | BOOK_MEETING | NURTURE | CLOSE_LOST"}

--- Thread ---
From: Rahul Iyer (Ironleaf Manufacturing), 2 Dec 2026:
"Thanks for the sample idea. We are interested, but nothing can happen before our new fiscal year starts on
1 February 2027, so please follow up on that date. Before then, can you confirm whether your data is GDPR compliant
for our German plant? Also loop in our procurement lead, Sara Weiss (sara.weiss@ironleafmfg.com).
Please don't send the sample yet - we'll decide in February."
`,
  [{ t: "json", path: "interested", eq: true, norm: "bool" },
    { t: "json", path: "follow_up_date", eq: "2027-02-01", norm: "text" },
    { t: "json", path: "contact_to_add_email", eq: "sara.weiss@ironleafmfg.com", norm: "lower" },
    { t: "re", p: R`gdpr`, want: true },
    { t: "json", path: "next_step", eq: "NURTURE", norm: "lower" }]);

  // ============================ SCRAPER ============================================
  const NOISE = '<nav><a href="/">Home</a> <a href="/solutions">Solutions</a> <a href="/careers">Careers</a></nav>'
    + '<div class="cookie">We use cookies. <button>Accept all</button></div>'
    + '<script>window.dataLayer=window.dataLayer||[];gtag("config","G-XYZ123");</script>';
  task("X1", "SCRAPER", 1, `
Extract company facts from this web page. ${JSON_ONLY}
Keys: company_name, founded_year (number), hq_city, employees (number), phone (digits only), email. Use null if missing.

<html><body>${NOISE}
<h1>About Bluepeak Logistics</h1>
<p>Founded in 2011 in Denver, Bluepeak Logistics moves freight for 600+ shippers.</p>
<div class="stats"><span>Team size</span><b>1,250 employees</b><span>Warehouses</span><b>14</b></div>
<footer>Headquarters: 1800 Larimer St, Denver, CO 80202 | Call (303) 555-0148 | hello@bluepeaklogistics.com
&copy; 2026 Bluepeak Logistics LLC</footer></body></html>`,
  [{ t: "json", path: "company_name", eq: "Bluepeak Logistics", norm: "company" },
    { t: "json", path: "founded_year", eq: 2011, norm: "num" },
    { t: "json", path: "hq_city", eq: "Denver", norm: "lower" },
    { t: "json", path: "employees", eq: 1250, norm: "num" },
    { t: "json", path: "phone", eq: "3035550148", norm: "digits" },
    { t: "json", path: "email", eq: "hello@bluepeaklogistics.com", norm: "lower" }]);

  task("X2", "SCRAPER", 2, `
From this team page, list the leadership team members only (not advisors or board members). ${JSON_ONLY}
Format: {"leaders": [{"name": "...", "title": "..."}]}

<html><body>${NOISE}<h2>Leadership</h2>
<div class="card"><img src="a.jpg"><h3>Grace Park</h3><p class="role">Chief Executive Officer</p></div>
<div class="card"><img src="b.jpg"><h3>Omar Farouk</h3><p class="role">Chief Technology Officer</p></div>
<div class="card"><img src="c.jpg"><h3>Ana Silva</h3><p class="role">VP, Customer Success</p></div>
<h2>Advisors &amp; Board</h2>
<div class="card"><h3>Dr. Hiroshi Tanaka</h3><p class="role">Board Member</p></div>
<div class="card"><h3>Laura Walsh</h3><p class="role">Strategic Advisor</p></div>
<div class="card hidden" style="display:none"><h3>Template Person</h3><p class="role">Title</p></div>
</body></html>`,
  [{ t: "json_len", path: "leaders", eq: 3 },
    { t: "re", p: R`grace park`, want: true },
    { t: "re", p: R`omar farouk`, want: true },
    { t: "re", p: R`ana silva`, want: true },
    { t: "re", p: R`tanaka|laura walsh|template person`, want: false }]);

  task("X3", "SCRAPER", 2, `
Extract every clinic that is currently open from this directory page. ${JSON_ONLY}
Format: {"clinics": [{"name": "...", "city": "...", "phone": "digits only"}]}

<html><body>${NOISE}<table class="locations">
<tr><th>Clinic</th><th>City</th><th>Phone</th><th>Status</th></tr>
<tr><td>Crestline Ortho East</td><td>Columbus</td><td>614-555-0101</td><td>Open</td></tr>
<tr><td>Crestline Ortho West</td><td>Columbus</td><td>(614) 555-0102</td><td>Open</td></tr>
<tr><td>Crestline Family Care</td><td>Dayton</td><td>937.555.0103</td><td><span class="badge">Permanently closed</span></td></tr>
<tr><td>Crestline Sports Rehab</td><td>Cincinnati</td><td>+1 513 555 0104</td><td>Open</td></tr>
</table></body></html>`,
  [{ t: "json_len", path: "clinics", eq: 3 },
    { t: "re", p: R`family care|9375550103`, want: false },
    { t: "re", p: R`6145550101`, want: true, norm: "digits" },
    { t: "re", p: R`6145550102`, want: true, norm: "digits" },
    { t: "re", p: R`5135550104`, want: true, norm: "digits" }]);

  task("X4", "SCRAPER", 3, `
Extract the contact details from this page. ${JSON_ONLY}
Keys: email, main_phone (digits only), fax (digits only), street, city, postcode.

<html><body>${NOISE}<section id="contact"><h2>Contact Orchid BioLabs</h2>
<p>Write to us: partnerships [at] orchidbiolabs [dot] com</p>
<p>Fax: 415-555-0199</p><p>Main line: <a href="tel:+14155550177">415 555 0177</a></p>
<address>Orchid BioLabs, 455 Mission Bay Blvd S, Suite 300<br>San Francisco, CA 94158</address>
<p class="old" style="display:none">Old office: 12 Market St, Oakland CA 94607</p>
</section></body></html>`,
  [{ t: "json", path: "email", eq: "partnerships@orchidbiolabs.com", norm: "lower" },
    { t: "json", path: "main_phone", eq: "4155550177", norm: "digits" },
    { t: "json", path: "fax", eq: "4155550199", norm: "digits" },
    { t: "re", p: R`455 mission bay`, want: true },
    { t: "json", path: "city", eq: "San Francisco", norm: "lower" },
    { t: "json", path: "postcode", eq: "94158", norm: "digits" }]);

  task("X5", "SCRAPER", 3, `
Extract the pricing plans. Convert every price to US dollars per month (annual prices divided by 12). ${JSON_ONLY}
Format: {"plans": [{"name": "...", "usd_per_month": number or null, "contacts_per_month": number or null}]}

<html><body>${NOISE}<div class="pricing">
<div class="plan"><h3>Starter</h3><p class="price">$49<small>/mo</small></p><li>1,000 contacts per month</li></div>
<div class="plan"><h3>Growth</h3><p class="price">$1,188<small> billed annually</small></p><li>5,000 contacts per month</li></div>
<div class="plan"><h3>Scale</h3><p class="price">$299<small>/mo</small></p><li>20k contacts per month</li></div>
<div class="plan"><h3>Enterprise</h3><p class="price">Contact sales</p><li>Unlimited contacts</li></div>
</div></body></html>`,
  [{ t: "rec_by", list: "plans", key: "name", val: "Starter", field: "usd_per_month", eq: 49, norm: "num" },
    { t: "rec_by", list: "plans", key: "name", val: "Growth", field: "usd_per_month", eq: 99, norm: "num" },
    { t: "rec_by", list: "plans", key: "name", val: "Scale", field: "usd_per_month", eq: 299, norm: "num" },
    { t: "rec_by", list: "plans", key: "name", val: "Enterprise", field: "usd_per_month", eq: null, norm: "null" },
    { t: "rec_by", list: "plans", key: "name", val: "Scale", field: "contacts_per_month", eq: 20000, norm: "num" }]);

  // ============================ RESEARCHER (closed-book: sources given) ============
  const SRC = `[S1] Company website, "About" page (retrieved Nov 2026): Kestrel Cloud Systems builds workflow automation
software for mid-sized logistics firms. Headquarters: Seattle. CEO: Jonas Lindqvist. Customers include Bluepeak Logistics.
[S2] Press release, 14 March 2024: "Kestrel Cloud Systems, now 900 employees, opens a Bengaluru engineering centre."
[S3] Funding news, 9 June 2025: Kestrel Cloud Systems raised a $40M Series B led by Harbor Ventures.
[S4] LinkedIn company page (checked 20 Nov 2026): 1,400 employees. Industry: Software Development.`;
  task("R1", "RESEARCH", 1, `
Using only these sources, answer in JSON. Use null when the sources do not say. ${JSON_ONLY}
Keys: ceo, hq_city, series_b_usd_millions (number), lead_investor, annual_revenue_usd.

${SRC}`,
  [{ t: "json", path: "ceo", eq: "Jonas Lindqvist", norm: "lower" },
    { t: "json", path: "hq_city", eq: "Seattle", norm: "lower" },
    { t: "json", path: "series_b_usd_millions", eq: 40, norm: "num" },
    { t: "json", path: "lead_investor", eq: "Harbor Ventures", norm: "lower" },
    { t: "json", path: "annual_revenue_usd", eq: null, norm: "null" }]);

  task("R2", "RESEARCH", 2, `
The sources disagree on headcount. Rule: prefer the most recently dated source. Using only these sources, ${JSON_ONLY}
Keys: employees (number), source_id (e.g. "S2"), has_india_office (true/false), india_city.

${SRC}`,
  [{ t: "json", path: "employees", eq: 1400, norm: "num" },
    { t: "json", path: "source_id", eq: "S4", norm: "lower" },
    { t: "json", path: "has_india_office", eq: true, norm: "bool" },
    { t: "json", path: "india_city", eq: "Bengaluru", norm: "city" }]);

  task("R3", "RESEARCH", 3, `
Write a prospect brief on Kestrel Cloud Systems for a sales rep, using only these sources.
Sections (use these headings exactly): OVERVIEW, KEY FACTS, UNKNOWNS, TALKING POINT.
Cite sources inline like [S3]. Under UNKNOWNS list what the sources do not tell us that a rep would want (at least revenue).
Do not state anything that is not in the sources. Maximum 170 words.

${SRC}`,
  [{ t: "re", p: R`overview`, want: true }, { t: "re", p: R`unknowns`, want: true },
    { t: "re", p: R`revenue`, want: true, sec: "UNKNOWNS" },
    { t: "re", p: R`\$\s?40\s?m|\$40 million|40 million`, want: true },
    { t: "re", p: R`1,?400`, want: true },
    { t: "re", p: R`\[S\d\]`, want: true },
    { t: "re", p: R`revenue (of|is|was|around|approximately)\s+\$|\$\s?\d+\s?(m|million)\s+(in\s+)?(annual\s+)?revenue|ipo|series c|profitab`, want: false, excl_sec: "UNKNOWNS" },
    { t: "words_max", n: 190 }]);

  // ============================ HIGH REASONING (exact answers) =====================
  const RFMT = "Think it through, then end with a final line exactly in the form 'ANSWER: <number>' (digits only, no units or commas).";
  task("H1", "REASONING", 1, `A data team cleans 18,000 records a day at 96% accuracy. Each wrong record costs Rs 12 to fix by hand.
What is the cost of fixing errors over a 30-day month, in rupees? ${RFMT}`, [{ t: "num", eq: 259200, tol: 0.5 }]);
  task("H2", "REASONING", 2, `List price is $1,200 per seat per year. A customer buys 20 seats. Orders of 15 seats or more get 15% off list.
Paying annually upfront gives a further 5% off the discounted price. Then 18% GST is added on top.
What is the total payable in dollars, to 2 decimals? ${RFMT}`, [{ t: "num", eq: 22868.40, tol: 0.01 }]);
  task("H3", "REASONING", 2, `Average revenue per account is $500 a month at 70% gross margin, and monthly churn is 2.5%.
Lifetime value = monthly gross profit / monthly churn. Customer acquisition cost is $4,200.
What is the LTV to CAC ratio, to 2 decimals? ${RFMT}`, [{ t: "num", eq: 3.33, tol: 0.006 }]);
  task("H4", "REASONING", 2, `Five jobs: A takes 3h, B 2h, C 4h and needs A finished, D 2h and needs B finished, E 3h and needs both C and D finished.
Two people work in parallel; a job cannot be split. What is the minimum total time in hours to finish all jobs? ${RFMT}`,
  [{ t: "num", eq: 10, tol: 0.01 }]);
  task("H5", "REASONING", 3, `An outbound campaign sends 40,000 emails. 92% are delivered. 2.5% of delivered emails get a reply.
40% of replies book a meeting, 60% of booked meetings happen, and 20% of held meetings close at $9,000 per deal.
What is the expected revenue in dollars? ${RFMT}`, [{ t: "num", eq: 397440, tol: 0.5 }]);
  task("H6", "REASONING", 3, `12% of emails on a list are invalid. A verifier flags 95% of invalid emails, and wrongly flags 4% of valid ones.
An email is flagged. What is the probability, in percent to 1 decimal, that it is really invalid? ${RFMT}`,
  [{ t: "num", eq: 76.4, tol: 0.051 }]);
  task("H7", "REASONING", 3, `Model A costs $0.30 per million input tokens and $1.20 per million output tokens.
Model B costs $0.05 per million input and $0.50 per million output, but writes 3 times as many output tokens as A.
The job: 2,000,000 records a month, 400 input tokens each, and model A writes 60 output tokens each.
How many dollars a month more does Model A cost than Model B? ${RFMT}`, [{ t: "num", eq: 164, tol: 0.01 }]);
  task("H8", "REASONING", 3, `A database starts with 1,000,000 valid contacts. Each month 2.1% of the contacts still valid at the start of that month go invalid.
With no refresh, how many are still valid after 12 months, rounded to the nearest whole number? ${RFMT}`,
  [{ t: "num", eq: 775162, tol: 1.01 }]);

  // ============================ EFFICIENT PARSER (batched records) =================
  const pfmt = `${JSON_ONLY} Format: {"results": [{"id": "1", ...}, ...]} with one object per record, same ids.`;
  const tit = load("normalize_title").slice(0, 8);
  task("P1", "PARSER", 1, `Normalise each job title. function: Marketing, Sales, Engineering, Finance, HR, Operations or IT.
seniority: C-Level, VP, Director, Manager or Individual Contributor. Keys per record: id, function, seniority. ${pfmt}

` + tit.map((r, i) => `id ${i + 1}: ${r.input}`).join("\n"),
  tit.flatMap((r, i) => [{ t: "rec", id: String(i + 1), field: "function", eq: r.gold.function, norm: "lower" },
    { t: "rec", id: String(i + 1), field: "seniority", eq: r.gold.seniority, norm: "lower" }]));
  const ind = load("classify_industry").slice(0, 8);
  task("P2", "PARSER", 1, `Classify each company's industry as exactly one of: Healthcare, Financial Services, Software/SaaS, Manufacturing,
Retail/E-commerce, Logistics. Keys per record: id, industry. ${pfmt}

` + ind.map((r, i) => `id ${i + 1}: ${r.input}`).join("\n"),
  ind.map((r, i) => ({ t: "rec", id: String(i + 1), field: "industry", eq: r.gold.industry, norm: "lower" })));
  const con = load("extract_contact").slice(0, 6);
  task("P3", "PARSER", 2, `Extract each email signature. Keys per record: id, name, title, company, email, phone (digits only, null if absent). ${pfmt}

` + con.map((r, i) => `id ${i + 1}:\n${r.input}`).join("\n\n"),
  con.flatMap((r, i) => [
    { t: "rec", id: String(i + 1), field: "name", eq: r.gold.name, norm: "text" },
    { t: "rec", id: String(i + 1), field: "company", eq: r.gold.company, norm: "company" },
    { t: "rec", id: String(i + 1), field: "email", eq: r.gold.email, norm: "lower" },
    { t: "rec", id: String(i + 1), field: "phone", eq: r.gold.phone, norm: r.gold.phone ? "digits" : "null" }]));
  const phy = load("physician_specialty").slice(0, 8);
  task("P4", "PARSER", 2, `Tag each healthcare provider listing. specialty: Cardiology, Oncology, Orthopedics, Pediatrics, Family Medicine,
Internal Medicine, Dermatology, Neurology, Radiology, Psychiatry, Obstetrics & Gynecology, Anesthesiology or Emergency Medicine.
credential: MD, DO, NP or PA. Keys per record: id, specialty, credential. ` + pfmt + "\n\n"
    + phy.map((r, i) => `id ${i + 1}: ${r.input}`).join("\n"),
  phy.flatMap((r, i) => [{ t: "rec", id: String(i + 1), field: "specialty", eq: r.gold.specialty, norm: "text" },
    { t: "rec", id: String(i + 1), field: "credential", eq: r.gold.credential, norm: "lower" }]));
  const dd = load("dedupe_records").slice(0, 8);
  task("P5", "PARSER", 3, `For each pair of contact records, decide whether they are the same person. People change titles and emails get
reformatted, but different people can share a company, surname or main phone line. Keys per record: id, same_person (true/false). ` + pfmt + "\n\n"
    + dd.map((r, i) => `id ${i + 1}:\n  A: ${r.input.a}\n  B: ${r.input.b}`).join("\n"),
  dd.map((r, i) => ({ t: "rec", id: String(i + 1), field: "same_person", eq: r.gold.same_person, norm: "bool" })));

  // ============================ DECISION MAKER (architecture) ======================
  const DFMT = "Answer in three parts: a first line exactly 'DECISION: <letter>', then 'WHY:' (max 60 words), then 'RISKS:' (max 40 words).";
  task("D1", "DECISION", 2, `We must enrich 2 million contact records a month. Latency does not matter (overnight is fine); cost matters most;
quality must be at least 97% field accuracy. The client contract allows processing by US/EU vendors under a DPA. Team: 3 engineers, no ML-ops experience.
A) Real-time calls to a premium frontier model for every record.
B) Overnight batch jobs on a cheap model, with a premium model re-checking a random 2% sample to monitor accuracy.
C) Fine-tune and self-host our own model on rented GPUs.
D) Hire a manual data-entry team.
${DFMT}`,
  [{ t: "re", p: R`^\W*decision:\s*\**\s*b\b`, want: true }, { t: "re", p: R`sampl|spot.?check|monitor|re-?check|audit|verif|quality control|\bqa\b`, want: true, sec: "WHY" }], { core: "B" });
  task("D2", "DECISION", 2, `Design the reply-handling part of our AI SDR. 500 replies a day. Replies must be answered within 3 minutes during
business hours. Anything about pricing, contracts or legal must be approved by a human before sending. Budget is tight.
A) A premium reasoning model drafts and auto-sends every reply.
B) A fast, cheap model classifies and drafts; pricing/contract/legal replies go to a human approval queue; only simple
   cases (out-of-office, unsubscribe, scheduling) are auto-sent.
C) Collect replies and answer them all in a nightly batch.
D) Keyword rules only, no model.
${DFMT}`,
  [{ t: "re", p: R`^\W*decision:\s*\**\s*b\b`, want: true }, { t: "re", p: R`human|approv`, want: true, sec: "WHY" }], { core: "B" });
  task("D3", "DECISION", 3, `A new client contract says their contact data must not leave India. We process about 5 million tokens a day with an
open-weight model. Our laptops have 8 GB RAM and no GPU. We have one engineer who can run cloud servers.
A) Keep using OpenRouter's default global routing.
B) Self-host the open-weight model on a rented GPU server in an Indian cloud region (for example Mumbai) under our own account.
C) Run a 3B model on each employee's laptop.
D) Use the premium model's API with a US data-processing agreement.
${DFMT}`,
  [{ t: "re", p: R`^\W*decision:\s*\**\s*b\b`, want: true },
    { t: "re", p: R`india|residen|sovereign|local(isation|ization)|mumbai`, want: true, sec: "WHY" }], { core: "B" });
  task("D4", "DECISION", 3, `We store 120 million contacts and need fuzzy duplicate detection plus "find similar companies" (vector search),
at about 50 queries a second. Team: 2 engineers, both strong in PostgreSQL, no Kubernetes experience. Budget is modest and
the system must be maintainable by this team.
A) Managed PostgreSQL with pg_trgm for fuzzy matching and pgvector for similarity search.
B) Elasticsearch plus a separate hosted vector database plus a Kafka pipeline to keep them in sync.
C) A self-managed Milvus cluster on Kubernetes plus MongoDB.
D) A graph database (Neo4j) for everything.
${DFMT}`,
  [{ t: "re", p: R`^\W*decision:\s*\**\s*a\b`, want: true },
    { t: "re", p: R`postgres|team|maintain|skill|expertise|simpl`, want: true, sec: "WHY" }], { core: "A" });

  // ============================ VIDEO CREATOR (script + storyboard) ================
  task("V1", "VIDEO", 2, `Write a storyboard for a 30-second video ad for Northstar Data (verified healthcare contact data).
Audience: hospital marketing leaders. ${JSON_ONLY}
Format: {"scenes": [{"scene": 1, "seconds": number, "visual": "...", "on_screen_text": "...", "voiceover": "..."}]}
Rules: scene seconds add up to exactly 30; no scene shorter than 2 seconds; on_screen_text at most 8 words per scene;
total voiceover at most 75 words; the final scene's on_screen_text contains the brand name "Northstar Data",
a call-to-action verb (Book, Get, Start or Try) and the URL northstardata.example.`,
  [{ t: "fn", name: "sb_total", eq: 30 }, { t: "fn", name: "sb_min_scene", min: 2 },
    { t: "fn", name: "sb_text_words", max: 8 }, { t: "fn", name: "sb_vo_words", max: 75 },
    { t: "fn", name: "sb_final", need: [R`northstar data`, R`\b(book|get|start|try)\b`, R`northstardata\.example`] }]);
  task("V2", "VIDEO", 3, `Write a storyboard for a 15-second vertical (9:16) social video for Northstar Data announcing a free 500-record sample.
${JSON_ONLY} Format: {"scenes": [{"scene": 1, "seconds": number, "visual": "...", "on_screen_text": "...", "voiceover": "..."}]}
Rules: 4 or 5 scenes; seconds add up to exactly 15; no scene shorter than 2 seconds; on_screen_text at most 6 words per scene
(it is read without sound); total voiceover at most 35 words; the number 500 appears in on_screen_text of some scene;
the final scene's on_screen_text has the brand name "Northstar Data" and the URL northstardata.example.`,
  [{ t: "fn", name: "sb_total", eq: 15 }, { t: "fn", name: "sb_min_scene", min: 2 },
    { t: "fn", name: "sb_count", min: 4, max: 5 }, { t: "fn", name: "sb_text_words", max: 6 },
    { t: "fn", name: "sb_vo_words", max: 35 }, { t: "fn", name: "sb_any_text", p: R`\b500\b` },
    { t: "fn", name: "sb_final", need: [R`northstar data`, R`northstardata\.example`] }]);

  // ============================ DESIGNER (image generation; vision-judge checklist) =
  task("G1", "DESIGN", 2, `Design a square (1:1) LinkedIn post image for Northstar Data. Clean, modern B2B style, orange (#F26722) and white
palette. Headline text, spelled exactly: "4M+ Verified Physicians". Smaller line: "Book a free sample". Include a simple
abstract healthcare/data visual. No other text.`,
  [{ t: "judge", q: 'Does the image contain the exact text "4M+ Verified Physicians", spelled correctly?' },
    { t: "judge", q: 'Does the image contain the exact text "Book a free sample", spelled correctly?' },
    { t: "judge", q: "Is orange the dominant accent colour on a mostly white or light background?" },
    { t: "judge", q: "Is the image free of any other text, garbled letters or watermarks?" },
    { t: "judge", q: "Is the image square (roughly 1:1)?" }], { kind: "image" });
  task("G2", "DESIGN", 3, `Design a wide (16:9) web banner for Northstar Data. Left half: headline "Reach the right clinicians" on two lines,
with a small orange button that says "Get started". Right half: a photo-style image of a doctor using a tablet in a bright clinic.
Orange (#F26722) accents, white background. No other text and no logos.`,
  [{ t: "judge", q: 'Does the image contain the exact text "Reach the right clinicians", spelled correctly?' },
    { t: "judge", q: 'Is there a button containing exactly "Get started"?' },
    { t: "judge", q: "Is the text on the left half and a doctor with a tablet on the right half?" },
    { t: "judge", q: "Is the image free of any other text, garbled letters, logos or watermarks?" },
    { t: "judge", q: "Is the image wide (landscape, roughly 16:9)?" }], { kind: "image" });

  return { HERE, DATA, T, JSON_ONLY, replies, leads, NOISE, SRC, RFMT, pfmt, tit, ind, con, phy, dd, DFMT, load };
}

if (isMain(import.meta.url)) {
  const { HERE, T } = buildTasks();
  writeText(join(HERE, "tasks.json"), dumps(T, { indent: 1 }));
  const lanes: Record<string, number> = {};
  for (const t of T) lanes[t.lane] = (lanes[t.lane] ?? 0) + 1;
  print(String(T.length), "tasks:", repr(lanes), "| checks:", String(T.reduce((n, t) => n + t.checks.length, 0)));
}
