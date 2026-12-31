// "E-Mails dieses Suchagenten abbestellen": the one-click link from the agent's mail, no login.
import type { RequestEvent } from "./$types";
import { getDb } from "#lib/server/db/client.ts";
import { unsubscribeAgent } from "#lib/server/features/finder/mails.ts";

const PLAIN = { "content-type": "text/plain; charset=utf-8" };

export async function GET({ params }: RequestEvent) {
  const { status, text } = await unsubscribeAgent(getDb(), params.token);
  return new Response(text, { status, headers: PLAIN });
}

/** Link checkers probe with HEAD: it answers like GET but never switches the mails off. */
export async function HEAD({ params }: RequestEvent) {
  const { status } = await unsubscribeAgent(getDb(), params.token, { dryRun: true });
  return new Response(null, { status, headers: PLAIN });
}
