// Profil: one load, one action per operation. `?bereich=suche` opens the
// Suchwünsche, `?edit=<id>` / `?edit_education=<id>` an entry's sheet. The load depends on `app:profile`, which live
// updates invalidate when an AI run ends. The CV's operations are cv.ts's and cv-read.ts's.
import { redirect } from "@sveltejs/kit";
import {
  addInterest,
  addSkills,
  deleteEntry,
  dismissInterest,
  MERGED,
  mergeSkill,
  removeLearned,
  removeSkill,
  requestDiscover,
  requestLearn,
  SAVED,
  saveDetails,
  saveEntry,
  savePreferences,
  setSkillMeta,
} from "#lib/server/features/profile/commands.ts";
import { profilePage, savedWishFilters } from "#lib/server/features/profile/queries.ts";
import { skillFromJobs } from "#lib/server/features/analysis/asked.ts";
import { profileChanged } from "#lib/server/features/profile/row.ts";
import { search } from "#lib/server/features/finder/commands.ts";
import { deleteCv, uploadCv } from "#lib/server/features/profile/cv.ts";
import { requestCvRead } from "#lib/server/features/profile/cv-read.ts";
import type { Ctx } from "#lib/server/context.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";
import type { PageServerLoadEvent, Actions, RequestEvent } from "./$types";
import { pageContent } from "#lib/server/http/page-content.ts";

export async function load(event: PageServerLoadEvent) {
  event.depends("app:profile");
  const params = event.url.searchParams;
  return pageContent(
    event,
    profilePage(signedInLoad(event), {
      edit: params.get("edit"),
      editEducation: params.get("edit_education"),
      tab: params.get("bereich"),
    }),
  );
}

type Fields = Record<string, string | string[]>;

/** An action that runs `command` and answers `{op, notice}`; a failure carries `op` in its values. */
function action(op: string, command: (ctx: Ctx, fields: Fields) => Promise<{ notice: string } | void>, notice = SAVED) {
  return async (event: RequestEvent) => {
    const result = await act(event.request, async (fields) => {
      const done = await command(signedIn(event), fields);
      return { op, notice: done?.notice ?? notice };
    });
    if (failed(result)) result.data.values.op = op;
    return result;
  };
}

export const actions = {
  details: action("details", saveDetails),
  preferences: action("preferences", savePreferences),
  skillsAdd: action("skillsAdd", addSkills),
  // "Oft gefragt, fehlt im Profil" → "+ ins Profil".
  skillFromJobs: action("skillFromJobs", skillFromJobs),
  skillsRemove: action("skillsRemove", removeSkill),
  skillsMerge: action("skillsMerge", mergeSkill, MERGED),
  skillMeta: action("skillMeta", setSkillMeta),
  experience: action("experience", (ctx, fields) => saveEntry(ctx, "experience", fields)),
  education: action("education", (ctx, fields) => saveEntry(ctx, "education", fields)),
  experienceDelete: action("experienceDelete", (ctx, fields) => deleteEntry(ctx, "experience", fields)),
  educationDelete: action("educationDelete", (ctx, fields) => deleteEntry(ctx, "education", fields)),
  interestAdd: action("interestAdd", addInterest),
  suggestionDismiss: action("suggestionDismiss", dismissInterest),
  learnedRemove: action("learnedRemove", removeLearned),
  /** "Lebenslauf hochladen" / "Neue Version hochladen": the file in field `cv`. */
  cvUpload: async (event: RequestEvent) => {
    const file = (await event.request.clone().formData()).get("cv");
    return action("cvUpload", async (ctx) => {
      await uploadCv(ctx, file instanceof File ? file : null);
      await profileChanged(ctx);
      return { notice: "Lebenslauf hochgeladen" };
    })(event);
  },
  cvDelete: action("cvDelete", async (ctx) => {
    await deleteCv(ctx);
    await profileChanged(ctx);
    return { notice: "Lebenslauf gelöscht" };
  }),
  // The AI runs as a task; the page shows the run and its notice when it ends.
  cvImport: action("cvImport", (ctx) => requestCvRead(ctx, "import"), ""),
  discover: action("discover", requestDiscover, ""),
  learn: action("learn", requestLearn, ""),

  /** "Vorschläge holen": the finder's search with the saved wishes (no AI), then Entdecken with its notice. */
  fetchSuggestions: async (event: RequestEvent) => {
    const result = await act(event.request, async () => {
      const ctx = signedIn(event);
      return search(ctx, { filters: await savedWishFilters(ctx) });
    });
    if (failed(result)) {
      result.data.values.op = "fetchSuggestions";
      return result;
    }
    addFlash(event.cookies, result.notice);
    redirect(303, "/entdecken");
  },
} satisfies Actions;
