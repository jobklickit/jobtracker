// "Tägliche Zusammenfassung abbestellen": the one-click link from the mail, no login.
import type { RequestEvent } from "./$types";
import { getDb } from "#lib/server/db/client.ts";
import { unsubscribe } from "#lib/server/features/notifications/unsubscribe.ts";

const PLAIN = { "content-type": "text/plain; charset=utf-8" };

export async function GET({ params }: RequestEvent) {
  const { status, text } = await unsubscribe(getDb(), "daily", params.token);
  return new Response(text, { status, headers: PLAIN });
}

/** Link checkers probe with HEAD: it answers like GET but never switches the mail off. */
export async function HEAD({ params }: RequestEvent) {
  const { status } = await unsubscribe(getDb(), "daily", params.token, { dryRun: true });
  return new Response(null, { status, headers: PLAIN });
}
