import { useMemo, useState } from "react";
import type { OverviewView, UsageModels } from "../../lib/types";
import { author, money, short } from "../../lib/format";

type ViewKey = "usage" | "tests" | "world";
interface Row { id: string; name?: string; val: string; sub?: string; chg?: { t: string; up: boolean } | null; chip?: [string, string] | null; series?: number | null; bar?: number }

// Categorical palette validated for CVD and contrast (dataviz validator), light and dark steps.
const SERIES = 7;

function weekly(um: UsageModels, n: number) {
  const days = Object.values(um).flatMap((m) => Object.keys(m.by_day)).sort();
  const end = days.at(-1) ?? new Date().toISOString().slice(0, 10);
  const monday = (iso: string) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
  const weeks: string[] = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(monday(end) + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 7 * i); weeks.push(d.toISOString().slice(0, 10)); }
  const per: Record<string, Record<string, number>> = {};
  for (const [id, m] of Object.entries(um)) for (const [d, usd] of Object.entries(m.by_day)) {
    const w = monday(d); if (!weeks.includes(w)) continue;
    (per[id] ??= {})[w] = (per[id]![w] ?? 0) + usd;
  }
  return { weeks, per, end };
}

const change = (a: number, b: number) => (!b ? (a ? { t: "new", up: true } : null) : (() => { const p = Math.round((100 * (a - b)) / b); return { t: `${p > 0 ? "▲" : p < 0 ? "▼" : ""} ${Math.abs(p)}%`, up: p >= 0 }; })());

export function Leaderboard({ ov, um }: { ov: OverviewView; um: UsageModels }) {
  const [view, setView] = useState<ViewKey>("usage");
  const [all, setAll] = useState(false);
  const stack = useMemo(() => new Map(ov.stack.rows.map((r) => [r.model, r])), [ov]);
  const W = useMemo(() => weekly(um, 6), [um]);
  const ids = useMemo(() => Object.keys(um).filter((id) => um[id]!.usd >= 0.01).sort((a, b) => um[b]!.usd - um[a]!.usd), [um]);

  let rows: Row[] = [], caption = "", unit = "";
  if (view === "usage") {
    const last7 = (id: string, off: number) => { let s = 0; const t = new Date(W.end + "T00:00:00Z"); for (let i = 0; i < 7; i++) { const d = new Date(t); d.setUTCDate(t.getUTCDate() - i - off); s += um[id]!.by_day[d.toISOString().slice(0, 10)] ?? 0; } return s; };
    rows = ids.map((id, i) => { const st = stack.get(id);
      return { id, val: money(um[id]!.usd, um[id]!.usd < 10 ? 2 : 0), chg: change(last7(id, 0), last7(id, 7)), series: i < SERIES ? i : null,
        chip: st?.verdict === "switch" && st.cheaper ? ["switch", `Switch → ${short(st.cheaper.model)} · save ${money(st.cheaper.save_month, 0)}/mo`] : st?.verdict === "keep" ? ["keep", "Keep"] : st?.benchmarked === false ? ["test", "Not tested"] : null }; });
    caption = "What Champions Group spent on each model, by week. Change compares the last 7 days with the 7 before.";
    unit = "Spend, 30 days";
  } else if (view === "tests") {
    const lanes = ov.lanes.filter((l) => l.lane !== "DESIGN"), res = new Map<string, Record<string, { passed: boolean; usd_per_task: number }>>();
    lanes.forEach((L) => L.models.forEach((m) => { if (!m.reference) { const x = res.get(m.model) ?? {}; x[L.lane] = m; res.set(m.model, x); } }));
    const opus = lanes[0]?.opus_usd_per_task ?? 0;
    rows = [...res.entries()].map(([id, x]) => { const ms = Object.values(x), pass = ms.filter((m) => m.passed).length, cs = ms.filter((m) => m.usd_per_task > 0);
      const c = cs.reduce((a, m) => a + (1000 * m.usd_per_task) / cs.length, 0);
      return { id, val: `${pass}/${lanes.length}`, sub: `${money(c, 3)} per 1,000 tasks`, chip: opus && c ? ["test", `${Math.max(1, Math.round((1000 * opus) / c))}× cheaper than Opus`] : null, _p: pass, _c: c } as Row & { _p: number; _c: number }; })
      .sort((a, b) => b._p - a._p || a._c - b._c);
    caption = `Every model we have tested on our ${lanes.length} real jobs. Most jobs passed first, then cheapest per task.`;
    unit = "Use cases passed";
  } else {
    const num = (s: string) => { const m = s.match(/([\d.]+)\s*([KMBT]?)/i); return m ? +m[1]! * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2]!.toUpperCase() as "K"] ?? 1) : 0; };
    const max = Math.max(...ov.stack.world.map((r) => num(r.requests)), 1);
    rows = ov.stack.world.map((r) => ({ id: r.model, name: r.name, val: `${r.requests} tokens`, bar: num(r.requests) / max,
      chg: r.change ? { t: `${r.change.startsWith("-") ? "▼" : "▲"} ${r.change.replace(/^[+-]/, "")}`, up: !r.change.startsWith("-") } : null, chip: um[r.model] ? ["keep", "We use it"] : null }));
    caption = `What the whole world runs on OpenRouter, week of ${ov.stack.world_week ?? "this week"}. Tokens per week; change is week over week.`;
    unit = "Tokens / week";
  }
  const shown = all ? rows : rows.slice(0, 10), half = Math.ceil(shown.length / 2);

  return (
    <section className="section lb" id="leaderboard" aria-labelledby="lb-title">
      <div className="lb-head">
        <div><span className="kicker">Leaderboard</span><h2 id="lb-title">Model rankings</h2><p className="small muted">{caption}</p></div>
        <div className="seg" role="tablist" aria-label="Rank by">
          {([["usage", "Our usage"], ["tests", "Our tests"], ["world", "World"]] as const).map(([k, t]) =>
            <button key={k} type="button" role="tab" aria-selected={view === k} className={view === k ? "on" : ""} onClick={() => { setView(k); setAll(false); }}>{t}</button>)}
        </div>
      </div>
      {view === "usage" && <SpendChart W={W} ids={ids.slice(0, SERIES)} />}
      <div className="lb-listh small"><span>{view === "usage" ? "Models we pay for, biggest spend first" : view === "tests" ? "Tested models, best first" : "World top models"}</span><span>{unit}</span></div>
      <div className="lb-list">
        {[shown.slice(0, half), shown.slice(half)].map((col, c) => (
          <ol key={c} start={c ? half + 1 : 1}>
            {col.map((r, i) => (
              <li key={r.id} className="lb-r" style={{ ["--i" as string]: i }}>
                <span className="lb-n">{i + 1 + (c ? half : 0)}.</span>
                <i className="sw" style={{ background: r.series != null ? `var(--s${r.series})` : "transparent" }} aria-hidden="true" />
                <span className="lb-m"><b>{r.name ?? short(r.id)}</b><small>by {author(r.id)}{r.chip && <em className={`chip ${r.chip[0]}`}>{r.chip[1]}</em>}</small></span>
                <span className="lb-v"><b>{r.val}</b>{r.chg ? <small className={r.chg.up ? "up" : "down"}>{r.chg.t}</small> : r.sub ? <small>{r.sub}</small> : null}
                  {r.bar != null && <span className="lb-bar"><i style={{ width: `${Math.max(3, 100 * r.bar)}%` }} /></span>}</span>
              </li>
            ))}
          </ol>
        ))}
      </div>
      {rows.length > 10 && <button type="button" className="pill-btn center" onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${rows.length}`}</button>}
    </section>
  );
}

function SpendChart({ W, ids }: { W: ReturnType<typeof weekly>; ids: string[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const tot = W.weeks.map((w) => Object.values(W.per).reduce((a, p) => a + (p[w] ?? 0), 0));
  const max = Math.max(...tot, 1e-9), step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => max / s <= 4) ?? 100, top = Math.ceil(max / step) * step;
  const label = (w: string) => new Date(w + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <figure className="chart" aria-label="Weekly AI spend by model">
      <div className="legend small">{ids.map((id, i) => <span key={id}><i className="sw" style={{ background: `var(--s${i})` }} />{short(id)}</span>)}<span><i className="sw" style={{ background: "var(--so)" }} />Other</span></div>
      <div className="plot">
        <div className="grid" aria-hidden="true">{[4, 3, 2, 1, 0].map((k) => <span key={k} style={{ bottom: `calc(22px + 218px * ${(k * step) / top})` }}><small>{money(k * step, 0)}</small></span>)}</div>
        <div className="cols">
          {W.weeks.map((w, wi) => {
            const parts = ids.map((id, i) => ({ id, i: String(i), v: W.per[id]?.[w] ?? 0 }));
            const other = Math.max(0, tot[wi]! - parts.reduce((a, p) => a + p.v, 0));
            const segs = [...parts, { id: "Other", i: "o", v: other }].filter((p) => p.v > 0);
            return (
              <div key={w} className="col" tabIndex={0} aria-label={`Week of ${label(w)}: ${money(tot[wi], 2)}`}
                onPointerEnter={() => setHover(wi)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(wi)} onBlur={() => setHover(null)}>
                <div className="stack" style={{ height: `${(100 * tot[wi]!) / top}%`, animationDelay: `${wi * 60}ms` }}>
                  {segs.map((p) => <i key={p.id} style={{ background: `var(--s${p.i})`, flexGrow: p.v }} />)}
                </div>
                <small>{label(w)}</small>
                {hover === wi && (
                  <div className="tip" role="tooltip">
                    <b>Week of {label(w)}{wi === W.weeks.length - 1 ? " (so far)" : ""}</b>
                    <div className="tip-big">{money(tot[wi], 2)}</div>
                    {segs.slice().reverse().map((p) => <div key={p.id} className="tip-r"><i className="sw" style={{ background: `var(--s${p.i})` }} /><span>{p.id === "Other" ? "Other models" : short(p.id)}</span><b>{money(p.v, 2)}</b></div>)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </figure>
  );
}
