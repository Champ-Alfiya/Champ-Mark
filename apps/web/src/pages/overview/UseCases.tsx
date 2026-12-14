import { useSearchParams } from "react-router";
import type { BigPlanView, FrontendView, Lane, ModelInfo } from "../../lib/types";
import { money, short } from "../../lib/format";

export const GROUP: Record<string, string> = { SDR: "Data team", SCRAPER: "Data", RESEARCH: "Research", REASONING: "Reasoning", PARSER: "Data", DECISION: "Engineering", VIDEO: "Content" };

/** Tiles open their ranking through the URL (?sheet=LANE), so Back closes it and links can be shared. */
export function useOpenSheet() {
  const [, setParams] = useSearchParams();
  return (lane: string) => setParams({ sheet: lane }, { preventScrollReset: true });
}

const passing = (L: Lane) => L.models.filter((m) => m.passed && !m.reference).sort((a, b) => a.usd_per_task - b.usd_per_task);

export function UseCases({ lanes, models, bigplan, frontend }: { lanes: Lane[]; models: ModelInfo[]; bigplan?: BigPlanView; frontend?: FrontendView }) {
  const open = useOpenSheet();
  const spend = new Map(models.filter((m) => m.usage).map((m) => [m.id, m.usage!.usd]));
  return (
    <section className="section" aria-labelledby="uc-title">
      <div className="section-head">
        <h2 id="uc-title">Use cases</h2>
        <p className="muted small">{lanes.length} jobs benchmarked, plus planning and frontend design. Click one to see its full ranking.</p>
      </div>
      <div className="uc-grid">
        {lanes.map((L, i) => {
          const ps = passing(L), best = ps[0], max = Math.max(...ps.slice(0, 3).map((m) => m.usd_per_task), 1e-9);
          const ours = L.models.filter((m) => spend.has(m.model) && !m.reference);
          return (
            <button key={L.lane} type="button" className="tile uc" data-lane={L.lane} style={{ ["--i" as string]: i }} onClick={() => open(L.lane)}>
              <span className="kicker">{GROUP[L.lane] ?? "Other"}</span>
              <strong className="uc-t">{L.label}</strong>
              <span className="meter" aria-hidden="true"><i style={{ width: `${(100 * L.passed) / Math.max(1, L.tested)}%` }} /></span>
              <span className="small muted">{L.passed}/{L.tested} models pass · {ours.filter((m) => m.passed).length}/{ours.length} of ours</span>
              {best && <span className="small">Best value: <b>{short(best.model)}</b> · {money(1000 * best.usd_per_task, 3)}/1k</span>}
              <ol className="uc-top">
                {ps.slice(0, 3).map((m, j) => (
                  <li key={m.model}><em>{j + 1}</em><b>{short(m.model)}</b><i style={{ width: `${(100 * m.usd_per_task) / max}%` }} /><small>{money(1000 * m.usd_per_task, 3)}</small></li>
                ))}
              </ol>
              <span className="go">See the ranking →</span>
            </button>
          );
        })}
        <PlanTile b={bigplan} onOpen={() => open("BIGPLAN")} />
        <FrontendTile f={frontend} onOpen={() => open("FRONTEND")} />
        <a className="tile uc add" href="/choose"><span className="kicker">Coming</span><strong className="uc-t">Your use case</strong>
          <span className="small muted">Need a model for a new job? Ask in Help me choose and it gets queued for benchmarking.</span><span className="go">Suggest a use case →</span></a>
      </div>
    </section>
  );
}

function rankLabel<T extends { passed: number; score: number | null }>(list: T[], m: T) {
  const k = list.findIndex((x) => x.passed === m.passed && x.score === m.score);
  return (list.filter((x) => x.passed === m.passed && x.score === m.score).length > 1 ? "=" : "") + (k + 1);
}

function PlanTile({ b, onOpen }: { b?: BigPlanView; onOpen: () => void }) {
  const R = (b?.models ?? []).filter((m) => m.graded);
  const best = R[0], tie = R[1] && best && R[1].passed === best.passed && R[1].score === best.score;
  const maxP = Math.max(...R.slice(0, 4).map((m) => m.usd_per_plan), 1e-9);
  return (
    <button type="button" className="tile uc wide" data-lane="BIGPLAN" onClick={onOpen}>
      <span className="kicker">Leadership · HR · Managers</span>
      <strong className="uc-t">Planning &amp; architecture</strong>
      {best ? <>
        <span className="meter" aria-hidden="true"><i style={{ width: `${(100 * best.passed) / best.tasks}%` }} /></span>
        <span className="small muted">{R.filter((m) => m.passed === m.tasks).length}/{R.length} models pass all {best.tasks} plans</span>
        <span className="small">{tie ? "Joint best: " : "Best: "}<b>{tie ? `${short(best.model)} & ${short(R[1]!.model)}` : short(best.model)}</b> · {best.passed}/{best.tasks} plans · {money(best.usd_per_plan, 3)} a plan</span>
        <ol className="uc-top">{R.slice(0, 4).map((m) => <li key={m.model}><em>{rankLabel(R, m)}</em><b>{short(m.model)}</b><i style={{ width: `${(100 * m.usd_per_plan) / maxP}%` }} /><small>{m.passed}/{m.tasks}</small></li>)}</ol>
      </> : <span className="small muted">Not benchmarked yet.</span>}
      <span className="go">See every plan, ranked →</span>
    </button>
  );
}

function FrontendTile({ f, onOpen }: { f?: FrontendView; onOpen: () => void }) {
  const R = (f?.models ?? []).filter((m) => m.graded), P = f?.progress;
  const complete = R.length > 0 && !f?.running && R.length >= 10;
  return (
    <button type="button" className="tile uc wide" data-lane="FRONTEND" onClick={onOpen}>
      <span className="kicker">Engineering · Design</span>
      <strong className="uc-t">Frontend design</strong>
      <span className="small muted">Pages built with our frontend-design and brand skills: LakeB2B, Lakestream and the ESS portal (React). We use Gemini 3.5 Flash and DeepSeek V4.1 Flash today.</span>
      <span className="meter" aria-hidden="true"><i style={{ width: `${P?.pages_total ? (100 * P.pages_done) / P.pages_total : 0}%` }} /></span>
      <span className="small muted">{f?.running ? `Testing now · ${P?.pages_done ?? 0} of ${P?.pages_total ?? "?"} pages` : complete ? `${R.length} models ranked` : `Paused · ${P?.pages_done ?? 0} of ${P?.pages_total ?? "?"} pages built ($${(P?.spent ?? 0).toFixed(2)}); waiting for the test key's weekly limit`}</span>
      <span className="go">See the line-up →</span>
    </button>
  );
}
