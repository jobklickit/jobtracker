import type { LayoutServerLoadEvent } from "./$types";
import { env } from "#lib/server/env.ts";

/** The signed-out pages and the legal pages: what the slim top bar and the footer need, and the app's own address
 *  for the pages' canonical links. */
export function load({ locals }: LayoutServerLoadEvent) {
  return {
    site: {
      publicSiteUrl: env.publicSiteUrl,
      appSiteUrl: env.appSiteUrl,
      signedIn: locals.user !== null,
    },
  };
}
