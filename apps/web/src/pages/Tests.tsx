import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { TestDetail, TestRun } from "@hub/shared";
import { useTest, useTestsIndex } from "../lib/api";
import { money, pct, short } from "../lib/format";
import { Failed, Loading } from "../components/States";

type P = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const arr = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);

export default function Tests() {
  const { suite, task } = useParams();
  const idx = useTestsIndex();
  const [q, setQ] = useState("");
  if (idx.isPending) return <Loading what="the tests" />;
  if (idx.isError) return <Failed error={idx.error} retry={() => idx.refetch()} />;
  const S = idx.data.suites.find((s) => s.id === suite) ?? idx.data.suites[0]!;
  const taskId = task ?? S.tasks.find((t) => t.outputs)?.id ?? S.tasks[0]?.id;
  const tasks = S.tasks.filter((t) => !q || `${t.id} ${t.title} ${t.grp}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(tasks.map((t) => t.grp))];
  return (
    <>
      <header className="ts-hero">
        <div><span className="kicker">Test library</span><h1>Tests</h1><p className="muted">Every test case, its expected answer, and each model's actual output, with the model and provider that really answered.</p></div>
        <div className="ts-stats">
          {([[idx.data.suites.reduce((x, s) => x + s.tasks.length, 0), "test cases"], [idx.data.suites.reduce((x, s) => x + s.tasks.reduce((y, t) => y + t.outputs, 0), 0), "model answers"], [idx.data.suites.length, "test groups"]] as const)
            .map(([n, t]) => <div key={t}><b>{n.toLocaleString("en-US")}</b><span>{t}</span></div>)}
        </div>
      </header>
      <div className="ts-suites" role="tablist" aria-label="Test groups">
        {idx.data.suites.map((s) => <Link key={s.id} role="tab" aria-selected={s.id === S.id} className={"ts-tab" + (s.id === S.id ? " on" : "")} to={`/tests/${s.id}`}>{s.name}<small>{s.tasks.length}</small></Link>)}
      </div>
      <p className="small muted">{S.about}</p>
      <div className="ts-grid">
        <aside className="ts-side">
          <input className="input" type="search" placeholder="Search tests" aria-label="Search tests" value={q} onChange={(e) => setQ(e.target.value)} />
          <nav className="ts-list" aria-label="Test cases">
            {groups.map((g) => (
              <div key={g}>
                <div className="ts-g">{g}</div>
                {tasks.filter((t) => t.grp === g).map((t) => (
                  <Link key={t.id} to={`/tests/${S.id}/${encodeURIComponent(t.id)}`} replace className={"ts-t" + (t.id === taskId ? " on" : "")} aria-current={t.id === taskId ? "page" : undefined}>
                    <b>{t.id}</b><span>{t.title}</span><small>{t.outputs} outputs</small>
                  </Link>
                ))}
              </div>
            ))}
          </nav>
        </aside>
        {taskId ? <TestCase suite={S.id} task={taskId} /> : <p className="muted">No tests yet.</p>}
      </div>
    </>
  );
}

function TestCase({ suite, task }: { suite: string; task: string }) {
  const d = useTest(suite, task);
  const [params, setParams] = useSearchParams();
  const model = params.get("model") ?? "";
  if (d.isPending) return <Loading what="this test" />;
  if (d.isError) return <Failed error={d.error} retry={() => d.refetch()} />;
  return <TestBody d={d.data} model={model} setModel={(m) => setParams(m ? { model: m } : {}, { replace: true, preventScrollReset: true })} />;
}

function TestBody({ d, model, setModel }: { d: TestDetail; model: string; setModel: (m: string) => void }) {
  const b = d.task.body as P;
  const models = useMemo(() => {
    const best = (m: string) => Math.max(...d.runs.filter((r) => r.model === m).map((r) => r.score ?? -1));
    return [...new Set(d.runs.map((r) => r.model))].sort((a, c) => best(c) - best(a) || a.localeCompare(c));
  }, [d]);
  const shown = d.runs.filter((r) => !model || r.model === model).sort((a, c) => models.indexOf(a.model) - models.indexOf(c.model) || a.run - c.run);
  const navigate = useNavigate();
  return (
    <article className="ts-detail">
      <header>
        <span className="small muted">{d.task.grp}{d.task.tier ? ` · tier ${d.task.tier}` : ""} · {d.task.id}</span>
        <h2>{d.task.title}</h2>
        <button type="button" className="link small" onClick={() => navigator.clipboard?.writeText(location.href)}>Copy link to this test</button>
      </header>
      <details className="box" open>
        <summary>{d.suite === "planning" ? "Brief given to every model" : "Prompt given to every model"}</summary>
        <pre className="pre">{str(b.prompt)}</pre>
        {b.options != null && <Options o={b.options as P} />}
        {str(b.file) && <TaskFile file={str(b.file)} />}
      </details>
      <details className="box">
        <summary>{d.suite === "planning" ? "Checklist and hard limits" : d.suite === "frontend" ? "Checklist the judges use" : "Expected answer"}</summary>
        <ul>{arr<string>(b.expected).map((x, i) => <li key={i}><code>{x}</code></li>)}{arr<string>(b.constraints).map((x, i) => <li key={"c" + i}><b>Hard limit:</b> {x}</li>)}</ul>
        {str(b.note) && <p className="small muted">{str(b.note)}</p>}
      </details>
      <div className="row">
        <label className="small" htmlFor="ts-model">Model</label>
        <select id="ts-model" className="input" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">All {models.length} models ({d.runs.length} outputs)</option>
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      {shown.length ? shown.map((r, i) => <RunCard key={`${r.model}-${r.run}`} d={d} r={r} open={i < 2 || !!model} onModel={() => navigate(`?model=${encodeURIComponent(r.model)}`, { replace: true, preventScrollReset: true })} />)
        : <p className="muted">No model has run this test yet.</p>}
    </article>
  );
}

function Options({ o }: { o: P }) {
  return (
    <div className="opts">
      {Object.entries(o).map(([q, v]) => (
        <div key={q}><b>{q === "guard" ? "Hard-limit question" : q === "design" ? "Design options" : "Risk options"}</b>
          {typeof v === "string" ? <p>{v}</p> : <ul>{Object.entries(v as P).map(([k, t]) => <li key={k}><b>{k}:</b> {String(t)}</li>)}</ul>}
        </div>
      ))}
    </div>
  );
}

function TaskFile({ file }: { file: string }) {
  const src = `/files/vision-img/${file}`;
  if (/\.(png|jpg)$/.test(file)) return <img className="shot" src={src} alt="The test file the models were given" loading="lazy" />;
  if (file.endsWith(".wav")) return <audio controls src={src} />;
  if (file.endsWith(".mp4")) return <video controls src={src} className="shot" />;
  return <a className="pill-btn" href={src} target="_blank" rel="noopener">Open {file}</a>;
}

function Identity({ r }: { r: TestRun }) {
  const base = r.model.split(":")[0]!.split("@")[0]!;
  const ok = r.answered ? r.answered.startsWith(base) : null;
  return (
    <span className={"ident " + (ok == null ? "na" : ok ? "ok" : "bad")} title="The model name OpenRouter returned with the answer">
      {ok == null ? "answering model not recorded" : ok ? `✓ answered by ${r.answered}` : `✗ answered by ${r.answered}`}{r.provider ? ` · via ${r.provider}` : ""}
    </span>
  );
}

function RunCard({ d, r, open, onModel }: { d: TestDetail; r: TestRun; open: boolean; onModel: () => void }) {
  const cls = r.score == null ? "" : r.score >= 0.8 ? "ok" : r.score >= 0.5 ? "mid" : "bad";
  return (
    <details className="box run" open={open}>
      <summary>
        <button type="button" className="link" onClick={(e) => { e.preventDefault(); onModel(); }} title="Show only this model"><b>{short(r.model)}</b></button>
        <span className="small muted">run {r.run}</span>
        <span className={"score " + cls}>{pct(r.score)}</span>
        <Identity r={r} />
        <span className="small muted">{r.cost != null ? money(r.cost, 4) : ""}{r.secs != null ? ` · ${r.secs}s` : ""}{r.at ? ` · ${r.at.slice(0, 10)}` : ""}</span>
      </summary>
      <RunBody d={d} r={r} />
    </details>
  );
}

function RunBody({ d, r }: { d: TestDetail; r: TestRun }) {
  const p = r.payload as P, expected = arr<string>((d.task.body as P).expected);
  if (d.suite === "decision") {
    const A = (p.answers ?? {}) as Record<string, P>, K = (p.key ?? {}) as P;
    const row = (q: string, label: string) => {
      const a = A[q] ?? {}, v = q === "guard" ? (a.answer === true ? "yes" : a.answer === false ? "no" : "—") : String(a.answer ?? "—");
      const k = q === "guard" ? (K.guard ? "yes" : "no") : String(K[q] ?? "—"), right = v === k;
      return <tr key={q}><th>{label}</th><td className={right ? "ok" : "bad"}>{v} {right ? "✓" : "✗"}</td><td>{k}</td>
        <td>{q === "guard" ? (a.p_true != null ? `p(yes) ${a.p_true}` : "—") : a.confidence != null ? pct(a.confidence as number) : "—"}</td></tr>;
    };
    return <>
      <p className="small muted">Structured choice, exactly as the model returned it. Decision models give no explanation text.</p>
      <table className="tbl"><thead><tr><th>Question</th><th>Answer</th><th>Right answer (this run)</th><th>Confidence</th></tr></thead>
        <tbody>{row("design", "Design")}{row("risk", "Main risk")}{row("guard", "Hard-limit check")}</tbody></table>
      {str(p.error) && <p className="bad small">{str(p.error)}</p>}
    </>;
  }
  if (d.suite === "frontend") {
    const fe = (p.fe ?? {}) as P, parts = (fe.parts ?? {}) as P, base = str(fe.base);
    if (!fe.has_shots) return <p className="bad small">{str(p.output) || "No page."}</p>;
    const chk = (ok: unknown, label: string, why?: string) => <li className={ok === true || ok === 1 ? "ok" : ok === 0.5 ? "mid" : "bad"}>{ok === true || ok === 1 ? "✓" : ok === 0.5 ? "½" : "✗"} {label}{why ? ` (${why})` : ""}</li>;
    return <>
      <div className="shots">
        <figure><img src={base + "desk.jpg"} alt={`Desktop screenshot of ${short(r.model)}'s page`} loading="lazy" /><figcaption className="small muted">Desktop, 1440px</figcaption></figure>
        <figure className="phone"><img src={base + "phone.jpg"} alt={`Phone screenshot of ${short(r.model)}'s page`} loading="lazy" /><figcaption className="small muted">Phone, 390px</figcaption></figure>
        {fe.has_after ? <figure><img src={base + "after.jpg"} alt="Screenshot after the main interaction" loading="lazy" /><figcaption className="small muted">After the main click</figcaption></figure> : null}
      </div>
      <ul className="checks">
        {chk(parts.renders, "Renders without script errors", arr<string>(fe.errors)[0])}
        {chk(parts.phone_fits, "Fits a phone with no sideways scroll", fe.overflow ? `${fe.overflow}px too wide` : undefined)}
        {chk(parts.accessible, "Accessibility (axe, WCAG A/AA)", fe.axe != null ? `${fe.axe} serious or critical` : undefined)}
        {chk(parts.brand, "Uses the brand colours")}{chk(parts.safe, "No unsafe code")}
        {chk(parts.interaction, "Main interaction works", str((fe.probe as P | undefined)?.why))}
      </ul>
      {arr<string>(fe.missed).length > 0 && <p className="small"><b>Judges say it missed:</b> {arr<string>(fe.missed).join(" · ")}</p>}
      <a className="pill-btn" href={base + "page.html"} target="_blank" rel="noopener">Open the live page ↗</a>
    </>;
  }
  const checks = arr<number | boolean>(p.checks);
  return <>
    {d.suite === "planning" && checks.length > 0 && <ul className="checks">{expected.map((c, i) => { const v = checks[i]; return <li key={i} className={v === 1 ? "ok" : v === 0 ? "bad" : "mid"}>{v === 1 ? "✓" : v === 0 ? "✗" : "½"} {c}</li>; })}</ul>}
    {d.suite === "planning" && arr<P>(p.judges).map((j, i) => <p key={i} className="small"><b>{short(str(j.judge))}:</b> {str(j.note)}</p>)}
    {d.suite === "usecases" && checks.length > 0 && <p className="small muted">Checks passed: {checks.filter(Boolean).length} of {checks.length}
      <span className="dots">{checks.map((c, i) => <i key={i} className={c ? "ok" : "bad"} title={expected[i]} />)}</span></p>}
    <pre className="pre out">{str(p.output) || (r.status === "ok" ? "(empty answer)" : `(no output: ${r.status}${str(p.error_detail) ? " · " + str(p.error_detail) : ""})`)}</pre>
  </>;
}
