// The Suchwünsche draft: term matching as the server does it, the
// form fields "Speichern" sends and the count's query. Pure, so it is tested without the page.
import type { SearchWishes } from "../../server/features/profile/queries.ts";

export interface Draft {
  types: string[];
  typeOptions: string[];
  fields: string[];
  fieldOptions: string[];
  excluded: string[];
  notes: string;
  commute: string;
  mode: string;
  work: string;
  radius: string;
}

export const fromServer = (search: SearchWishes): Draft => ({
  types: [...search.wantedJobTypes.selected],
  typeOptions: [...search.wantedJobTypes.options],
  fields: [...search.wantedFields.selected],
  fieldOptions: [...search.wantedFields.options],
  excluded: [...search.excludedKeywords],
  notes: search.searchNotes,
  commute: search.maxCommuteMinutes ? String(search.maxCommuteMinutes) : "",
  mode: search.commuteMode,
  work: search.workModePreference,
  radius: search.searchRadiusKm ? String(search.searchRadiusKm) : "",
});

export const key = (term: string) => term.normalize("NFKC").toLocaleLowerCase("de").split(/\s+/).join(" ").trim();
export const has = (list: readonly string[], term: string) => list.some((item) => key(item) === key(term));
export const without = (list: readonly string[], term: string) => list.filter((item) => key(item) !== key(term));

/** "a, b" → ["a", "b"], whitespace collapsed. */
export const split = (text: string) =>
  text
    .split(",")
    .map((term) => term.split(/\s+/).join(" ").trim())
    .filter(Boolean);

/** The `preferences` action's fields: offered terms as choices, the rest (own terms, suggestions) as `*_extra`. */
export function preferenceFields(draft: Draft, search: SearchWishes): Record<string, string | string[]> {
  const group = (selected: string[], offered: readonly string[]) => ({
    chosen: selected.filter((term) => offered.includes(term)),
    extra: selected.filter((term) => !offered.includes(term)).join(", "),
  });
  const types = group(draft.types, search.wantedJobTypes.options);
  const fields = group(draft.fields, search.wantedFields.options);
  const excluded = group(draft.excluded, search.excludedKeywords);
  return {
    wanted_job_types: types.chosen,
    wanted_job_types_extra: types.extra,
    wanted_fields: fields.chosen,
    wanted_fields_extra: fields.extra,
    excluded_keywords: excluded.chosen,
    excluded_keywords_extra: excluded.extra,
    search_notes: draft.notes,
    max_commute_minutes: draft.commute,
    commute_mode: draft.mode,
    work_mode_preference: draft.work,
    search_radius_km: draft.radius,
  };
}

/** The count endpoint's query for the draft (learned exclusions included). */
export function countQuery(draft: Draft, search: SearchWishes): URLSearchParams {
  const params = new URLSearchParams();
  for (const term of draft.fields) params.append("fields", term);
  for (const term of draft.types) params.append("types", term);
  for (const term of [...draft.excluded, ...search.learned.terms]) params.append("excluded", term);
  params.set("city", search.city);
  if (draft.work === "remote") params.set("remote", "1");
  else if (draft.radius) params.set("radius_km", draft.radius);
  return params;
}
