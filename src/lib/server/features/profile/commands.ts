// The profile page's writes.
// Each command locks the user's profile row (created on the first write, as the old
// Profile.for_user did) and validates with its schema; refusals are ValidationErrors in the field the page shows them
// under. The two AI operations only start a task (tasks.ts); the page shows its run.
import { and, count, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { educations, experiences, profiles, users } from "../../db/schema/index.ts";
import { NotFoundError, parse, ValidationError, type FieldErrors } from "../../errors.ts";
import type { Tx } from "../../idempotency.ts";
import { checkCount, limit } from "../../limits.ts";
import { homeAddress } from "../jobs/commute.ts";
import { profileChanged, withProfile as withRow, type ProfileRow } from "./row.ts";
import { enqueueDiscover, enqueueLearn } from "./tasks.ts";
import { dismissedCount } from "./queries.ts";
import { enqueueHomeGeocode } from "../jobs/geo.ts";
import {
  choiceMessage,
  detailsInput,
  educationInput,
  entryDeleteInput,
  experienceInput,
  learnedTermInput,
  preferencesInput,
  skillInput,
  skillMetaInput,
  skillsAddInput,
  termInput,
} from "../../../schemas/profile.ts";
import {
  dismissSuggestion,
  LEARN_NEEDS_MORE,
  learnedTerms,
  MAX_EXCLUDED,
  MAX_TERMS,
  mergeSkills,
  MIN_DISMISSED,
  pruneMeta,
  rejectLearned,
  SKILL_GONE,
  splitTerms,
  TERM,
  termOptions,
  TOO_MANY_TERMS,
  uniqueTerms,
  withMeta,
  type TermGroup,
} from "./rules.ts";

export const SAVED = "Gespeichert";
export const MERGED = "Zusammengeführt";
export const NO_SKILL = "Bitte mindestens einen Skill eingeben.";
export const ENTRY_MISSING = "Eintrag fehlt.";
export const TOO_MANY_INTERESTS = "Höchstens 100 Interessen.";

const withProfile = <T>(ctx: Ctx, change: (tx: Tx, profile: ProfileRow) => Promise<T>) =>
  withRow(ctx.db, ctx.user.id, change);

// ---- Persönliche Angaben ----

/** Name and contact details. A changed home address is looked up on the map once this commits. */
export async function saveDetails(ctx: Ctx, input: unknown): Promise<void> {
  const fields = parse(detailsInput, input);
  const moved = await withProfile(ctx, async (tx, profile) => {
    await tx
      .update(users)
      .set({ firstName: fields.first_name, lastName: fields.last_name })
      .where(eq(users.id, ctx.user.id));
    const contact = {
      email: fields.email,
      phone: fields.phone,
      website: fields.website,
      street: fields.street,
      postalCode: fields.postal_code,
      city: fields.city,
      country: fields.country,
    };
    await tx.update(profiles).set(contact).where(eq(profiles.id, profile.id));
    return homeAddress(contact) !== profile.geocodedFor;
  });
  if (moved) await enqueueHomeGeocode(ctx.user.id);
}

// ---- Suchwünsche ----

const GROUPS: TermGroup[] = ["wanted_job_types", "wanted_fields", "excluded_keywords"];
const COLUMN = {
  wanted_job_types: "wantedJobTypes",
  wanted_fields: "wantedFields",
  excluded_keywords: "excludedKeywords",
} as const;

/**
 * "Speichern" under Suchwünsche: the three term groups (chosen options plus own terms) and the wish fields together.
 * The learned exclusions are kept (they are shown apart and removed one by one).
 */
export async function savePreferences(ctx: Ctx, input: unknown): Promise<void> {
  const fields = parse(preferencesInput, input);
  await withProfile(ctx, async (tx, profile) => {
    const errors: FieldErrors = {};
    const terms = {} as Record<TermGroup, string[]>;
    for (const group of GROUPS) {
      const offered = termOptions(group, profile[COLUMN[group]]);
      const refused = fields[group].find((value) => !offered.includes(value));
      if (refused !== undefined) {
        errors[group] = [choiceMessage(refused)];
        continue;
      }
      terms[group] = uniqueTerms([...fields[group], ...splitTerms(fields[`${group}_extra`])]);
      if (terms[group].length > MAX_TERMS || terms[group].some((term) => [...term].length > TERM))
        errors[`${group}_extra`] = [TOO_MANY_TERMS];
    }
    if (Object.keys(errors).length) throw new ValidationError(errors);
    const kept = learnedTerms(profile.learnedExclusions, profile.excludedKeywords);
    await tx
      .update(profiles)
      .set({
        wantedJobTypes: terms.wanted_job_types,
        wantedFields: terms.wanted_fields,
        excludedKeywords: kept.length
          ? uniqueTerms([...terms.excluded_keywords, ...kept]).slice(0, MAX_EXCLUDED)
          : terms.excluded_keywords,
        searchNotes: fields.search_notes,
        maxCommuteMinutes: fields.max_commute_minutes,
        commuteMode: fields.commute_mode,
        workModePreference: fields.work_mode_preference,
        searchRadiusKm: fields.search_radius_km,
      })
      .where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
}

/** "+ {Bereich}" on a suggestion: it becomes an interest (a wanted field). */
export async function addInterest(ctx: Ctx, input: unknown): Promise<void> {
  const { term } = parse(termInput, input);
  await withProfile(ctx, async (tx, profile) => {
    const wanted = uniqueTerms([...profile.wantedFields, term]);
    if (wanted.length > MAX_TERMS) throw ValidationError.of("term", TOO_MANY_INTERESTS);
    await tx.update(profiles).set({ wantedFields: wanted }).where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
}

/** × on a suggestion: never suggested again. */
export async function dismissInterest(ctx: Ctx, input: unknown): Promise<void> {
  const { term } = parse(termInput, input);
  await withProfile(ctx, async (tx, profile) => {
    await tx
      .update(profiles)
      .set({ interestMap: dismissSuggestion(profile.interestMap, term) })
      .where(eq(profiles.id, profile.id));
  });
}

/** × on a learned exclusion: it stops applying and is never proposed again. Returns the notice. */
export async function removeLearned(ctx: Ctx, input: unknown): Promise<{ notice: string }> {
  const { term } = parse(learnedTermInput, input);
  await withProfile(ctx, async (tx, profile) => {
    const next = rejectLearned(profile.learnedExclusions, profile.excludedKeywords, term);
    await tx
      .update(profiles)
      .set({
        excludedKeywords: next.excludedKeywords,
        learnedExclusions: { ...keepRun(profile.learnedExclusions), ...next.learned },
      })
      .where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
  return { notice: `„${term}“ wird nicht mehr ausgeschlossen.` };
}

/** The run state stored next to the learned terms survives their changes. */
function keepRun(data: unknown): Record<string, unknown> {
  const run = data && typeof data === "object" ? (data as { run?: unknown }).run : undefined;
  return run ? { run } : {};
}

// ---- Skills ----

const tooManySkills = () => `Höchstens ${limit("SKILLS")} Skills mit jeweils ${limit("SKILL")} Zeichen.`;

/** "+" in Skills und Sprachen: several at once, comma or newline separated; spelling variants are skipped. */
export async function addSkills(ctx: Ctx, input: unknown): Promise<void> {
  const { skills: text } = parse(skillsAddInput, input);
  if (!text.replaceAll(",", " ").trim()) throw ValidationError.of("skills", NO_SKILL);
  await withProfile(ctx, async (tx, profile) => {
    const skills = uniqueTerms([...profile.skills, ...splitTerms(text)]);
    if (skills.length > limit("SKILLS") || skills.some((skill) => [...skill].length > limit("SKILL")))
      throw ValidationError.of("skills", tooManySkills());
    await tx.update(profiles).set({ skills }).where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
}

/** "Entfernen" in a skill's menu; its group and level are forgotten. */
export async function removeSkill(ctx: Ctx, input: unknown): Promise<void> {
  const { skill } = parse(skillInput, input);
  if (!skill.replaceAll(",", " ").trim()) throw ValidationError.of("skills", NO_SKILL);
  await withProfile(ctx, async (tx, profile) => {
    const skills = profile.skills.filter((s) => s !== skill);
    await tx
      .update(profiles)
      .set({ skills, skillMeta: pruneMeta(skills, profile.skillMeta) })
      .where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
}

/** "Zusammenführen": the skill's spelling variants become one entry. */
export async function mergeSkill(ctx: Ctx, input: unknown): Promise<{ notice: string }> {
  const { skill } = parse(skillInput, input);
  await withProfile(ctx, async (tx, profile) => {
    if (!profile.skills.includes(skill)) throw ValidationError.of("skills", SKILL_GONE);
    await tx
      .update(profiles)
      .set({ skills: mergeSkills(profile.skills, skill) })
      .where(eq(profiles.id, profile.id));
  });
  await profileChanged(ctx);
  return { notice: MERGED };
}

/** A skill's group and level from its menu. */
export async function setSkillMeta(ctx: Ctx, input: unknown): Promise<void> {
  const { skill, group, level } = parse(skillMetaInput, input);
  await withProfile(ctx, async (tx, profile) => {
    const meta = withMeta(profile.skills, profile.skillMeta, skill, group, level);
    if (typeof meta === "string") throw ValidationError.of("skills", meta);
    await tx.update(profiles).set({ skillMeta: meta }).where(eq(profiles.id, profile.id));
  });
}

// ---- Erfahrung und Ausbildung ----

type Kind = "experience" | "education";

/** The fields of an entry as stored. */
function entryValues(kind: Kind, input: unknown) {
  if (kind === "experience") {
    const { id, ...fields } = parse(experienceInput, input);
    return { id, fields: { ...fields, start: fields.start! } };
  }
  const { id, ...fields } = parse(educationInput, input);
  return { id, fields };
}

/**
 * Saves an Erfahrung or Ausbildung: with `id` the user's entry (404 for another's), else a new one. A new entry
 * identical to an existing one creates nothing (a retried save), even at the limit of 50 per kind.
 */
export async function saveEntry(ctx: Ctx, kind: Kind, input: unknown): Promise<void> {
  const { id, fields } = entryValues(kind, input);
  const table = kind === "experience" ? experiences : educations;
  await withProfile(ctx, async (tx, profile) => {
    if (id !== null) {
      const updated = await tx
        .update(table)
        .set(fields as never)
        .where(and(eq(table.id, id), eq(table.profileId, profile.id)))
        .returning({ id: table.id });
      if (!updated.length) throw new NotFoundError();
      return;
    }
    const same = Object.entries(fields).map(([name, value]) => {
      const column = table[name as keyof typeof table] as never;
      return value === null ? isNull(column) : eq(column, value as never);
    });
    const [existing] = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.profileId, profile.id), ...same))
      .limit(1);
    if (existing) return;
    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(table)
      .where(eq(table.profileId, profile.id));
    checkCount(total, "CV_ENTRIES", "Einträge");
    await tx.insert(table).values({ ...fields, profileId: profile.id } as never);
  });
  await profileChanged(ctx);
}

/** "Löschen" in an entry's sheet. */
export async function deleteEntry(ctx: Ctx, kind: Kind, input: unknown): Promise<void> {
  const { id } = parse(entryDeleteInput, input);
  if (id === null) throw ValidationError.of("id", ENTRY_MISSING);
  const table = kind === "experience" ? experiences : educations;
  await withProfile(ctx, async (tx, profile) => {
    const deleted = await tx
      .delete(table)
      .where(and(eq(table.id, id), eq(table.profileId, profile.id)))
      .returning({ id: table.id });
    if (!deleted.length) throw new NotFoundError();
  });
  await profileChanged(ctx);
}

// ---- The AI operations: started here, run by tasks.ts ----

/** Marks the run pending in the JSON it belongs to. */
export function pendingRun(holder: unknown, now = new Date()) {
  const base = holder && typeof holder === "object" ? holder : {};
  return { ...base, run: { status: "pending", message: "", at: now.toISOString() } };
}

/** "Bereiche vorschlagen" / "Mehr vorschlagen": the AI suggests fields next to the interests (a task). */
export async function requestDiscover(ctx: Ctx): Promise<void> {
  await withProfile(ctx, async (tx, profile) => {
    await tx
      .update(profiles)
      .set({ interestMap: pendingRun(profile.interestMap) as never })
      .where(eq(profiles.id, profile.id));
  });
  await enqueueDiscover(ctx.user.id);
}

/** "Daraus lernen": the AI reads the dismissed suggestions' titles for words to exclude (a task). */
export async function requestLearn(ctx: Ctx): Promise<void> {
  await withProfile(ctx, async (tx, profile) => {
    if ((await dismissedCount(tx, ctx.user.id)) < MIN_DISMISSED) throw ValidationError.of("__all__", LEARN_NEEDS_MORE);
    await tx
      .update(profiles)
      .set({ learnedExclusions: pendingRun(profile.learnedExclusions) as never })
      .where(eq(profiles.id, profile.id));
  });
  await enqueueLearn(ctx.user.id);
}
