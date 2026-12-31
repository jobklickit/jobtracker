// SvelteKit's cross-site form check (kit/src/runtime/server/csrf.js), with the token-authenticated APIs left out.
// Kit can only switch its own check off for every path (`csrf.trustedOrigins: ["*"]` in vite.config.ts); this one
// runs first in hooks.server.ts instead. The exempt paths never act on a session cookie: the public API refuses
// session writes (http/public-api.ts), MCP has no sessions, and the job agent authenticates with a shared secret. So
// a bodiless `DELETE /api/v1/jobs/1` from a script, or a form-encoded API post, is not refused as a forged form.

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const FORM_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data", "text/plain", "text/ping"];

/** Paths whose writes authenticate with a token or secret, never with the session cookie. */
export function tokenAuthenticated(pathname: string): boolean {
  return pathname.startsWith("/api/") || pathname === "/mcp" || pathname.startsWith("/mcp/");
}

/** A browser could send this cross-site without a CORS preflight (no content type, or a form one). */
function skipsPreflight(request: Request): boolean {
  const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  return !type || FORM_TYPES.includes(type);
}

/** The 403 SvelteKit answers a cross-site form submission with, or null when the request may pass. */
export function crossSiteForm(request: Request, url: URL): Response | null {
  if (!MUTATING.has(request.method) || tokenAuthenticated(url.pathname) || !skipsPreflight(request)) return null;
  if (request.headers.get("origin") === url.origin) return null;
  const message = `Cross-site ${request.method} form submissions are forbidden`;
  if (request.headers.get("accept") === "application/json") return Response.json({ message }, { status: 403 });
  return new Response(message, { status: 403, headers: { "content-type": "text/plain;charset=UTF-8" } });
}
