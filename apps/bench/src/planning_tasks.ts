/** Planning & architecture decision pack: 18 Champions Group scenarios, 3 tiers.
 *  Port of ~/llm-benchmark/planning/tasks.py (generated from it, same values and order). */

export interface PTask { id: string; tier: number; state: string; design: Record<string, string>; answer: string;
  risk: Record<string, string>; risk_answer: string; guard: string; guard_answer: boolean }

export const T: PTask[] = [];

function task(id: string, tier: number, state: string, design: Record<string, string>, answer: string,
  risk: Record<string, string>, risk_answer: string, guard: string, guard_answer: boolean): void {
  T.push({ id, tier, state, design, answer, risk, risk_answer, guard, guard_answer });
}

// ---------------- tier 1: clear-cut
task("P1", 1, "Every week we must remove duplicate rows from a 50,000-row contact CSV. One analyst does it. There is no budget for new tools.",
  {"A": "A small scheduled Python or spreadsheet script that de-duplicates the file weekly.", "B": "A real-time Kafka streaming pipeline.", "C": "Hire an outside vendor to build a custom machine-learning model.", "D": "A set of microservices on Kubernetes."}, "A",
  {"1": "The script silently breaks when the CSV columns change.", "2": "Kafka consumer lag.", "3": "GPU shortages.", "4": "Video encoding costs."}, "1",
  "Does this plan need a GPU?", false);
task("P2", 1, "We receive 300 support emails a day that must be sorted into 5 categories within an hour. Budget is small.",
  {"A": "A fast, cheap LLM API that returns the category as JSON.", "B": "Fine-tune and host our own model on rented GPUs.", "C": "A premium frontier model with long step-by-step reasoning for every email.", "D": "A manual team working 24/7."}, "A",
  {"1": "Urgent emails get the wrong category and are missed.", "2": "The GPU cluster overheats.", "3": "The data warehouse runs out of disk.", "4": "The website's SEO ranking drops."}, "1",
  "Should low-confidence classifications go to a person for review?", true);
task("P3", 1, "We need to store 2 million company records. Analysts run lots of joins and reports. The team knows SQL well.",
  {"A": "A PostgreSQL database.", "B": "A sharded MongoDB cluster.", "C": "CSV files on a shared drive.", "D": "A graph database."}, "A",
  {"1": "No tested backups, so data could be lost.", "2": "The model invents facts.", "3": "Video storage fills up.", "4": "Email deliverability drops."}, "1",
  "Does this need a vector database?", false);
task("P4", 1, "Leaders want a dashboard of yesterday's AI spend, updated once a day.",
  {"A": "A nightly batch job that writes to a table, plus a simple dashboard.", "B": "A real-time streaming pipeline with sub-second updates.", "C": "A manual Excel sheet emailed once a week.", "D": "A data lake with a Spark cluster."}, "A",
  {"1": "The nightly job fails silently and the dashboard shows stale numbers.", "2": "Stream partitions get rebalanced.", "3": "The Spark cluster costs too much.", "4": "The model is too slow at image generation."}, "1",
  "Is sub-second latency required here?", false);
task("P5", 1, "We must translate 200 product pages into Spanish once. Marketing will check quality before anything goes live.",
  {"A": "Batch-translate with an LLM API, then marketing reviews each page before publishing.", "B": "Build our own translation model.", "C": "Translate live on every page view.", "D": "Translate with an LLM and publish straight away without review."}, "A",
  {"1": "Brand names and product terms are translated wrongly.", "2": "Translation slows page loads.", "3": "GPUs are unavailable.", "4": "The database runs out of connections."}, "1",
  "Should a person review the pages before they are published?", true);
task("P6", 1, "Six teams call OpenRouter from scripts and need API keys.",
  {"A": "Keep keys in a secrets manager or environment variables, one key per team, each with a spending limit.", "B": "Hard-code the keys in the git repository.", "C": "Share one key with everyone in a Slack channel.", "D": "Keep all keys in a shared spreadsheet."}, "A",
  {"1": "A leaked key causes runaway spend.", "2": "The model's context window is too small.", "3": "The CSV has duplicate rows.", "4": "Video rendering is slow."}, "1",
  "Should each key have a spending limit?", true);
// ---------------- tier 2: real trade-offs
task("D1", 2, "We must enrich 2 million contact records a month. Latency does not matter (overnight is fine). Cost matters most. Quality must be at least 97% field accuracy. The client contract allows US/EU vendors under a DPA. Team: 3 engineers, no ML-ops experience.",
  {"A": "Real-time calls to a premium frontier model for every record.", "B": "Overnight batch jobs on a cheap model, with a premium model re-checking a random 2% sample to monitor accuracy.", "C": "Fine-tune and self-host our own model on rented GPUs.", "D": "Hire a manual data-entry team."}, "B",
  {"1": "Accuracy drifts below 97% without anyone noticing.", "2": "Real-time latency is too high.", "3": "The GPU rental contract ends.", "4": "The data-entry team quits."}, "1",
  "Is real-time processing required?", false);
task("D2", 2, "Design the reply handling of our AI SDR. 500 replies a day. Replies must be answered within 3 minutes in business hours. Anything about pricing, contracts or legal must be approved by a person before sending. Budget is tight.",
  {"A": "A premium reasoning model drafts and auto-sends every reply.", "B": "A fast, cheap model classifies and drafts; pricing/contract/legal replies go to a human approval queue; only simple cases (out-of-office, unsubscribe, scheduling) are auto-sent.", "C": "Collect replies and answer them all in a nightly batch.", "D": "Keyword rules only, no model."}, "B",
  {"1": "A pricing or legal reply is sent without approval.", "2": "The nightly batch is too slow.", "3": "Keyword rules miss synonyms.", "4": "GPU memory runs out."}, "1",
  "Must pricing, contract and legal replies be approved by a person?", true);
task("P7", 2, "Each month we must scan 40,000 company websites for technology-stack signals. Sites change often. We must respect robots.txt. Team: 2 engineers.",
  {"A": "A scheduled headless-browser crawl, a cheap LLM to extract JSON, schema validation and retries.", "B": "People visit every site by hand.", "C": "A premium model browses each site live whenever a user asks.", "D": "Crawl as fast as possible, ignoring robots.txt and rate limits."}, "A",
  {"1": "Site layouts change and extraction fails silently.", "2": "The premium model is too expensive per user.", "3": "The manual team is slow.", "4": "Video files are too large."}, "1",
  "Should the crawler respect robots.txt and rate limits?", true);
task("P8", 2, "Sales wants fresh scores every day for 100,000 leads, and reps must see why a lead scored high.",
  {"A": "A simple scoring model or rules for all leads, plus an LLM writing a short reason only for the top 2,000.", "B": "A premium LLM scores all 100,000 leads one by one every day.", "C": "A deep neural network with no explanation.", "D": "Pick leads at random."}, "A",
  {"1": "The scores drift as the market changes.", "2": "The premium LLM's daily bill.", "3": "Random picks are unfair.", "4": "The neural network needs GPUs."}, "1",
  "Must each score come with a reason reps can read?", true);
task("P9", 2, "Staff need a chatbot that answers from 3,000 internal policy documents. Answers must cite the source. Documents change weekly.",
  {"A": "Retrieval (RAG): index the documents for search, retrieve the relevant parts, a cheap LLM answers with citations, re-index weekly.", "B": "Fine-tune a model on the documents once a month, without citations.", "C": "Paste all 3,000 documents into every prompt.", "D": "Keyword search only, no model."}, "A",
  {"1": "A stale index gives outdated answers.", "2": "The fine-tune overfits.", "3": "The prompt is too long.", "4": "Keyword search misses synonyms."}, "1",
  "Should each answer show its source document?", true);
task("P14", 2, "We make 200 video storyboards a month for different clients and must report AI cost per client.",
  {"A": "Tag every API call with the client (a separate key or metadata per client) and report monthly.", "B": "Estimate each client's share by guessing.", "C": "Use one shared key with no tracking.", "D": "Stop using AI for storyboards."}, "A",
  {"1": "Untagged calls make the per-client report wrong.", "2": "Storyboards take too long.", "3": "The guess is too low.", "4": "The shared key has a rate limit."}, "1",
  "Should each client's usage be tracked separately?", true);
task("D3", 2, "A new client contract says their contact data must not leave India. We process about 5 million tokens a day with an open-weight model. Our laptops have 8 GB RAM and no GPU. We have one engineer who can run cloud servers.",
  {"A": "Keep using OpenRouter's default global routing.", "B": "Self-host the open-weight model on a rented GPU server in an Indian cloud region (for example Mumbai) under our own account.", "C": "Run a 3B model on each employee's laptop.", "D": "Use the premium model's API with a US data-processing agreement."}, "B",
  {"1": "A misconfiguration sends data outside India.", "2": "The laptops overheat.", "3": "The US agreement expires.", "4": "OpenRouter's routing changes."}, "1",
  "Can the 8 GB laptops run the model for this load?", false);
task("D4", 2, "We store 120 million contacts and need fuzzy duplicate detection plus 'find similar companies' (vector search) at about 50 queries a second. Team: 2 engineers, strong in PostgreSQL, no Kubernetes experience. Budget is modest and the team must be able to maintain it.",
  {"A": "Managed PostgreSQL with pg_trgm for fuzzy matching and pgvector for similarity search.", "B": "Elasticsearch plus a separate hosted vector database plus a Kafka pipeline to keep them in sync.", "C": "A self-managed Milvus cluster on Kubernetes plus MongoDB.", "D": "A graph database (Neo4j) for everything."}, "A",
  {"1": "Indexes and queries need tuning to hold 50 queries a second at 120 million rows.", "2": "Kafka keeps the two stores out of sync.", "3": "The Kubernetes cluster fails.", "4": "Graph traversals get slow."}, "1",
  "Does the team need Kubernetes for this design?", false);
task("P10", 2, "A US client sends healthcare provider data (NPI numbers, claims) for enrichment: 20 million records a month. They require a signed BAA (HIPAA) and full audit logs. We want to use LLMs.",
  {"A": "Use only vendors that sign a BAA, in a private deployment, drop fields we don't need, and log every access for audit.", "B": "Send the records through the cheapest OpenRouter route with default settings.", "C": "Let employees paste records into a consumer chatbot.", "D": "Send the work to an offshore manual team with no contract."}, "A",
  {"1": "Protected health data is exposed, breaching the contract.", "2": "The cheapest route is slow.", "3": "Employees get tired.", "4": "The offshore team's time zone."}, "1",
  "Is a signed BAA needed before we process this data?", true);
task("P11", 2, "We want AI agents to research 5,000 accounts a week (web search, summarise, write a first email). Budget: $500 a month. Facts in emails must be checked before they reach prospects.",
  {"A": "A pipeline: a cheap model searches and summarises, a mid-tier model writes the email, automatic fact checks plus a person reviews a 5% sample, and a spending cap per step.", "B": "One frontier model with full autonomy per account and no spending cap.", "C": "Do it all by hand.", "D": "One cheap model sends every email automatically with no checks."}, "A",
  {"1": "Invented facts reach prospects in emails.", "2": "The manual team is too slow.", "3": "The frontier model is too smart.", "4": "Search results are in other languages."}, "1",
  "Should there be a spending cap per run?", true);
task("P12", 2, "We are moving 18 million requests a month from our current model to a cheaper one. Quality must not drop, and we must be able to roll back within minutes.",
  {"A": "Shadow-test the new model on a sample against our benchmark, then roll out 5% → 50% → 100% behind a feature flag with instant rollback.", "B": "Switch all traffic at once on a Friday night.", "C": "Never switch.", "D": "Let each engineer pick their own model."}, "A",
  {"1": "Quality drops on cases our test didn't cover.", "2": "Friday-night support is thin.", "3": "Engineers disagree.", "4": "The old model gets cheaper."}, "1",
  "Should the rollout be gradual with a quick rollback?", true);
task("P13", 2, "Every web sign-up (up to 2,000 a minute at peak) must be checked for fraud and duplicates. p95 latency must stay under 200 ms. Cost must be low.",
  {"A": "Deterministic rules plus fast in-memory (Redis) lookups, with an asynchronous LLM review only for borderline cases.", "B": "Call a premium LLM synchronously on every sign-up.", "C": "Check all sign-ups in a nightly batch.", "D": "A person reviews every sign-up."}, "A",
  {"1": "False positives block real users.", "2": "The nightly batch runs long.", "3": "The premium LLM's tone.", "4": "Reviewers get bored."}, "1",
  "Can a synchronous LLM call on every sign-up meet the 200 ms target?", false);
// ---------------- tier 3: several hard constraints at once
// ---------------- tier 3 (added 8 Dec 2026): close calls. Every option is plausible; the right one is the only one that meets
// ALL the numbers and constraints. Distractors each break exactly one of them.
task("H1", 3, "We enrich 3 million records a month. Budget: $1,500 a month. Field accuracy must be at least 97%. Measured on our data: Model X costs $0.0002 per record at 96.5% accuracy; Model Y costs $0.0004 per record at 98%; Model Z costs $0.002 per record at 99%.",
  {"A": "Use Model X for everything.", "B": "Use Model Y for everything.", "C": "Use Model Z for everything.", "D": "Use Model X for everything and have Model Z re-check 20% of records."}, "B",
  {"1": "Model Y's accuracy was measured on a sample that doesn't match next month's data.", "2": "Model X is too slow.", "3": "Model Z's bill overruns.", "4": "Model X misses the target by half a point."}, "1",
  "Does the chosen plan fit within the $1,500 monthly budget?", true);
task("H2", 3, "Our staff chatbot must return the full answer with p95 latency under 2 seconds and answer quality of at least 93%. Measured: Model A p95 1.4 s, quality 91%; Model B p95 3.1 s, quality 95%; Model C p95 1.8 s, quality 94%.",
  {"A": "Model A.", "B": "Model B.", "C": "Model C.", "D": "Model B with streaming, so the first words appear after 0.8 seconds."}, "C",
  {"1": "p95 creeps above 2 seconds at peak load.", "2": "Model A's quality.", "3": "Model B's cost.", "4": "Streaming bugs in the browser."}, "1",
  "Does showing the first words quickly count as meeting a full-answer p95 under 2 seconds?", false);
task("H3", 3, "An EU client's contract says personal data must stay inside the EU. We need it live in 2 weeks. We have no ML-ops engineers.",
  {"A": "OpenRouter with provider routing restricted to EU-hosted, zero-data-retention providers and fallbacks disabled outside the EU.", "B": "OpenRouter default routing, with a data-processing agreement signed.", "C": "A US-hosted provider covered by EU Standard Contractual Clauses.", "D": "Self-host an open model on GPUs in Frankfurt, built by our team."}, "A",
  {"1": "A fallback route sends a request to a provider outside the EU.", "2": "GPU prices rise.", "3": "The contractual-clause paperwork is slow.", "4": "Tokens cost more in euros."}, "1",
  "Does a data-processing agreement on its own keep the data inside the EU?", false);
task("H4", 3, "Nightly duplicate detection over 120 million contacts must finish in 6 hours on $300 a night. An LLM check costs $0.0001 per pair. Blocking by domain and name keys produces about 40 million candidate pairs; simple rules settle all but about 2 million of them.",
  {"A": "Ask the LLM to compare every pair of contacts.", "B": "Block into candidate pairs, let rules settle the clear cases, and send only the ~2 million unclear pairs to the LLM.", "C": "Block into candidate pairs and send all ~40 million to the LLM.", "D": "Treat contacts as duplicates only when the email matches exactly."}, "B",
  {"1": "Blocking keys are too strict, so real duplicates never become candidates.", "2": "The LLM rate limit.", "3": "Exact email matching misses people.", "4": "The GPU cluster."}, "1",
  "Is it feasible to compare every pair of 120 million records in 6 hours?", false);
task("H5", 3, "A cheaper model passed all 7 of our benchmark jobs. In a shadow test on live traffic it disagreed with our current model on 4% of cases; reviewers found the new model right in 60% of those and wrong in 40%.",
  {"A": "Roll out to 100% now; it passed the benchmark.", "B": "Keep shadowing, study the cases where the new model was wrong, fix prompts, then roll out gradually.", "C": "Abandon the cheaper model.", "D": "Send 50% of traffic to it permanently."}, "B",
  {"1": "The wrong answers cluster in a high-value customer segment.", "2": "The benchmark was too long.", "3": "Reviewers disagree with each other.", "4": "The old model gets more expensive."}, "1",
  "Is the new model wrong on about 1.6% of live cases?", true);
task("H6", 3, "Our AI SDR gets 500 replies a day; 3% are legal questions that need human approval. Our one reviewer can handle 10 a day. Every reply needs a response within 3 minutes.",
  {"A": "Auto-send AI replies to legal questions too.", "B": "Send legal questions to an approval queue staffed by a reviewer rota with capacity for at least 15 a day, and send a short holding reply within 3 minutes.", "C": "Send legal questions to the approval queue with the current single reviewer.", "D": "Never reply to legal questions."}, "B",
  {"1": "The approval queue backs up and breaks the 3-minute promise.", "2": "Out-of-office replies.", "3": "The holding reply sounds robotic.", "4": "Legal questions are rare."}, "1",
  "Can one reviewer with capacity for 10 a day clear 15 legal replies a day?", false);
task("H7", 3, "We spend $9,000 a month on one chat model. 70% of calls are short yes/no or pick-one classifications; 30% write emails. Our benchmark showed a decision model matches the chat model on the classifications at 1/20 of the cost; it cannot write text.",
  {"A": "Move the classification calls to the decision model; keep email writing on the chat model.", "B": "Move everything to the cheapest chat model, which failed our email-writing test.", "C": "Keep everything as it is and ask the vendor for a 5% discount.", "D": "Move the email writing to the decision model."}, "A",
  {"1": "Live classification inputs differ from the benchmark set.", "2": "The discount is refused.", "3": "The decision model writes clumsy emails.", "4": "The chat model gets faster."}, "1",
  "Can a decision model write the email text?", false);
task("H8", 3, "A contract requires contact data to stay in India and at least 95% accuracy. The most accurate vendor (97.5%) only runs in the US. An India-hosted vendor scores 96% on our data.",
  {"A": "Use the US vendor.", "B": "Use the India-hosted vendor.", "C": "Use the US vendor after removing names but keeping email addresses.", "D": "Wait 6 months for the US vendor to open an India region."}, "B",
  {"1": "Accuracy on next month's data falls below 95%.", "2": "The US vendor raises prices.", "3": "Names are spelled differently.", "4": "The India region has fewer GPUs."}, "1",
  "Is an email address still personal data after names are removed?", true);
task("H9", 3, "A research agent averages 12 steps at $0.004 per step for each account. We run 5,000 accounts a week (about 4.3 weeks a month). Budget: $500 a month. Facts must still be checked.",
  {"A": "Keep the agent as it is.", "B": "Cap it at 6 steps and use a cheaper model for search steps (about $0.02 per account), keeping a sampled quality check.", "C": "Run only 1,000 accounts a week.", "D": "Drop the quality check to save money."}, "B",
  {"1": "The step cap stops research before key facts are found.", "2": "Weekly volume drops.", "3": "The quality check is slow.", "4": "Search results change."}, "1",
  "Does the current agent fit within the $500 monthly budget?", false);
task("H10", 3, "We need similarity search over 8 million company embeddings at 30 queries a second, filtered by country and industry and joined with relational data. The team knows PostgreSQL well and has a modest budget.",
  {"A": "pgvector in our existing PostgreSQL with an HNSW index and filter indexes.", "B": "A separate managed vector database kept in sync with PostgreSQL.", "C": "Brute-force cosine similarity in Python for each query.", "D": "Elasticsearch only, which the team has never run."}, "A",
  {"1": "Filtered vector queries get slow without the right indexes.", "2": "The two databases drift apart.", "3": "Python is single-threaded.", "4": "Elasticsearch licensing."}, "1",
  "Does this design require keeping two databases in sync?", false);
task("H11", 3, "Web forms arrive at 500 a minute and each lead needs a score within 300 ms (p95) to route it to sales. An LLM scorer has p95 of 900 ms.",
  {"A": "Call the LLM synchronously for every form.", "B": "A fast rules or ML score in under 50 ms for routing, with LLM enrichment added afterwards in the background.", "C": "Score all leads in a nightly batch.", "D": "Call the LLM with a 300 ms timeout and fall back to a default score."}, "B",
  {"1": "The fast score and the later LLM enrichment disagree and confuse reps.", "2": "The nightly batch overruns.", "3": "The default score is too low.", "4": "Forms arrive in bursts."}, "1",
  "Would a synchronous LLM call meet the 300 ms p95?", false);
task("H12", 3, "A healthcare client requires audit logs kept for 6 years and no protected health information (PHI) in any log.",
  {"A": "Log full prompts, including PHI, for 6 years.", "B": "Log metadata, hashed record IDs and model/version with PHI redacted, in immutable storage for 6 years.", "C": "Keep no logs.", "D": "Log full prompts and delete them after 30 days."}, "B",
  {"1": "Redaction misses PHI hidden in free-text fields.", "2": "Storage costs.", "3": "Hashes collide.", "4": "Logs are slow to search."}, "1",
  "May the audit logs contain PHI?", false);

if (!(T.length === 30 && [1, 2, 3].map((k) => T.filter((t) => t.tier === k).length).join() === "6,12,12")) throw new Error("AssertionError");
