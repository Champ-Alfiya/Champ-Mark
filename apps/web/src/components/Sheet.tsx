import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A large popup that grows out of the element it was opened from and shrinks back into it.
 *  Esc, the ✕ and a click on the backdrop all call onClose; the page behind keeps its scroll position. */
export function Sheet({ origin, kicker, title, actions, onClose, children, label }: {
  origin?: Element | null; kicker?: string; title: string; actions?: ReactNode; onClose: () => void; children: ReactNode; label?: string;
}) {
  const panel = useRef<HTMLDivElement>(null), back = useRef<HTMLDivElement>(null), closeBtn = useRef<HTMLButtonElement>(null);
  const still = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  useLayoutEffect(() => {
    document.documentElement.classList.add("sheet-open");
    const p = panel.current;
    if (p && origin && !still) {
      const f = origin.getBoundingClientRect(), t = p.getBoundingClientRect();
      p.animate([{ transform: `translate(${f.left - t.left}px, ${f.top - t.top}px) scale(${f.width / t.width}, ${f.height / t.height})`, opacity: 0.4 },
        { transform: "none", opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.9,.2,1)" });
      back.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 });
    }
    closeBtn.current?.focus({ preventScroll: true });
    return () => document.documentElement.classList.remove("sheet-open");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && panel.current) {   // keep focus inside the popup
        const f = panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex='-1'])");
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="sheet-back" ref={back} onMouseDown={(e) => { if (e.target === back.current) onClose(); }}>
      <div className="sheet" ref={panel} role="dialog" aria-modal="true" aria-label={label ?? title}>
        <header className="sheet-head">
          <div>{kicker && <span className="kicker">{kicker}</span>}<h2>{title}</h2></div>
          <div className="sheet-tools">{actions}<button ref={closeBtn} type="button" className="icon-btn" aria-label="Close" onClick={onClose}>✕</button></div>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
