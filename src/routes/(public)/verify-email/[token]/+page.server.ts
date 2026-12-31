import type { PageServerLoadEvent } from "./$types";
import { verifyEmail } from "#lib/server/features/accounts/recovery.ts";

// The token is in the address: a Referer carries only the origin on (not `no-referrer`, which would send `Origin:
// null` with the form and fail the cross-site check), no cache keeps the page.
const PRIVATE = { "referrer-policy": "strict-origin", "cache-control": "no-store" };

/** Opening the link confirms the address (repeating it changes nothing), signed in or not. */
export async function load({ params, setHeaders }: PageServerLoadEvent) {
  setHeaders(PRIVATE);
  return { verified: await verifyEmail(params.token) };
}
