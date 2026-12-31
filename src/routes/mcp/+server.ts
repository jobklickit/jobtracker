// The MCP server: the token in the Authorization header. The feature
// answers every method (POST, else 405); this only sends.
import type { RequestEvent } from "./$types";
import { respond, withMcpHeaders } from "#lib/server/features/mcp/protocol.ts";

export const fallback = async (event: RequestEvent) => withMcpHeaders(await respond(event));
