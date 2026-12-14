export const now = () => new Date().toISOString();
export const id = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

export function parse<T = unknown>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export async function audit(db: D1Database, actor: string, action: string, detail: unknown) {
  await db.prepare("INSERT INTO audit (at, actor, action, detail) VALUES (?, ?, ?, ?)").bind(now(), actor, action, JSON.stringify(detail ?? {})).run();
}

/** D1 batches are limited in size; run statements in chunks. */
export async function batched(db: D1Database, stmts: D1PreparedStatement[], size = 80) {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}
