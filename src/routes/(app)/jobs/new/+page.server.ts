// Stelle hinzufügen: `?url=` pre-fills the link, `?step=` picks the tab, `?via=shortcut`
// (from the address-bar shortcut) is passed on to the save. "Übernehmen" previews the listing without saving.
// "Importieren" adds every job in an uploaded file, then Start shows the counts.
import type { Actions, PageServerLoadEvent } from "./$types";
import { fail, redirect } from "@sveltejs/kit";
import { stepOf } from "#lib/schemas/intake.ts";
import { captureJob } from "#lib/server/features/jobs/capture.ts";
import { importJobsFile, importNotice } from "#lib/server/features/jobs/file-import.ts";
import { previewListing } from "#lib/server/features/jobs/intake.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export function load({ url }: PageServerLoadEvent) {
  return {
    url: url.searchParams.get("url") ?? "",
    step: stepOf(url.searchParams.get("step")),
    shortcut: url.searchParams.get("via") === "shortcut",
  };
}

export const actions = {
  save: async (event) => {
    const result = await act(event.request, (fields) => captureJob(signedIn(event), fields));
    if (failed(result)) return result;
    addFlash(event.cookies, result.created ? "Bewerbung angelegt" : "Diese Stelle ist schon gespeichert.");
    redirect(303, `/jobs/${result.id}`);
  },
  preview: async (event) => {
    const result = await act(event.request, async (fields) => {
      const url = typeof fields.url === "string" ? fields.url : "";
      return { url, preview: await previewListing(signedIn(event), url) };
    });
    // `preview: null` tells the page (also without JavaScript) that the listing could not be read.
    return failed(result) ? fail(400, { ...result.data, preview: null }) : result;
  },
  /** The file in field `file`. Found something: to Start with the counts; nothing: `imported` says so on the tab. */
  file: async (event) => {
    const file = (await event.request.clone().formData()).get("file");
    const result = await act(event.request, () => importJobsFile(signedIn(event), file instanceof File ? file : null));
    if (failed(result)) return result;
    const notice = importNotice(result);
    if (!notice) return { imported: result };
    addFlash(event.cookies, notice);
    redirect(303, "/");
  },
} satisfies Actions;
