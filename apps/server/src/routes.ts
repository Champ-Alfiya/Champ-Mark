/** Route table for the TypeScript backend. Each ported endpoint registers here; anything not listed is proxied to
 *  the Python server (PY_URL) so the site keeps working while the port is in progress. */
import type { Context } from "hono";

export type Handler = (c: Context, body: any) => unknown | Promise<unknown>;
export const GET = new Map<string, Handler>();
export const POST = new Map<string, Handler>();
/** Prefix routes, e.g. /api/tests/:suite/:task. Checked after exact matches. */
export const GET_PREFIX: [string, Handler][] = [];

export const get = (path: string, h: Handler) => { GET.set(path, h); };
export const post = (path: string, h: Handler) => { POST.set(path, h); };
export const getPrefix = (prefix: string, h: Handler) => { GET_PREFIX.push([prefix, h]); };
