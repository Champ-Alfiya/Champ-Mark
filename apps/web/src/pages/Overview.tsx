import { useView } from "../lib/api";
import { int, money } from "../lib/format";
import { UseCases } from "./overview/UseCases";
import { RankingSheet } from "./overview/RankingSheet";
import { Leaderboard } from "./overview/Leaderboard";
import { Loading, Failed, StillMoving } from "../components/States";

export default function Overview() {
  const ov = useView("overview"), models = useView("models"), bp = useView("bigplan"), fe = useView("frontend"), um = useView("usage_models");
  if (ov.isPending || models.isPending) return <Loading what="the overview" />;
  if (ov.isError) return <Failed error={ov.error} retry={() => ov.refetch()} />;
  const o = { ...ov.data, lanes: ov.data.lanes.filter((l) => l.lane !== "DESIGN") }, s = o.stack.summary;  // image design is shown elsewhere
  const kpis: [string, string][] = [
    [int(o.bench_stats.models), "models tested"], [String(o.lanes.length), "real jobs"], [int(o.bench_stats.tasks), "test tasks"],
    [int(o.bench_stats.calls), "test runs"], [money(s.save_month, 0), "possible saving / month"],
  ];
  return (
    <>
      <h1 className="sr-only">AI Model Hub overview</h1>
      <div className="kpis" role="list">{kpis.map(([b, t]) => <div key={t} className="kpi" role="listitem"><b>{b}</b><span>{t}</span></div>)}</div>
      <UseCases lanes={o.lanes} models={models.data ?? []} bigplan={bp.data} frontend={fe.data} />
      {um.data && <Leaderboard ov={o} um={um.data} />}
      <StillMoving sections={["Us vs the world (market)", "Data team (files)", "Cheaper ways to buy (providers)", "Our spend", "New models worth testing"]} />
      <RankingSheet lanes={o.lanes} models={models.data ?? []} bigplan={bp.data} frontend={fe.data} />
    </>
  );
}
