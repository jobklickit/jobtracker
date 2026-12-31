// The unversioned /api alias of the agent's callback; answers marked
// deprecated with the /api/v1/ successor.
import { markLegacy } from "#lib/server/http/public-api.ts";
import * as v1 from "../../v1/agent/context/+server.ts";

type Event = Parameters<typeof v1.GET>[0];
const legacy = (handler: (event: Event) => Promise<Response>) => async (event: Event) =>
  markLegacy(event.request, new URL(event.request.url).pathname, await handler(event));

export const GET = legacy(v1.GET);
export const HEAD = legacy(v1.HEAD);
export const fallback = legacy(v1.fallback);
