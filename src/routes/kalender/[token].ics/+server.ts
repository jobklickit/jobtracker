// The calendar subscription: the signed token in the link is the only
// authentication; a forged, rotated or foreign token is a 404. GET and HEAD only.
import type { RequestEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { getDb } from "#lib/server/db/client.ts";
import { calendarFeed } from "#lib/server/features/planner/calendar.ts";

export async function GET({ params, url }: RequestEvent) {
  const body = await calendarFeed(getDb(), params.token, { origin: url.origin, host: url.host });
  if (body === null) error(404);
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
