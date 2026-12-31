// The job page's Gespräch tab writes here;
// the page itself is /jobs/<id>, whose load reads the tab with `jobInterview`. With JavaScript an action
// answers its result and the page's load runs again; a plain form post comes back to the tab with the notice or the
// error as a toast. Editing and deleting an interview note are the Notizen card's actions (/jobs/<id>/notes).
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, redirect, type RequestEvent } from "@sveltejs/kit";
import {
  addInterviewNote,
  addThanks,
  createItem,
  createRound,
  deleteItem,
  deleteRound,
  SAVED,
  saveAnswer,
  saveRound,
  setItemState,
} from "#lib/server/features/interview/commands.ts";
import { requestPrep } from "#lib/server/features/interview/tasks.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";

type Fields = Record<string, string | string[]>;

function jobId(params: { id: string }): number {
  if (!/^\d{1,18}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** Nothing to show here: the tab is on the job page. */
export function load({ params }: PageServerLoadEvent) {
  redirect(303, `/jobs/${jobId(params)}#gespraech`);
}

/** Runs the command; a plain form post goes back to the tab with a toast instead of an action result. */
function action(op: string, command: (ctx: Ctx, id: number, fields: Fields) => Promise<object | void>, notice = SAVED) {
  return async (event: RequestEvent<{ id: string }>) => {
    const id = jobId(event.params);
    const result = await act(event.request, async (fields) => ({
      op,
      notice,
      ...(await command(signedIn(event), id, fields)),
    }));
    if (event.request.headers.get("x-sveltekit-action") === "true") return result;
    if (failed(result)) {
      const messages = Object.values(result.data.errors).flat();
      addFlash(event.cookies, messages.join(" ") || "Nicht gespeichert. Bitte erneut versuchen.", "error");
    } else if (result.notice) addFlash(event.cookies, result.notice);
    redirect(303, `/jobs/${id}#gespraech`);
  };
}

export const actions = {
  itemCreate: action("itemCreate", (ctx, id, fields) => createItem(ctx, id, fields)),
  itemState: action("itemState", (ctx, id, fields) => setItemState(ctx, id, fields)),
  itemDelete: action("itemDelete", (ctx, id, fields) => deleteItem(ctx, id, fields)),
  answer: action("answer", (ctx, id, fields) => saveAnswer(ctx, id, fields)),
  // The suggestions arrive with the live update; nothing to confirm now.
  prepare: action("prepare", (ctx, id, fields) => requestPrep(ctx, id, fields), ""),
  roundCreate: action("roundCreate", (ctx, id) => createRound(ctx, id)),
  roundSave: action("roundSave", (ctx, id, fields) => saveRound(ctx, id, fields)),
  roundDelete: action("roundDelete", (ctx, id, fields) => deleteRound(ctx, id, fields)),
  thanks: action("thanks", (ctx, id, fields) => addThanks(ctx, id, fields)),
  note: action("note", async (ctx, id, fields) => {
    const { note, replayed } = await addInterviewNote(ctx, id, fields);
    return { id: note.id, replayed };
  }),
} satisfies Actions;
