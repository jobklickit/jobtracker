// Addresses that several places link to (navigation, settings, onboarding, capture).

/** The browser extension: the published Firefox add-on. */
export const EXTENSION_URL = "https://addons.mozilla.org/de/firefox/addon/jobklickit/";

/** The feedback page, with the page the user came from (`seite`), or plain on the feedback page itself. */
export function feedbackUrl(from: { pathname: string; search: string }): string {
  if (from.pathname === "/feedback") return "/feedback";
  return `/feedback?seite=${encodeURIComponent(from.pathname + from.search)}`;
}
