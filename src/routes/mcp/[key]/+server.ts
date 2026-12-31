// POST /mcp/<token>: an MCP-scoped token in the URL, for chat apps whose connector dialog has no header field.
import type { RequestEvent } from "./$types";
import { respond, withMcpHeaders } from "#lib/server/features/mcp/protocol.ts";

export const fallback = async (event: RequestEvent) => withMcpHeaders(await respond(event, event.params.key));
