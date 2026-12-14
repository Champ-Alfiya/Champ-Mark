const CLASSIC = import.meta.env.VITE_CLASSIC_URL ?? "http://localhost:8765";

export const Loading = ({ what }: { what: string }) => <div className="state" role="status" aria-live="polite"><span className="spinner" aria-hidden="true" />Loading {what}…</div>;

export const Failed = ({ error, retry }: { error: Error; retry?: () => void }) => (
  <div className="state error" role="alert"><b>Couldn't load this.</b> {error.message}{retry && <button type="button" className="pill-btn" onClick={retry}>Try again</button>}</div>
);

/** Sections still being moved to the new app: say so plainly and link to where they work today. */
export function StillMoving({ sections, title = "Still in the classic hub" }: { sections: string[]; title?: string }) {
  return (
    <section className="section moving" aria-label={title}>
      <h2>{title}</h2>
      <p className="small muted">These parts are being moved over one by one. Until then they keep working in the classic hub.</p>
      <ul>{sections.map((s) => <li key={s}>{s}</li>)}</ul>
      <a className="pill-btn" href={CLASSIC} target="_blank" rel="noopener">Open the classic hub ↗</a>
    </section>
  );
}

export const Pending = ({ title }: { title: string }) => (
  <>
    <div className="section-head"><h1>{title}</h1></div>
    <StillMoving title={`${title} is moving to the new app`} sections={[title]} />
  </>
);
