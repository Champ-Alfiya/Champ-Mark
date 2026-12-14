export const short = (id: string) => id.split("/").pop()!.replace(/:.*$/, "");
export const author = (id: string) => id.split("/")[0] ?? "";

export function money(v: number | null | undefined, digits?: number): string {
  if (v == null || Number.isNaN(v)) return "—";
  const d = digits ?? (v < 0.01 ? 4 : v < 1 ? 3 : v < 100 ? 2 : 0);
  if (v > 0 && v < 10 ** -d) return `<$${(10 ** -d).toFixed(d)}`;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(100 * v)}%`);
export const int = (v: number) => v.toLocaleString("en-US");
export const times = (a: number, b: number) => { const x = a / b; return (x >= 10 ? Math.round(x) : x.toFixed(1)) + "×"; };

export function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
