import type { LayoutServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { env } from "#lib/server/env.ts";
import { shellData } from "#lib/server/features/accounts/shell.ts";
import { takeFlash } from "#lib/server/http/flash.ts";
import { signedInLoad } from "#lib/server/http/signed-in.ts";

export async function load({ locals, url, cookies, depends }: LayoutServerLoadEvent) {
  // The open-suggestion count follows the agent's deliveries and the Entdecken page's writes.
  depends("app:suggestions");
  if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  const shell = await shellData(signedInLoad({ locals, url }));
  return {
    shell: {
      firstName: shell.firstName,
      isStaff: shell.isStaff,
      openSuggestions: shell.openSuggestions,
      inviteUrl: `${url.origin}/invite/${shell.inviteKey}`,
      helpUrl: `${env.publicSiteUrl}/docs/`,
      flash: takeFlash(cookies),
    },
    // Until the address is confirmed: the notice above the page (VerifyNotice).
    emailVerified: shell.emailVerified,
  };
}
