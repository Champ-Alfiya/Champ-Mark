import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigationType } from "react-router";

/** In-app history, so the Back pill can say where the person came from.
 *  PUSH adds the page they left; POP (browser Back/Forward or the pill) removes it. Survives reloads in this tab. */
export interface Entry { path: string; search: string }
const KEY = "hub.navStack";
let stack: Entry[] = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
const subs = new Set<() => void>();
const save = () => { sessionStorage.setItem(KEY, JSON.stringify(stack.slice(-30))); subs.forEach((f) => f()); };

export function useTrackNavigation() {
  const loc = useLocation(), type = useNavigationType();
  const prev = useRef<Entry | null>(null);
  useEffect(() => {
    const here = { path: loc.pathname, search: loc.search };
    const p = prev.current;
    if (p && (p.path !== here.path || p.search !== here.search)) {
      if (type === "PUSH") stack = [...stack, p];
      else if (type === "POP") {
        const top = stack.at(-1);
        stack = top && top.path === here.path && top.search === here.search ? stack.slice(0, -1) : stack;
      }
      save();
    }
    prev.current = here;
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps
}

export const usePrevious = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => stack.at(-1) ?? null);
export const previousEntry = () => stack.at(-1) ?? null;
