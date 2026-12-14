import { Link } from "react-router";
import { money, pct, short } from "../lib/format";
import type { BigPlanView, PlanModel, PlanTask } from "../lib/types";

const rank = (R: PlanModel[], m: PlanModel) => {
  const k = R.findIndex((x) => x.passed === m.passed && x.score === m.score);
  return (R.filter((x) => x.passed === m.passed && x.score === m.score).length > 1 ? "=" : "") + (k + 1);
};

function cellClass(t: PlanTask) { return t.status !== "graded" ? "na" : t.passed ? "ok" : t.broken?.length ? "bad" : "mid"; }

/** The 12-plan ranking: one row per model, one square per plan (click a square to read that plan). */
export function PlanTable({ b }: { b: BigPlanView }) {
  const R = b.models.filter((m) => m.graded), titles = b.task_titles ?? {};
  const maxP = Math.max(...R.map((m) => m.usd_per_plan), 1e-9);
  const top = R[0];
  return (
    <div className="plan">
      <p className="small muted">12 long written plans a manager would ask for (hiring, org design, roadmap, architecture, cost cuts, migrations). Two judges from different labs
        ({(b.judges ?? []).map(short).join(" and ")}) check every plan against an 8-point checklist and its hard limits. A plan passes at 7 of 8 with no limit broken.</p>
      <div className="plan-t" role="table" aria-label="Planning benchmark">
        <div className="plan-r head small" role="row">{["#", "Model", "12 plans (click to read)", "Checklist", "Cost per plan", "Verdict"].map((h) => <span key={h} role="columnheader">{h}</span>)}</div>
        {R.map((m, i) => {
          const joint = top && m.passed === top.passed && m.score === top.score;
          return (
            <div key={m.model} className={"plan-r" + (m.passed < m.tasks / 2 ? " dim" : "")} role="row" style={{ ["--i" as string]: i }}>
              <span className="rk-n" role="cell">{rank(R, m)}</span>
              <span className="rk-m" role="cell"><b>{short(m.model)}</b><small>{m.model.split("/")[0]} · {m.median_words ?? "—"} words · {m.median_s ?? "—"}s</small></span>
              <span className="cells" role="cell">
                {m.per_task.map((t) => (
                  <Link key={t.task} to={`/tests/planning/${t.task}?model=${encodeURIComponent(m.model)}`} className={"cell " + cellClass(t)}
                    title={`${titles[t.task] ?? t.task}\n${t.score != null ? pct(t.score) + " of checklist" : t.status}${t.broken?.length ? "\nBroke: " + t.broken.join("; ") : ""}${t.missed?.length ? "\nMissed: " + t.missed.join("; ") : ""}\nClick to read this plan`}
                    aria-label={`${titles[t.task] ?? t.task}: ${t.passed ? "passed" : t.status === "graded" ? "failed" : t.status}`} />
                ))}
              </span>
              <span className="bar" role="cell"><i style={{ width: pct(m.score ?? 0) }} /><small>{pct(m.score)}</small></span>
              <span className="bar grey" role="cell"><i style={{ width: `${(100 * m.usd_per_plan) / maxP}%` }} /><small>{money(m.usd_per_plan, 3)}</small></span>
              <span className={"verdict " + (joint ? "best" : m.passed === m.tasks ? "keep" : "")} role="cell">
                <b>{joint ? (R.filter((x) => x.passed === top!.passed && x.score === top!.score).length > 1 ? "★ Joint best" : "★ Best plans") : m.passed === m.tasks ? "✓ Passes all" : `${m.passed}/${m.tasks} passed`}</b>
                <small>{m.per_task.some((t) => t.broken?.length) ? `broke a hard limit in ${m.per_task.filter((t) => t.broken?.length).length}` : `${pct(m.score)} of checklist`}</small>
              </span>
            </div>
          );
        })}
      </div>
      <p className="small muted">Judges are flagships too, so family bias is possible; an item counts fully only when both judges agree. One run per model so far.</p>
    </div>
  );
}

/** The answer first: which model to use, an equally good one, a cheaper one with its slip, which to avoid, and the best per area. */
export function PlanVerdict({ b }: { b: BigPlanView }) {
  const R = b.models.filter((m) => m.graded);
  if (!R.length) return null;
  const titles = b.task_titles ?? {}, areas = b.task_areas ?? {};
  const same = (x: PlanModel, y: PlanModel) => x.passed === y.passed && x.score === y.score;
  const top = R.filter((m) => same(m, R[0]!)).sort((x, y) => x.usd_per_plan - y.usd_per_plan);
  const use = top[0]!, also = top.slice(1);
  const budget = R.filter((m) => !top.includes(m) && m.passed >= m.tasks - 1 && m.usd_per_plan < use.usd_per_plan).sort((x, y) => x.usd_per_plan - y.usd_per_plan)[0];
  const weak = R.filter((m) => m.passed < m.tasks / 2);
  const miss = (m: PlanModel) => m.per_task.filter((t) => !t.passed).map((t) => `${titles[t.task] ?? t.task}${t.broken?.length ? " (broke a hard limit)" : ""}`);
  const byArea = [...new Set(Object.values(areas))].filter(Boolean).map((a) => {
    const ids = Object.keys(areas).filter((k) => areas[k] === a);
    const best = R.map((m) => { const ts = m.per_task.filter((t) => ids.includes(t.task));
      return { m, ok: ts.every((t) => t.passed), avg: ts.reduce((x, t) => x + (t.score ?? 0), 0) / Math.max(1, ts.length) }; })
      .filter((x) => x.ok).sort((x, y) => y.avg - x.avg || x.m.usd_per_plan - y.m.usd_per_plan)[0];
    return { a, n: ids.length, best };
  });
  return (
    <div className="bv-wrap">
      <div className="bv-grid">
        <div className="bv use"><span className="bv-k">Use this</span><b>{short(use.model)}</b><p>{use.passed}/{use.tasks} plans passed · {pct(use.score)} of the checklist</p><p>{money(use.usd_per_plan, 3)} a plan · about {Math.round(use.median_s ?? 0)}s to write</p></div>
        {also.length > 0 && <div className="bv also"><span className="bv-k">Equally good</span><b>{also.map((m) => short(m.model)).join(", ")}</b>{also.map((m) => <p key={m.model}>{money(m.usd_per_plan, 3)} a plan ({(m.usd_per_plan / use.usd_per_plan).toFixed(1)}× the price), {m.median_words ?? "?"} words</p>)}</div>}
        {budget && <div className="bv budget"><span className="bv-k">Cheaper, one slip</span><b>{short(budget.model)}</b><p>{budget.passed}/{budget.tasks} plans · {money(budget.usd_per_plan, 3)} a plan</p><p>Missed: {miss(budget).join("; ")}. Have a person check that kind of plan.</p></div>}
        {weak.length > 0 && <div className="bv weak"><span className="bv-k">Not for planning</span><b>{weak.map((m) => short(m.model)).join(", ")}</b><p>Passed only {weak.map((m) => m.passed).join(" and ")} of {weak[0]!.tasks} plans. Fine for small tasks, not for plans.</p></div>}
      </div>
      {byArea.length > 0 && <div className="bv-areas"><span className="bv-k">Best by kind of plan</span>
        <div className="bv-chips">{byArea.map((x) => <span key={x.a} className={"bv-chip" + (x.best ? "" : " none")}><small>{x.a} · {x.n} plan{x.n > 1 ? "s" : ""}</small><b>{x.best ? short(x.best.m.model) : "no model passed all"}</b>{x.best && <em>{pct(x.best.avg)} · {money(x.best.m.usd_per_plan, 3)}</em>}</span>)}</div></div>}
      <p className="small muted">One run per model so far. Before a team relies on it, the top three get 3 runs each (about $20).</p>
    </div>
  );
}
