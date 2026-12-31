// The job page's Passung writes:
// "Erfülle ich", "Abgleich" and "Erneut analysieren". The job page's load shows the results; the worker
// builds them and its live update re-runs that load. A plain form post (no JavaScript) returns to the job page with
// a toast.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import { confirmSkill, requestMatch } from "#lib/server/features/analysis/fit.ts";
import { reanalyze } from "#lib/server/features/analysis/pipeline.ts";
import type { Ctx } from "#lib/server/context.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

function jobId(params: { id: string }): number {
  if (!/^\d{1,15}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the Passung is on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}#passung`);
}

type Command = (ctx: Ctx, id: number, input: Record<string, unknown>) => Promise<{ notice?: string } & object>;

function action(op: string, command: Command, anchor: string) {
  return async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    const result = await act(event.request, async (input) => ({
      op,
      ...(await command(signedIn(event), id, input)),
    }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    if (failed(result)) addFlash(event.cookies, Object.values(result.data.errors).flat().join(" "), "error");
    else if ("notice" in result && typeof result.notice === "string") addFlash(event.cookies, result.notice);
    redirect(303, `/jobs/${id}${anchor}`);
  };
}

export const actions = {
  confirm: action("confirm", (ctx, id, input) => confirmSkill(ctx, id, input), "#passung"),
  match: action("match", (ctx, id) => requestMatch(ctx, id), "#passung"),
  reanalyze: action("reanalyze", (ctx, id) => reanalyze(ctx, id), ""),
} satisfies Actions;
