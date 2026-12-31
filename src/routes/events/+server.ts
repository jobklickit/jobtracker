// Live updates for the signed-in user's tab: a server-sent-event stream, opened by the app shell.
import type { RequestEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { tooManyRequests } from "#lib/server/http/rate-limit.ts";
import { MAX_STREAMS_PER_USER, openStreams } from "#lib/server/live/hub.ts";
import { listen } from "#lib/server/live/listener.ts";
import { eventStream } from "#lib/server/live/stream.ts";

export async function GET({ locals, request }: RequestEvent) {
  if (!locals.user) error(401, "Nicht angemeldet");
  // Refused: the tab retries with its backoff (lib/live/client.ts) and gets in once another tab closed.
  if (openStreams(locals.user.id) >= MAX_STREAMS_PER_USER) return tooManyRequests(60);
  await listen();
  return eventStream(locals.user.id, { signal: request.signal });
}
