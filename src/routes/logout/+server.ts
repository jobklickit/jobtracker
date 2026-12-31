import type { RequestEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { signOut } from "#lib/server/features/accounts/signin.ts";
import { addFlash } from "#lib/server/http/flash.ts";

/** Back to the login with a word that it worked: matters on shared computers. POST only (SvelteKit checks the origin). */
export async function POST({ request, cookies }: RequestEvent) {
  await signOut(request.headers);
  addFlash(cookies, "Du bist abgemeldet.");
  redirect(303, "/login");
}
