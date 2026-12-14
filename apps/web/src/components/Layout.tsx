import { NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useTrackNavigation, usePrevious, type Entry } from "../lib/nav";
import { useView } from "../lib/api";
import { ago } from "../lib/format";
import type { Lane } from "../lib/types";

const NAV = [
  ["/", "Overview"], ["/models", "Models"], ["/choose", "Help me choose"], ["/decisions", "Decision models"],
  ["/tests", "Tests"], ["/cost", "Cost calculator"], ["/notes", "Team notes"],
] as const;

function labelFor(e: Entry, lanes: Lane[] | undefined): string {
  const sheet = new URLSearchParams(e.search).get("sheet");
  if (e.path === "/" && sheet) return (sheet === "BIGPLAN" ? "Planning & architecture" : sheet === "FRONTEND" ? "Frontend design" : lanes?.find((l) => l.lane === sheet)?.label ?? "use case") + " ranking";
  const t = e.path.match(/^\/tests\/(\w+)\/([\w-]+)/);
  if (t) return `Tests · ${t[2]}`;
  return NAV.find(([p]) => p === e.path)?.[1] ?? "previous page";
}

function BackPill() {
  const prev = usePrevious(), loc = useLocation(), navigate = useNavigate();
  const lanes = useQueryClient().getQueryData<{ lanes: Lane[] }>(["view", "overview"])?.lanes;
  const hereSheet = new URLSearchParams(loc.search).get("sheet");
  if (!prev || hereSheet || (loc.pathname === "/" && prev.path === "/")) return null;
  return (
    <div className="navrow"><button type="button" className="backpill" onClick={() => navigate(-1)}>
      <span aria-hidden="true">←</span> Back to {labelFor(prev, lanes)}
    </button></div>
  );
}

export function Layout() {
  useTrackNavigation();
  const ov = useView("overview");
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="top-inner">
          <NavLink to="/" className="brand" aria-label="AI Model Hub home">
            <span className="brand-mark" aria-hidden="true">C</span>
            <span className="brand-text"><b>AI Model Hub</b><small>Champions Group</small></span>
          </NavLink>
          <nav className="tabs" aria-label="Main">
            {NAV.map(([to, label]) => <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")}>{label}</NavLink>)}
          </nav>
          <span className="live" title={ov.data?.usage.at ?? ""}><i aria-hidden="true" />Usage updated {ago(ov.data?.usage.at)}</span>
        </div>
        <BackPill />
      </header>
      <main id="main" className="wrap">
        <Outlet />
      </main>
      <footer className="foot wrap small muted">Champions Group · AI Model Hub · tested on our own work, compared live with the world market.</footer>
      {/* Back/Forward restore the scroll position; a fresh visit starts at the top. Popups share the page's position. */}
      <ScrollRestoration getKey={(l) => l.pathname} />
    </>
  );
}
