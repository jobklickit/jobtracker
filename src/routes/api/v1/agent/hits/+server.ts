// The job agent's delivery callback (an external contract). The feature answers; this only sends.
import type { RequestEvent } from "./$types";
import { getDb } from "#lib/server/db/client.ts";
import { agentHits, notAllowed } from "#lib/server/features/finder/agent-api.ts";
import { send } from "#lib/server/http/agent-api.ts";

export const POST = async ({ request }: RequestEvent) => send(await agentHits(getDb(), request));
export const fallback = async ({ request }: RequestEvent) => send(notAllowed("hits", request.method));
