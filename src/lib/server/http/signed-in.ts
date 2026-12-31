import { redirect } from "@sveltejs/kit";
import type { Ctx } from "../context.ts";
import { getDb, type Db } from "../db/client.ts";
import { cachedDb } from "../db/read-cache.ts";

/**
 * The context of a signed-in request; a signed-out one goes to the login with the page to come back to. For page
 * loads, actions and endpoints: actions and `+server.ts` endpoints run without the (app) layout's own check.
 */
export function signedIn({ locals, url }: { locals: App.Locals; url: URL }): Ctx {
  if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  return { db: getDb(), user: locals.user };
}

/** One read cache per request, shared by the layout's and the page's load (keyed by the request's `locals`). */
const loadDbs = new WeakMap<App.Locals, Db>();

/**
 * `signedIn` for a page load (brief §13: at most 10 queries a page): reads repeated by the page's sections within the
 * request are sent once (db/read-cache.ts). Not for actions: a command reads and writes with the plain handle.
 */
export function signedInLoad(event: { locals: App.Locals; url: URL }): Ctx {
  const ctx = signedIn(event);
  let db = loadDbs.get(event.locals);
  if (!db) loadDbs.set(event.locals, (db = cachedDb()));
  return { ...ctx, db };
}
