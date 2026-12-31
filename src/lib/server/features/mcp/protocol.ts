// The MCP endpoint over Streamable HTTP: what wraps the SDK server
// of ./server.ts. Stateless, plain JSON answers, no sessions and no event streams, for both protocol eras:
//
// - 2026-07-28 ("modern"): the version and capabilities travel in every request's `_meta`; the SDK's createMcpHandler
//   checks them, the MCP-Protocol-Version, Mcp-Method and Mcp-Name headers, and answers server/discover.
// - 2025-11-25, 2025-06-18, 2025-03-26 ("legacy"): initialize, then requests carrying MCP-Protocol-Version (missing:
//   2025-03-26); each request gets a fresh SDK server over a stateless JSON transport. Only 2025-03-26 had JSON-RPC
//   batches: those are split here and answered message by message. 2024-11-05 is gone: it defined the HTTP+SSE
//   transport, which this server never spoke; a client asking for it is offered 2025-11-25.
//
// Around the SDK, in this order: the Origin check (403), POST only (405), the token (401; failed sign-ins limited per
// IP), the per-user limit of 60 messages a minute, the request budget (413), then the answer, bounded by the response
// budget. The token goes in the Authorization header ("Bearer <token>" or "Token <token>"); an MCP-scoped token also
// in the URL (/mcp/<token>) for chat apps whose connector dialog has no header field.
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import type { RequestEvent } from "@sveltejs/kit";
import { getDb } from "../../db/client.ts";
import { env } from "../../env.ts";
import { isExtensionOrigin } from "../../http/cors.ts";
import { clientIp, overLimit, tooManyRequests } from "../../http/rate-limit.ts";
import { tokenOwner, type TokenOwner } from "../accounts/tokens.ts";
import { authInfo, buildServer, limits } from "./server.ts";

export { limits };

/** Per user; the providers call from shared IPs, so a per-IP limit doesn't fit here. */
export const CALLS_PER_MINUTE = 60;
/**
 * Failed sign-ins per client IP and minute. Generous, because Claude's and other providers' servers share IPs; a key
 * has 256 bits, so this bounds the work and the noise of a wrong token retried, not guessing.
 */
export const FAILED_SIGNINS_PER_MINUTE = 20;
export const MAX_BATCH = 10;
/** The one protocol version that had JSON-RPC batches. */
const BATCH_VERSION = "2025-03-26";

export const UNAUTHORIZED = "Ungültiger oder fehlender Token. Du findest ihn unter Einstellungen.";
export const URL_NEEDS_MCP_TOKEN =
  "Dieser Token gilt nicht in der Adresse. Nimm einen MCP-Token oder schick den Token im Authorization-Header.";

type McpEvent = Pick<RequestEvent, "request" | "url" | "getClientAddress">;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const JSON_TYPE = { "Content-Type": "application/json" };

/** A JSON-RPC error answer; `id` null where the request's id is unknown. */
const rpcError = (status: number, id: unknown, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, { status, headers: JSON_TYPE });

/** 2026-07-28 requests (and their error answers for malformed ones). */
const modern = createMcpHandler(buildServer, { legacy: "reject" });

/** A 2025-era request: a fresh server over a stateless transport that answers in plain JSON. */
async function legacy(request: Request, auth: AuthInfo, parsedBody: unknown): Promise<Response> {
  const server = buildServer({ authInfo: auth });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, { authInfo: auth, parsedBody });
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

/** One JSON-RPC message to the SDK, by era. */
async function serve(request: Request, auth: AuthInfo, message: unknown): Promise<Response> {
  if (await isLegacyRequest(request, message)) return legacy(request, auth, message);
  return modern.fetch(request, { authInfo: auth, parsedBody: message });
}

/** The app's own origin, the configured site's, or the browser extension's; anything else may be a rebinding page. */
function allowedOrigin(origin: string, url: URL): boolean {
  if (origin === url.origin || isExtensionOrigin(origin)) return true;
  try {
    return origin === new URL(env.appSiteUrl).origin;
  } catch {
    return false;
  }
}

/** The token's owner: from the Authorization header, or the URL key, which must be an MCP-scoped token. */
async function authenticate(request: Request, key: string): Promise<TokenOwner | "url-scope" | null> {
  if (key) {
    const owner = await tokenOwner(getDb(), key);
    if (!owner) return null;
    return owner.scope === "mcp" ? owner : "url-scope";
  }
  const header = request.headers.get("Authorization") ?? "";
  const space = header.indexOf(" ");
  if (space < 0 || !["bearer", "token"].includes(header.slice(0, space).toLowerCase())) return null;
  const value = header.slice(space + 1);
  return value ? tokenOwner(getDb(), value) : null;
}

function unauthorized(message: string): Response {
  const response = Response.json({ error: message }, { status: 401, headers: JSON_TYPE });
  response.headers.set("WWW-Authenticate", 'Bearer realm="jobklick.it"');
  return response;
}

/** The answer's body, read whole so the response budget can be checked; null for an answer without one. */
async function bodyOf(response: Response): Promise<string | null> {
  return response.status === 202 || response.body === null ? null : response.text();
}

/** Over a byte budget: the old app's plain error object, as for a missing token. */
const tooLarge = (what: "Request" | "Response") =>
  Response.json(
    { error: what === "Request" ? "Request too large" : "Response too large; use smaller batches or page sizes" },
    { status: 413, headers: JSON_TYPE },
  );

/** The request's headers for a new body. */
function headersFor(request: Request): Headers {
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  return headers;
}

/** A batch (2025-03-26 only): each message on its own, answers collected until the response budget is spent. */
async function batch(request: Request, auth: AuthInfo, messages: unknown[]): Promise<Response> {
  const answers: unknown[] = [];
  let size = 2;
  for (const message of messages) {
    const single = new Request(request.url, {
      method: "POST",
      headers: headersFor(request),
      body: JSON.stringify(message),
    });
    const text = await bodyOf(await serve(single, auth, message));
    if (text === null) continue;
    size += bytes(text) + 2;
    if (size > limits.response) return tooLarge("Response");
    answers.push(JSON.parse(text));
  }
  if (!answers.length) return new Response(null, { status: 202 });
  return Response.json(answers, { status: 200, headers: JSON_TYPE });
}

/** The answer to one request to /mcp or /mcp/<key>, any method. */
export async function respond(event: McpEvent, key = ""): Promise<Response> {
  const { request } = event;
  const origin = request.headers.get("Origin");
  if (origin !== null && !allowedOrigin(origin, event.url))
    return rpcError(403, null, -32600, "Forbidden: this Origin may not call the MCP server");
  // Stateless: no event stream to open (GET) and no session to end (DELETE).
  if (request.method !== "POST") return notAllowed();

  const owner = await authenticate(request, key);
  if (owner === null || owner === "url-scope") {
    if (await overLimit(`mcp-signin:${clientIp(event)}`, FAILED_SIGNINS_PER_MINUTE, 60)) return tooManyRequests(60);
    return unauthorized(owner === "url-scope" ? URL_NEEDS_MCP_TOKEN : UNAUTHORIZED);
  }
  const { user, scope } = owner;
  if (await overLimit(`mcp:${user.id}`, CALLS_PER_MINUTE, 60)) return tooManyRequests(60);

  const length = request.headers.get("Content-Length")?.trim();
  if (length && /^\d+$/.test(length) && Number(length) > limits.request) return tooLarge("Request");
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > limits.request) return tooLarge("Request");
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return rpcError(400, null, -32700, "Parse error");
  }
  // The body is read: the SDK gets the parsed message and a request with the same headers.
  const forward = new Request(request.url, { method: "POST", headers: headersFor(request), body: raw });
  const auth = authInfo(user, scope);

  if (Array.isArray(message)) {
    const version = request.headers.get("MCP-Protocol-Version") ?? BATCH_VERSION;
    if (version !== BATCH_VERSION)
      return rpcError(400, null, -32600, `Batches are only supported in protocol version ${BATCH_VERSION}`);
    if (!message.length || message.length > MAX_BATCH)
      return rpcError(400, null, -32600, `Batch must contain 1–${MAX_BATCH} messages`);
    if (message.length > 1 && (await overLimit(`mcp:${user.id}`, CALLS_PER_MINUTE, 60, { amount: message.length - 1 })))
      return tooManyRequests(60);
    return batch(forward, auth, message);
  }

  const response = await serve(forward, auth, message);
  const text = await bodyOf(response);
  if (text === null) return new Response(null, { status: response.status });
  if (bytes(text) > limits.response) return tooLarge("Response");
  const headers = new Headers({ "Content-Type": response.headers.get("Content-Type") ?? "application/json" });
  const allow = response.headers.get("Allow");
  if (allow) headers.set("Allow", allow);
  return new Response(text, { status: response.status, headers });
}

/** Every method but POST: 405 with `Allow: POST` and a JSON-RPC error (no session or stream to open). */
export function notAllowed(): Response {
  const response = rpcError(405, null, -32600, "Method not allowed");
  response.headers.set("Allow", "POST");
  return response;
}

/** The headers every MCP answer carries. */
export function withMcpHeaders(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
