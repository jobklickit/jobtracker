import { env } from "#lib/server/env.ts";

/** What the privacy notice depends on, from the deployment's settings, so the page stays right when it changes. */
export function load() {
  return {
    contact: env.privacyContact,
    hoster: env.privacyHoster,
    // Only whether feedback is forwarded by mail; the address stays on the server.
    feedbackEmail: Boolean(env.feedbackEmail),
    // The shared AI key's provider (old: the staff-managed LLMSettings row without a user, when enabled). The
    // rewrite has no AI feature yet, so there is no shared key to name; the AI feature's query replaces this.
    sharedProvider: "",
  };
}
