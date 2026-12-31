import type { LayoutServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { env } from "#lib/server/env.ts";
import { takeFlash } from "#lib/server/http/flash.ts";

/** The setup's frame: signed in only; the notices of the previous step (flash) are shown once as toasts. */
export function load({ locals, url, cookies }: LayoutServerLoadEvent) {
  if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  return { helpUrl: `${env.publicSiteUrl}/docs/`, flash: takeFlash(cookies), path: url.pathname + url.search };
}
