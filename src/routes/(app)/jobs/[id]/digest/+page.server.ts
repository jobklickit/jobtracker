// "Das Wichtigste" and "Über <Firma>" start here; the job page's
// load shows them. The page posts on its own while automatic AI is on; the worker builds the summary and the live
// update re-runs the job page's load. A plain form post (no JavaScript) returns to the job page with a toast.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import { requestCompany } from "#lib/server/features/analysis/company.ts";
import { requestDigest } from "#lib/server/features/analysis/digest.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";

function jobId(params: { id: string }): number {
  if (!/^\d{1,15}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the summaries are on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}`);
}

function action(op: string, command: (ctx: Ctx, id: number) => Promise<{ notice: string }>, anchor: string) {
  return async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    const result = await act(event.request, async () => ({ op, ...(await command(signedIn(event), id)) }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    if (failed(result)) addFlash(event.cookies, Object.values(result.data.errors).flat().join(" "), "error");
    else if (result.notice) addFlash(event.cookies, result.notice);
    redirect(303, `/jobs/${id}#${anchor}`);
  };
}

export const actions = {
  digest: action("digest", requestDigest, "glance"),
  company: action("company", requestCompany, "firma"),
} satisfies Actions;
