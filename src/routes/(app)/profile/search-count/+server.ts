// "ca. N passende Stellen" under Suchwünsche: the job database's count for the
// draft's wishes, or the saved ones without parameters. Read-only, no AI; `count` null when the job database can't
// tell.
import type { RequestEvent } from "./$types";
import { json } from "@sveltejs/kit";
import { searchCount } from "#lib/server/features/profile/queries.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export async function GET(event: RequestEvent) {
  const ctx = signedIn(event);
  return json(await searchCount(ctx, event.url.searchParams), { headers: { "cache-control": "no-store" } });
}
