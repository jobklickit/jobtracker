/**
 * The onboarding's writes.
 * Each takes the posted fields and answers where to go next with the notice to flash,
 * or throws ValidationError (keys as the form names its fields: `first_name`, `contact-email`, `experience-0-start`,
 * `__all__`).
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { MESSAGES } from "../../../schemas/fields.ts";
import {
  invalidChoice,
  MAX_REVIEW_ROWS,
  nameStep,
  placeStep,
  reviewContact,
  reviewEducation,
  reviewExperience,
  reviewName,
  reviewPreferences,
  TERMS_EXTRA_MAX,
  termsLimit,
  tooManyRows,
} from "../../../schemas/onboarding.ts";
import type { Ctx } from "../../context.ts";
import { educations, experiences, profiles, users, type OnboardingCvData } from "../../db/schema/index.ts";
import { ValidationError, type FieldErrors } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { checkCount, limit } from "../../limits.ts";
import { uniqueTerms } from "../finder/match.ts";
import { enqueueHomeGeocode } from "../jobs/geo.ts";
import { cvReady, deleteCv, ensureProfile, uploadCv } from "../profile/cv.ts";
import { requestCvRead } from "../profile/cv-read.ts";
import { profileChanged, withProfile } from "../profile/row.ts";
import { MAX_TERMS, splitTerms, TERM, termOptions, TOO_MANY_TERMS, type TermGroup } from "../profile/rules.ts";
import { currentDraft, savedEntries } from "./page.ts";
import {
  afterQuestion,
  draftVersion,
  EDUCATION_KEYS,
  EXPERIENCE_KEYS,
  finishTarget,
  linesToTerms,
  resumeStep,
  stepParam,
  STEP_GROUPS,
  TERMS,
  URLS,
  type Step,
} from "./rules.ts";

export type Fields = Record<string, string | string[]>;
/** Where to go next, and the notice to show there (flash). */
export interface Next {
  redirect: string;
  notice: string;
}

export const SAVED = "Gespeichert";
export const CV_DELETED = "Lebenslauf gelöscht.";
export const REVIEW_SAVED = "Profil gespeichert. Du kannst alle Angaben später im Profil ändern.";
export const INLINE_SAVED = "Profil gespeichert";
export const STALE = "Deine Eingaben sind noch da. Bitte prüfe die aktualisierten Angaben und bestätige sie erneut.";
export const ENTRY_GONE = "Dieser Profileintrag ist nicht verfügbar. Bitte lade das Profil neu.";
export const FINISHED = "Dein Profil ist eingerichtet. Viel Erfolg bei deinen Bewerbungen!";
export const CHECK_INPUT = "Bitte prüfe deine Eingaben.";

const one = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? (value.at(-1) ?? "") : (value ?? "");
const many = (value: string | string[] | undefined): string[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const checked = (value: string | string[] | undefined) => ["on", "true", "True", "1"].includes(one(value));

/** Runs `schema` on `input`; its messages go into `errors` under `prefix` + field name. */
function collect<S extends z.ZodType>(schema: S, input: unknown, errors: FieldErrors, prefix = ""): z.output<S> | null {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    const key = issue.path.length ? `${prefix}${String(issue.path[0])}` : "__all__";
    (errors[key] ??= []).push(issue.message);
  }
  return null;
}

const homeAddress = (p: { street: string; postalCode: string; city: string; country: string }) =>
  [p.street, `${p.postalCode} ${p.city}`.trim(), p.country].filter(Boolean).join(", ");

const GROUP_COLUMNS = {
  wanted_job_types: "wantedJobTypes",
  wanted_fields: "wantedFields",
  excluded_keywords: "excludedKeywords",
} as const satisfies Record<TermGroup, string>;

/**
 * A question step: saves the step's answers unless `action` is `skip` or `later`, and
 * moves on. `onboarding_step` only grows; `later` (and step 4) mark the questions as done.
 */
export async function answerQuestion(ctx: Ctx, fields: Fields): Promise<Next> {
  const profile = await ensureProfile(ctx.db, ctx.user.id);
  const step: Step = stepParam(one(fields.step)) ?? resumeStep(profile.onboardingStep);
  const action = one(fields.action);
  const skip = action === "skip" || action === "later";
  const errors: FieldErrors = {};
  let firstName: string | null = null;
  const terms: Partial<Record<TermGroup, string[]>> = {};
  let place: { city?: string; radius?: string } = {};
  if (!skip) {
    if (step === 1) firstName = collect(nameStep, { first_name: one(fields.first_name) }, errors)?.first_name ?? null;
    for (const group of STEP_GROUPS[step]) {
      const selected = many(fields[group]);
      const offered = new Set(termOptions(group, profile[GROUP_COLUMNS[group]]));
      const wrong = selected.find((value) => !offered.has(value));
      if (wrong !== undefined) (errors[group] ??= []).push(invalidChoice(wrong));
      const extra = one(fields[`${group}_extra`]);
      if (extra.length > TERMS_EXTRA_MAX)
        (errors[`${group}_extra`] ??= []).push(MESSAGES.maxLength(TERMS_EXTRA_MAX, extra.length));
      const list = uniqueTerms([...selected, ...splitTerms(extra)]);
      if (list.length > MAX_TERMS || list.some((term) => term.length > TERM))
        (errors[`${group}_extra`] ??= []).push(TOO_MANY_TERMS);
      terms[group] = list;
    }
    if (step === 4) {
      const parsed = collect(placeStep, { city: one(fields.city), radius: one(fields.radius) }, errors);
      // Only what was sent changes.
      if (parsed)
        place = {
          ...("city" in fields ? { city: parsed.city } : {}),
          ...("radius" in fields ? { radius: parsed.radius } : {}),
        };
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const { next, moved } = await withProfile(ctx.db, ctx.user.id, async (tx, locked) => {
    const changes: Partial<typeof profiles.$inferInsert> = {};
    if (firstName !== null) await tx.update(users).set({ firstName }).where(eq(users.id, ctx.user.id));
    for (const [group, list] of Object.entries(terms) as [TermGroup, string[]][]) changes[GROUP_COLUMNS[group]] = list;
    if (place.city !== undefined) changes.city = place.city;
    if (place.radius !== undefined) {
      if (place.radius === "remote") Object.assign(changes, { workModePreference: "remote", searchRadiusKm: null });
      else {
        changes.searchRadiusKm = place.radius ? Number(place.radius) : null;
        if (locked.workModePreference === "remote") changes.workModePreference = "";
      }
    }
    const { onboardingStep, next } = afterQuestion(step, locked.onboardingStep, action);
    changes.onboardingStep = onboardingStep;
    if (step === 4 || action === "later")
      changes.onboardingCvData = { ...locked.onboardingCvData, _questions_done: true };
    await tx.update(profiles).set(changes).where(eq(profiles.id, locked.id));
    return { next, moved: place.city !== undefined && place.city !== locked.city };
  });
  if (moved) await enqueueHomeGeocode(ctx.user.id);
  if (Object.keys(terms).length) await profileChanged(ctx, { wishes: true });
  return { redirect: next, notice: SAVED };
}

/**
 * The CV step: `upload` stores the file (replacing the old one) and starts reading it;
 * `read_saved` reads the stored one (or goes to the review when it was read already); `continue_saved` goes to the
 * review when there is a draft; `delete` deletes the CV; `skip` goes on without importing.
 */
export async function cvStep(
  ctx: Ctx,
  fields: Fields,
  file: File | null,
): Promise<{ redirect: string; notice?: string }> {
  const action = one(fields.action);
  const profile = await ensureProfile(ctx.db, ctx.user.id);
  if ((action === "read_saved" || action === "continue_saved") && cvReady(profile)) {
    if (profile.onboardingCvData._skip_import)
      await ctx.db
        .update(profiles)
        .set({ onboardingCvData: { ...profile.onboardingCvData, _skip_import: false } })
        .where(eq(profiles.id, profile.id));
    return { redirect: URLS.review };
  }
  if (action === "continue_saved") return { redirect: URLS.cv };
  if (action === "delete") {
    await deleteCv(ctx);
    return { redirect: URLS.cv, notice: CV_DELETED };
  }
  if (action === "skip") {
    await withProfile(ctx.db, ctx.user.id, (tx, locked) =>
      tx
        .update(profiles)
        .set({
          onboardingCvData: { ...locked.onboardingCvData, _step_done: true, _skip_import: true },
          onboardingStep: Math.max(2, locked.onboardingStep),
        })
        .where(eq(profiles.id, locked.id)),
    );
    return { redirect: `${URLS.question}?step=2` };
  }
  if (!(action === "read_saved" && profile.cvPath)) await uploadCv(ctx, file);
  await requestCvRead(ctx, "draft");
  return { redirect: URLS.cv };
}

/** "Später einrichten" outside the questions: the questions count as done. */
export async function postponeQuestions(ctx: Ctx): Promise<{ redirect: string }> {
  await withProfile(ctx.db, ctx.user.id, (tx, locked) =>
    tx
      .update(profiles)
      .set({ onboardingCvData: { ...locked.onboardingCvData, _questions_done: true } })
      .where(eq(profiles.id, locked.id)),
  );
  return { redirect: URLS.finish };
}

/** Finishes the setup and goes on to `next` when it is a path on this site, else Start. */
export async function finishOnboarding(ctx: Ctx, fields: Fields): Promise<Next> {
  if (one(fields.action) !== "finish") throw ValidationError.of("__all__", CHECK_INPUT);
  await ensureProfile(ctx.db, ctx.user.id);
  await ctx.db.update(profiles).set({ onboardingStep: 5 }).where(eq(profiles.userId, ctx.user.id));
  return { redirect: finishTarget(one(fields.next)), notice: FINISHED };
}

// ---- The review ----

type Kind = "experience" | "education";
type Row =
  | { deleted: true; entryId: number | null }
  | { deleted: false; entryId: number | null; values: Record<string, string> };

/** The rows of one list as posted (`<kind>-TOTAL_FORMS`, `<kind>-<i>-<field>`), validated; blank added rows drop out. */
function postedRows(kind: Kind, fields: Fields, errors: FieldErrors): Row[] {
  const keys = kind === "experience" ? EXPERIENCE_KEYS : EDUCATION_KEYS;
  const schema = kind === "experience" ? reviewExperience : reviewEducation;
  const total = Math.max(0, Number.parseInt(one(fields[`${kind}-TOTAL_FORMS`]), 10) || 0);
  const initial = Math.max(0, Number.parseInt(one(fields[`${kind}-INITIAL_FORMS`]), 10) || 0);
  if (total > MAX_REVIEW_ROWS) (errors.__all__ ??= []).push(tooManyRows(MAX_REVIEW_ROWS));
  const rows: Row[] = [];
  for (let index = 0; index < Math.min(total, MAX_REVIEW_ROWS); index++) {
    const prefix = `${kind}-${index}-`;
    const raw: Record<string, string> = {};
    for (const key of ["entry_id", "source_key", ...keys]) raw[key] = one(fields[prefix + key]);
    const entryId = /^[1-9]\d*$/.test(raw.entry_id!.trim()) ? Number(raw.entry_id) : null;
    if (checked(fields[`${prefix}DELETE`])) {
      rows.push({ deleted: true, entryId });
      continue;
    }
    // An added row nobody filled in is not a row.
    if (index >= initial && !raw.entry_id && !raw.source_key && keys.every((key) => !raw[key]!.trim())) continue;
    const parsed = collect(schema, raw, errors, prefix);
    if (parsed) rows.push({ deleted: false, entryId, values: parsed as Record<string, string> });
  }
  return rows;
}

const day = (value: string) => (value ? `${value}-01` : null);

/** Writes one list's rows: owned ids are updated or deleted, new rows added unless already there. */
async function saveRows(tx: Tx, profileId: number, kind: Kind, rows: Row[]) {
  const table = kind === "experience" ? experiences : educations;
  const seen = new Set<number>();
  for (const row of rows) {
    if (row.entryId !== null) {
      const [owned] = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, row.entryId), eq(table.profileId, profileId)));
      if (!owned || seen.has(row.entryId)) throw ValidationError.of("__all__", ENTRY_GONE);
      seen.add(row.entryId);
      if (row.deleted) await tx.delete(table).where(eq(table.id, row.entryId));
      else await tx.update(table).set(entryValues(kind, row.values)).where(eq(table.id, row.entryId));
      continue;
    }
    if (row.deleted) continue;
    const values = entryValues(kind, row.values);
    const same = (column: Parameters<typeof eq>[0], value: string | null): SQL =>
      value === null ? isNull(column) : eq(column, value);
    const lookup =
      kind === "experience"
        ? and(
            eq(experiences.title, values.title as string),
            eq(experiences.company, values.company as string),
            same(experiences.start, values.start ?? null),
          )
        : and(
            eq(educations.institution, values.institution as string),
            eq(educations.degree, values.degree as string),
            same(educations.start, values.start ?? null),
            same(educations.end, values.end ?? null),
          );
    const [present] = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.profileId, profileId), lookup));
    if (present) continue;
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(table)
      .where(eq(table.profileId, profileId));
    checkCount(n, "CV_ENTRIES", "Einträge pro Bereich");
    await tx.insert(table).values({ ...values, profileId } as typeof experiences.$inferInsert);
  }
}

function entryValues(kind: Kind, values: Record<string, string>): Record<string, string | null> {
  const keys = kind === "experience" ? EXPERIENCE_KEYS : EDUCATION_KEYS;
  const out: Record<string, string | null> = {};
  for (const key of keys) out[key] = key === "start" || key === "end" ? day(values[key] ?? "") : (values[key] ?? "");
  return out;
}

/**
 * Saves the review. Only what the user confirmed is saved: names, contact, the four term
 * lists, the notes and the entries. A form opened on an older draft (`preferences-version`) is refused as stale and
 * nothing is saved. `save_inline` stays on the page; otherwise the CV step counts as done and the questions go on.
 */
export async function saveReview(ctx: Ctx, fields: Fields): Promise<Next | { saved: true; notice: string }> {
  const inline = one(fields.action) === "save_inline";
  const pick = (prefix: string) =>
    Object.fromEntries(
      Object.entries(fields)
        .filter(([key]) => key.startsWith(`${prefix}-`))
        .map(([key, value]) => [key.slice(prefix.length + 1), one(value)]),
    );
  const errors: FieldErrors = {};
  const name = collect(reviewName, pick("name"), errors, "name-");
  const contact = collect(reviewContact, pick("contact"), errors, "contact-");
  const preferences = collect(reviewPreferences, pick("preferences"), errors, "preferences-");
  const lists: Partial<Record<(typeof TERMS)[number], string[]>> = {};
  if (preferences)
    for (const key of TERMS) {
      const terms = linesToTerms(preferences[key]);
      const max = key === "skills" ? limit("SKILLS") : MAX_TERMS;
      if (terms.length > max || terms.some((term) => term.length > limit("SKILL")))
        (errors[`preferences-${key}`] ??= []).push(termsLimit(max));
      lists[key] = terms;
    }
  const rows = {
    experience: postedRows("experience", fields, errors),
    education: postedRows("education", fields, errors),
  };
  const opened = one(fields["preferences-version"]);
  const profile = await ensureProfile(ctx.db, ctx.user.id);
  const [user] = await ctx.db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  if (opened && opened !== draftVersion(await currentDraft(ctx.db, profile, user))) (errors.__all__ ??= []).push(STALE);
  if (Object.keys(errors).length || !name || !contact || !preferences) throw new ValidationError(errors);

  const { next, moved } = await withProfile(ctx.db, ctx.user.id, async (tx, locked) => {
    const db = tx as unknown as Ctx["db"];
    const [names] = await tx
      .select({ firstName: users.firstName, lastName: users.lastName })
      .from(users)
      .where(eq(users.id, ctx.user.id));
    if (draftVersion(await currentDraft(db, locked, names, await savedEntries(db, locked.id))) !== opened)
      throw ValidationError.of("__all__", STALE);
    await tx
      .update(users)
      .set({ firstName: name.first_name, lastName: name.last_name })
      .where(eq(users.id, ctx.user.id));
    let data: OnboardingCvData = { ...locked.onboardingCvData };
    let onboardingStep = locked.onboardingStep;
    if (!inline) {
      onboardingStep = one(fields.action) === "continue" ? 2 : Math.max(2, onboardingStep);
      delete data._questions_done;
    }
    if (Object.keys(data).length) data = { ...data, _reviewed: true };
    if (!inline) data = { ...data, _step_done: true };
    const address = {
      street: contact.street,
      postalCode: contact.postal_code,
      city: contact.city,
      country: contact.country,
    };
    await tx
      .update(profiles)
      .set({
        email: contact.email,
        phone: contact.phone,
        website: contact.website,
        ...address,
        skills: lists.skills ?? [],
        wantedJobTypes: lists.wanted_job_types ?? [],
        wantedFields: lists.wanted_fields ?? [],
        excludedKeywords: lists.excluded_keywords ?? [],
        searchNotes: preferences.search_notes,
        onboardingStep,
        onboardingCvData: data,
      })
      .where(eq(profiles.id, locked.id));
    await saveRows(tx, locked.id, "experience", rows.experience);
    await saveRows(tx, locked.id, "education", rows.education);
    return { next: onboardingStep, moved: homeAddress(address) !== homeAddress(locked) };
  });
  if (moved) await enqueueHomeGeocode(ctx.user.id);
  await profileChanged(ctx, { material: true, wishes: true });
  if (inline) return { saved: true, notice: INLINE_SAVED };
  return { redirect: next < 5 ? `${URLS.question}?step=${next}` : URLS.profile, notice: REVIEW_SAVED };
}
