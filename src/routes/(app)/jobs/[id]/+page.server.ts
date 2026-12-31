// The job page: one load, one
// action per write. Each action parses nothing itself: the command does, and returns its notice.
import { error, redirect } from "@sveltejs/kit";
import {
  acceptOffer,
  archiveJob,
  changeStatus,
  deleteJob,
  reopenJob,
  restoreJob,
  saveApplicationDate,
  saveDetails,
  saveTags,
  setInterest,
  withdrawJob,
} from "#lib/server/features/jobs/header.ts";
import { captureText, retryFetch } from "#lib/server/features/jobs/content.ts";
import {
  addContact,
  CONTACT_REMOVED,
  CONTACT_SAVED,
  deleteContact,
  updateContact,
} from "#lib/server/features/jobs/contacts.ts";
import { startMatchOnVisit } from "#lib/server/features/analysis/fit.ts";
import { passung as jobPassung } from "#lib/server/features/analysis/passung.ts";
import { jobDocuments } from "#lib/server/features/documents/queries.ts";
import { jobInterview } from "#lib/server/features/interview/queries.ts";
import { jobPage, markViewed } from "#lib/server/features/jobs/page.ts";
import { jobNotes } from "#lib/server/features/notes/queries.ts";
import { jobPlanner } from "#lib/server/features/planner/queries.ts";
import { NotFoundError } from "#lib/server/errors.ts";
import { act } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";
import type { Ctx } from "#lib/server/context.ts";
import type { PageServerLoadEvent, Actions, RequestEvent } from "./$types";

type Fields = Record<string, string | string[]>;

/** The job id from the URL; anything but a plain number is a 404. */
function jobId(params: { id: string }): number {
  if (!/^\d{1,15}$/.test(params.id)) error(404, "Nicht gefunden");
  return Number(params.id);
}

/** A contact id from the form; a bad one is as missing as a foreign one. */
function contactId(fields: Fields): number {
  const value = fields.contact;
  if (typeof value !== "string" || !/^\d{1,15}$/.test(value)) throw new NotFoundError();
  return Number(value);
}

export async function load(event: PageServerLoadEvent) {
  const id = jobId(event.params);
  event.depends(`job:${id}`);
  const ctx = signedInLoad(event);
  try {
    // Opening the page starts the Abgleich when it is due (features/analysis/fit.ts); the job then shows as processing.
    if (event.request.method === "GET") await startMatchOnVisit(ctx, id);
    const [job, notes, planner, passung, documents, interview] = await Promise.all([
      jobPage(ctx, id),
      jobNotes(ctx, id),
      jobPlanner(ctx, id, { doc: event.url.searchParams.get("doc") }),
      jobPassung(ctx, id),
      jobDocuments(ctx, id, { doc: event.url.searchParams.get("doc") }),
      jobInterview(ctx, id),
    ]);
    // Opening the page (not a HEAD request from a link preview) clears the unread marker. After the reads: a write
    // empties the load's read cache (db/read-cache.ts), and the page does not show the marker.
    if (event.request.method === "GET") await markViewed(ctx, id);
    return { job, notes, planner, passung: passung!, documents, interview };
  } catch (err) {
    if (err instanceof NotFoundError) error(404, "Nicht gefunden");
    throw err;
  }
}

/** An action that runs `command` on this page's job and answers `{op, notice}`. */
function action(
  op: string,
  command: (ctx: Ctx, id: number, fields: Fields) => Promise<{ notice: string } | void>,
  notice = "",
) {
  return async (event: RequestEvent) => {
    const id = jobId(event.params);
    return act(event.request, async (fields) => {
      const result = await command(signedIn(event), id, fields);
      return { op, notice: result?.notice ?? notice };
    });
  };
}

export const actions = {
  status: action("status", (ctx, id, fields) => changeStatus(ctx, id, fields)),
  withdraw: action("withdraw", (ctx, id) => withdrawJob(ctx, id)),
  reopen: action("reopen", (ctx, id) => reopenJob(ctx, id)),
  acceptOffer: action("acceptOffer", (ctx, id) => acceptOffer(ctx, id, true)),
  unacceptOffer: action("unacceptOffer", (ctx, id) => acceptOffer(ctx, id, false)),
  archive: action("archive", (ctx, id) => archiveJob(ctx, id)),
  restore: action("restore", (ctx, id) => restoreJob(ctx, id)),
  applicationDate: action("applicationDate", (ctx, id, fields) => saveApplicationDate(ctx, id, fields)),
  details: action("details", (ctx, id, fields) => saveDetails(ctx, id, fields)),
  tags: action("tags", (ctx, id, fields) => saveTags(ctx, id, fields)),
  interest: action("interest", async (ctx, id, fields) => void (await setInterest(ctx, id, fields))),
  capture: action("capture", (ctx, id, fields) => captureText(ctx, id, fields)),
  retry: action("retry", (ctx, id) => retryFetch(ctx, id)),
  addContact: action("addContact", async (ctx, id, fields) => void (await addContact(ctx, id, fields)), CONTACT_SAVED),
  updateContact: action(
    "updateContact",
    (ctx, id, fields) => updateContact(ctx, id, contactId(fields), fields),
    CONTACT_SAVED,
  ),
  deleteContact: action(
    "deleteContact",
    (ctx, id, fields) => deleteContact(ctx, id, contactId(fields)),
    CONTACT_REMOVED,
  ),

  delete: async (event) => {
    const id = jobId(event.params);
    const result = await act(event.request, () => deleteJob(signedIn(event), id));
    if (result) return result;
    redirect(303, "/");
  },
} satisfies Actions;
