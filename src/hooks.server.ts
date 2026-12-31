import type { Handle } from "@sveltejs/kit/hooks";
import { currentSession } from "#lib/server/features/accounts/signin.ts";
import { shortcutRedirect } from "#lib/server/features/jobs/capture.ts";
import { extensionPreflight, publicHeaders } from "#lib/server/http/cors.ts";
import { crossSiteForm } from "#lib/server/http/csrf.ts";
import { markLegacy } from "#lib/server/http/public-api.ts";
import { limitRequest } from "#lib/server/http/rate-limit.ts";
import { withSecurityHeaders } from "#lib/server/http/security.ts";

export const handle: Handle = async ({ event, resolve }) => {
  // The browser extension's CORS preflight carries no credentials: answered first.
  const preflight = extensionPreflight(event.request);
  if (preflight) return preflight;

  // Forged cross-site form posts (Kit's own check, minus the token APIs; see http/csrf.ts).
  const forged = crossSiteForm(event.request, event.url);
  if (forged) return forged;

  // <app>/https://example.com/job opens Stelle hinzufügen with that link; no route can match a nested scheme.
  const shortcut = shortcutRedirect(event.request.method, event.url);
  if (shortcut) return shortcut;

  const session = await currentSession(event.request.headers);
  event.locals.user = session?.user ?? null;
  event.locals.session = session ? { token: session.token } : null;

  // Rate limits for writes (sign-in, sign-up, feedback, everything else per user or IP); see http/rate-limit.ts.
  const limited = await limitRequest(event);
  const response = limited ? markLegacy(event.request, event.url.pathname, limited) : await resolve(event);
  // The old app's security headers on every answer.
  const secured = withSecurityHeaders(response);
  // CORS for the extension's origins; the agent-discovery Link header on / and /login.
  return publicHeaders(event.request, event.url, secured);
};
