// Feedback: `?seite=` is the local page the form was opened from and where saving leads back.
import type { Actions, PageServerLoadEvent } from "./$types";
import { redirect } from "@sveltejs/kit";
import { localPath, sendFeedback } from "#lib/server/features/feedback/feedback.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export function load({ url }: PageServerLoadEvent) {
  return { page: localPath(url.searchParams.get("seite") ?? "") };
}

export const actions = {
  default: async (event) => {
    const result = await act(event.request, (fields) => sendFeedback(signedIn(event), fields));
    if ("redirect" in result) {
      addFlash(event.cookies, "Danke für dein Feedback!");
      redirect(303, result.redirect);
    }
    return result;
  },
} satisfies Actions;
