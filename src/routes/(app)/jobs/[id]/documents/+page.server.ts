// The documents' writes; the
// editor itself is the job page's document view (/jobs/<id>#kommunikation), whose load reads everything with
// `jobDocuments`. With JavaScript an action answers its result and the page's load runs again; a plain form post
// comes back to the document view with the notice or the error as a toast.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import {
  createDocument,
  deleteDocument,
  deleteTemplate,
  draftFollowUp,
  editDocumentParagraph,
  generateDocument,
  restoreVersion,
  rewriteDocument,
  saveCvSettings,
  saveDocument,
  saveTemplate,
  tailorJobCv,
  toggleCvChange,
} from "#lib/server/features/documents/commands.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";

type Fields = Record<string, string | string[]>;

function jobId(params: { id: string }): number {
  if (!/^\d{1,18}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the documents are on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}#kommunikation`);
}

/** Runs the command; a plain form post goes back to the document view with a toast instead of an action result. */
function action<T extends { notice?: string; selected?: number | null }>(
  op: string,
  command: (ctx: Ctx, id: number, fields: Fields) => Promise<T>,
) {
  return async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    const result = await act(event.request, async (fields) => ({
      op,
      ...(await command(signedIn(event), id, fields)),
    }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    let doc = "";
    if (failed(result)) {
      const messages = Object.values(result.data.errors).flat();
      addFlash(event.cookies, messages.join(" ") || "Nicht gespeichert. Bitte erneut versuchen.", "error");
    } else {
      if (result.notice) addFlash(event.cookies, result.notice);
      if (result.selected) doc = `?doc=${result.selected}`;
      if (op.startsWith("cv")) doc = "?doc=cv";
    }
    redirect(303, `/jobs/${id}${doc}#kommunikation`);
  };
}

export const actions = {
  save: action("save", saveDocument),
  create: action("create", createDocument),
  delete: action("delete", deleteDocument),
  restore: action("restore", restoreVersion),
  saveTemplate: action("saveTemplate", saveTemplate),
  deleteTemplate: action("deleteTemplate", deleteTemplate),
  generate: action("generate", generateDocument),
  rewrite: action("rewrite", rewriteDocument),
  paragraph: action("paragraph", editDocumentParagraph),
  cvTailor: action("cvTailor", (ctx, id) => tailorJobCv(ctx, id)),
  cvToggle: action("cvToggle", toggleCvChange),
  cvSettings: action("cvSettings", saveCvSettings),
  // Start's "Für dich erledigt": the follow-up mail for one job, written by the AI on opening the sheet.
  followUp: async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    return act(event.request, async () => ({ op: "followUp", draft: await draftFollowUp(signedIn(event), id) }));
  },
} satisfies Actions;
