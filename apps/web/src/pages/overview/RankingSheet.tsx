import { useNavigate, useSearchParams, Link } from "react-router";
import { Sheet } from "../../components/Sheet";
import { previousEntry } from "../../lib/nav";
import { money, short } from "../../lib/format";
import type { BigPlanView, FrontendView, Lane, ModelInfo } from "../../lib/types";
import { GROUP } from "./UseCases";
import { PlanTable, PlanVerdict } from "../Planning";

/** The ranking popup for whichever tile is in ?sheet=. Closing steps Back when we added the entry, so the
 *  browser history stays clean; a shared link just drops the popup from the URL. */
export function RankingSheet({ lanes, models, bigplan, frontend }: { lanes: Lane[]; models: ModelInfo[]; bigplan?: BigPlanView; frontend?: FrontendView }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const lane = params.get("sheet");
  if (!lane) return null;
  const close = () => {
    const p = previousEntry();
    if (p && p.path === "/" && !new URLSearchParams(p.search).get("sheet")) navigate(-1);
    else setParams({}, { replace: true, preventScrollReset: true });
  };
  const origin = document.querySelector(`[data-lane="${lane}"]`);
  const spend = new Map(models.filter((m) => m.usage).map((m) => [m.id, m.usage!.usd]));

  if (lane === "BIGPLAN") return (
    <Sheet origin={origin} kicker="Leadership · HR · Managers" title="Planning & architecture" onClose={close}
      actions={<Link className="pill-btn" to="/tests/planning/P01">Read every plan →</Link>}>
      {bigplan ? <><PlanVerdict b={bigplan} /><PlanTable b={bigplan} /></> : <p className="muted">Loading…</p>}
    </Sheet>
  );
  if (lane === "FRONTEND") return (
    <Sheet origin={origin} kicker="Engineering · Design" title="Frontend design" onClose={close}
      actions={<Link className="pill-btn" to="/tests/frontend/F1">See every page →</Link>}>
      <FrontendRanking f={frontend} />
    </Sheet>
  );
  const L = lanes.find((l) => l.lane === lane);
  if (!L) return null;
  const ms = L.models.filter((m) => !m.reference).sort((a, b) => Number(b.passed) - Number(a.passed) || a.usd_per_task - b.usd_per_task);
  const pass = ms.filter((m) => m.passed), maxC = Math.max(...pass.map((m) => m.usd_per_task), 1e-9);
  const bar = (c: number) => `${Math.max(6, (100 * Math.log10(1 + 50000 * c)) / Math.log10(1 + 50000 * maxC))}%`;
  return (
    <Sheet origin={origin} kicker={GROUP[lane] ?? "Use case"} title={L.label} onClose={close}
      actions={<Link className="pill-btn" to="/tests/usecases">See the tests →</Link>}>
      <p className="muted small">{L.about}</p>
      <div className="rk-cols small" aria-hidden="true"><span>#</span><span>Model</span><span>Levels</span><span>Cost</span><span /></div>
      <ol className="rk-list">
        {ms.map((m, i) => (
          <li key={m.model} className={(m.passed ? "" : "fail ") + (i === 0 && m.passed ? "lead" : "")} style={{ ["--i" as string]: Math.min(i, 14) }}>
            <span className="rk-n">{!m.passed ? "—" : i === 0 ? "★" : i + 1}</span>
            <span className="rk-m"><b>{short(m.model)}</b><small>{m.model.split("/")[0]}{(spend.get(m.model) ?? 0) >= 0.01 ? ` · we spend ${money(spend.get(m.model), 2)}/mo` : ""}</small></span>
            <span className="pips" title={m.passed ? "Passed levels 1, 2 and 3" : `Failed level ${m.failed.join(", ")}`}>
              {[1, 2, 3].map((n) => <i key={n} className={m.failed.map(String).includes(String(n)) ? "x" : ""} />)}
            </span>
            <span className="rk-bar">{m.passed && <i style={{ width: bar(m.usd_per_task) }} />}</span>
            <span className="rk-c">{money(1000 * m.usd_per_task, 3)}<small>/1k</small></span>
          </li>
        ))}
      </ol>
      <p className="small muted">{pass.length} of {ms.length} models pass all 3 levels. Ranked: passes first, then cheapest.</p>
    </Sheet>
  );
}

function FrontendRanking({ f }: { f?: FrontendView }) {
  const R = (f?.models ?? []).filter((m) => m.graded);
  if (!f) return <p className="muted">Loading…</p>;
  if (R.length < 10) return (
    <div className="notice">
      <b>Not ranked yet.</b> {f.progress?.pages_done ?? 0} of {f.progress?.pages_total ?? "?"} pages are built (${(f.progress?.spent ?? 0).toFixed(2)} spent).
      The OpenRouter test key reached its weekly limit before the big models and the judges ran, so a ranking now would be misleading.
      The built pages are already viewable in Tests.
    </div>
  );
  return (
    <ol className="rk-list">
      {R.map((m, i) => (
        <li key={m.model} className={i === 0 ? "lead" : ""}>
          <span className="rk-n">{i === 0 ? "★" : i + 1}</span>
          <span className="rk-m"><b>{short(m.model)}</b><small>{m.passed}/{m.tasks} pages pass{m.current ? " · we use it today" : ""}</small></span>
          <span className="rk-c">{m.score != null ? `${Math.round(100 * m.score)}%` : "—"}</span>
          <span className="rk-c">{money(m.usd_per_page, 3)}<small>/page</small></span>
        </li>
      ))}
    </ol>
  );
}
