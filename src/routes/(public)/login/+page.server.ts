import type { Actions, PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { getDb } from "#lib/server/db/client.ts";
import { safeNext, signIn } from "#lib/server/features/accounts/signin.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { takeFlash } from "#lib/server/http/flash.ts";

export function load({ locals, url, cookies }: PageServerLoadEvent) {
  const next = url.searchParams.get("next") ?? "";
  if (locals.user) redirect(303, safeNext(next, url.origin) || "/");
  // "Du bist abgemeldet." and the like, shown in place.
  return { next, notices: takeFlash(cookies) };
}

export const actions = {
  async default({ request, url }) {
    const headers = request.headers;
    const result = await act(request, (fields) => signIn(getDb(), fields, { headers, origin: url.origin }));
    if (failed(result)) return result;
    redirect(303, result.target);
  },
} satisfies Actions;
