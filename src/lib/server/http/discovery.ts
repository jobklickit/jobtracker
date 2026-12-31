// Serves the discovery documents: GET and HEAD only, readable from
// any origin, generated once per APP_SITE_URL.
import { env } from "../env.ts";
import { documents, type Document, type DocumentPath } from "../features/api/discovery.ts";

let cache: { app: string; documents: Record<DocumentPath, Document> } | null = null;

const SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export function serveDocument(request: Request, path: DocumentPath): Response {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    // The 405 of a GET-only page; writes also answer `Vary: Cookie`.
    const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8", Allow: "GET, HEAD" };
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers.Vary = "Cookie";
    return new Response(null, { status: 405, headers: { ...headers, ...SECURITY_HEADERS } });
  }
  const app = env.appSiteUrl.replace(/\/$/, "");
  if (cache?.app !== app) cache = { app, documents: documents(app) };
  const { body, media } = cache.documents[path];
  return new Response(method === "HEAD" ? null : body, {
    headers: { "Content-Type": `${media}; charset=utf-8`, "Access-Control-Allow-Origin": "*", ...SECURITY_HEADERS },
  });
}

/** A document's route: every method goes to `serveDocument`. */
export const documentRoute = (path: DocumentPath) => (event: { request: Request }) =>
  serveDocument(event.request, path);
