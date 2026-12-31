// Headers on every response: CORS for the browser extension
// (moz-extension:// and chrome-extension:// origins; the API still needs a token, so no credentials are allowed), and
// the agent-discovery Link header on the entry pages. hooks.server.ts calls these two.
import { DISCOVERY_LINK } from "../features/api/discovery.ts";

const EXTENSION = /^(?:moz|chrome)-extension:\/\//;

// PUT is missing on purpose: the extension's host permission lets it send PUT anyway.
const CORS = {
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

/** A browser extension's origin (moz-extension://…, chrome-extension://…). */
export const isExtensionOrigin = (origin: string) => EXTENSION.test(origin);

const extensionOrigin = (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  return isExtensionOrigin(origin) ? origin : null;
};

/** The extension's preflight, answered before anything else: it carries no Authorization header. */
export function extensionPreflight(request: Request): Response | null {
  const origin = extensionOrigin(request);
  if (!origin || request.method !== "OPTIONS") return null;
  return new Response(null, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      ...CORS,
      Vary: "Origin",
    },
  });
}

/** The extension's CORS headers and the discovery Link header, on any response. */
export function publicHeaders(request: Request, url: URL, response: Response): Response {
  const origin = extensionOrigin(request);
  const link = url.pathname === "/" || url.pathname === "/login";
  if (!origin && !link) return response;
  // A copy: a fetched response's headers cannot change.
  const out = new Response(response.body, response);
  if (origin) {
    out.headers.set("Access-Control-Allow-Origin", origin);
    for (const [name, value] of Object.entries(CORS)) out.headers.set(name, value);
    out.headers.set("Vary", "Origin");
  }
  if (link) {
    const existing = out.headers.get("Link");
    out.headers.set("Link", existing ? `${existing}, ${DISCOVERY_LINK}` : DISCOVERY_LINK);
  }
  return out;
}
