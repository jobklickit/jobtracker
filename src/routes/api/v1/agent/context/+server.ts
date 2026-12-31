// The job agent's context callback (an external contract). The feature answers; this only sends.
import type { RequestEvent } from "./$types";
import { getDb } from "#lib/server/db/client.ts";
import { agentContext, notAllowed } from "#lib/server/features/finder/agent-api.ts";
import { send } from "#lib/server/http/agent-api.ts";

export const GET = async ({ request }: RequestEvent) => send(await agentContext(getDb(), request));
export const HEAD = async ({ request }: RequestEvent) => send(await agentContext(getDb(), request), { head: true });
export const fallback = async ({ request }: RequestEvent) => send(notAllowed("context", request.method));
