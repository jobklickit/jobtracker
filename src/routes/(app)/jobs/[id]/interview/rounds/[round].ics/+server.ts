// "In Kalender übernehmen": the round's
// appointment as a calendar file to download. A missing or foreign job or round, or one without a date, is a 404.
import type { RequestEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { NotFoundError } from "#lib/server/errors.ts";
import { roundCalendar } from "#lib/server/features/interview/calendar.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

const id = (value: string): number => {
  if (!/^\d{1,18}$/.test(value)) error(404, "Nicht gefunden");
  return Number(value);
};

export async function GET(event: RequestEvent) {
  const ctx = signedIn(event);
  try {
    const { body, filename } = await roundCalendar(ctx, id(event.params.id), id(event.params.round), {
      origin: event.url.origin,
      host: event.url.host,
    });
    return new Response(body, {
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof NotFoundError) error(404, "Nicht gefunden");
    throw err;
  }
}
