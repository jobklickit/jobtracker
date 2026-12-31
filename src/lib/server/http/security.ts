// The security headers of every answer. They never replace a header the route set itself (MCP
// and the calendar feed send `Referrer-Policy: no-referrer`).

export const SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
} as const;

function apply(headers: Headers) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (!headers.has(name)) headers.set(name, value);
}

/** Adds the security headers to `response`. */
export function withSecurityHeaders(response: Response): Response {
  try {
    apply(response.headers);
    return response;
  } catch {
    // A fetched response's headers cannot change: a copy then.
    const copy = new Response(response.body, response);
    apply(copy.headers);
    return copy;
  }
}
