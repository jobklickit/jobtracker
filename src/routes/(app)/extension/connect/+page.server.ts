// The browser extension opens this page; once the user confirms, it reads the new token from
// [data-extension-token] when the tab has loaded. So confirming stays a native form POST that answers with the whole
// page (no enhance), and nothing here may be cached (the load also runs after the action and sets the header).
import type { Actions, PageServerLoadEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { connectExtension } from "#lib/server/features/accounts/tokens.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export function load({ setHeaders }: PageServerLoadEvent) {
  setHeaders({ "cache-control": "no-store" });
}

export const actions = {
  default: async (event) => {
    const ctx = signedIn(event);
    try {
      const { key } = await connectExtension(ctx);
      return { key };
    } catch (cause) {
      console.error("extension connect failed", cause instanceof Error ? cause.name : "error");
      error(502, "Die Erweiterung konnte nicht verbunden werden.");
    }
  },
} satisfies Actions;
