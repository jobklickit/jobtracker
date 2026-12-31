// The onboarding page's data: one stage with
// the "So sehen wir dich" preview, the CV, and the stage's own part. Never calls the AI.
import { asc, desc, eq, sql } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { educations, experiences, users } from "../../db/schema/index.ts";
import { aiStatus } from "../../ai/client.ts";
import { limit } from "../../limits.ts";
import { cvInfo, ensureProfile, type CvInfo } from "../profile/cv.ts";
import { completeness, termOptions, type TermGroup } from "../profile/rules.ts";
import {
  draftFor,
  draftVersion,
  resumeStep,
  resumeUrl,
  STEP_GROUPS,
  type Contact,
  type Draft,
  type DraftEntry,
  type SavedEducation,
  type SavedExperience,
  type Stage,
  type Step,
} from "./rules.ts";

/** The saved facts the preview shows (no unreviewed CV draft). `radius`: "remote", km as text, or "". */
export interface OnboardingPreview {
  name: string;
  /** The latest degree with its institution, else the latest job with its company. */
  headline: string;
  latest: string;
  skills: number;
  wantedJobTypes: string[];
  wantedFields: string[];
  excludedKeywords: string[];
  city: string;
  radius: string;
  percent: number;
}

export interface TermChoices {
  field: TermGroup;
  /** The user's terms first, then the presets not chosen. */
  choices: string[];
  selected: string[];
}

/** A review row as the form shows it: dates as "YYYY-MM" (month inputs), the saved row's id or the proposal's key. */
export type ReviewEntry = Record<string, string> & { entry_id: string; source_key: string };

export interface ReviewData {
  name: { first_name: string; last_name: string };
  contact: Record<Contact, string>;
  /** The four term lists one per line, and the notes. */
  preferences: Record<"skills" | "wanted_job_types" | "wanted_fields" | "excluded_keywords" | "search_notes", string>;
  version: string;
  experience: ReviewEntry[];
  education: ReviewEntry[];
  /** The draft in short ("Aktueller gespeicherter Stand"). */
  summary: { name: string; skills: string[]; experience: string[]; education: string[] };
}

export interface OnboardingData {
  stage: Stage;
  step: Step;
  onboardingStep: number;
  canUseAi: boolean;
  preview: OnboardingPreview;
  cv: CvInfo;
  /** Step 1: the saved first name. */
  firstName?: string;
  /** Steps 2–4. */
  groups?: TermChoices[];
  /** Step 4: Wohnort and Umkreis; `radii` are the values offered. */
  place?: { city: string; radius: string; radii: string[] };
  /** The review stage. */
  review?: ReviewData;
}

/** Saved CV entries in the model's order (experience: newest start; education: open or newest end first). */
export async function savedEntries(db: Ctx["db"], profileId: number) {
  const experience: SavedExperience[] = await db
    .select({
      id: experiences.id,
      title: experiences.title,
      company: experiences.company,
      start: experiences.start,
      end: experiences.end,
      location: experiences.location,
      description: experiences.description,
    })
    .from(experiences)
    .where(eq(experiences.profileId, profileId))
    .orderBy(desc(experiences.start), asc(experiences.id));
  const education: SavedEducation[] = await db
    .select({
      id: educations.id,
      degree: educations.degree,
      institution: educations.institution,
      start: educations.start,
      end: educations.end,
      location: educations.location,
      description: educations.description,
    })
    .from(educations)
    .where(eq(educations.profileId, profileId))
    .orderBy(sql`${educations.end} desc nulls first`, sql`${educations.start} desc nulls last`, asc(educations.id));
  return { experience, education };
}

type Profile = Awaited<ReturnType<typeof ensureProfile>>;

/** The draft of the user's review, with everything it is built from. */
export async function currentDraft(
  db: Ctx["db"],
  profile: Profile,
  user: { firstName: string; lastName: string } | undefined,
  entries?: Awaited<ReturnType<typeof savedEntries>>,
): Promise<Draft> {
  entries ??= await savedEntries(db, profile.id);
  return draftFor({
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    profile: {
      email: profile.email,
      phone: profile.phone,
      website: profile.website,
      street: profile.street,
      postal_code: profile.postalCode,
      city: profile.city,
      country: profile.country,
      searchNotes: profile.searchNotes,
      skills: profile.skills,
      wantedJobTypes: profile.wantedJobTypes,
      wantedFields: profile.wantedFields,
      excludedKeywords: profile.excludedKeywords,
      onboardingCvData: profile.onboardingCvData,
    },
    ...entries,
    skillsLimit: limit("SKILLS"),
  });
}

const monthOf = (value: string | number) => String(value).slice(0, 7);

function reviewEntry(entry: DraftEntry): ReviewEntry {
  const row: ReviewEntry = { entry_id: String(entry.entry_id), source_key: entry.source_key };
  for (const [key, value] of Object.entries(entry))
    if (key !== "entry_id" && key !== "source_key")
      row[key] = key === "start" || key === "end" ? monthOf(value) : String(value);
  return row;
}

function reviewData(draft: Draft): ReviewData {
  const join = (parts: unknown[], glue: string) =>
    parts
      .map((part) => String(part ?? ""))
      .filter(Boolean)
      .join(glue);
  return {
    name: { first_name: draft.first_name, last_name: draft.last_name },
    contact: {
      email: draft.email,
      phone: draft.phone,
      website: draft.website,
      street: draft.street,
      postal_code: draft.postal_code,
      city: draft.city,
      country: draft.country,
    },
    preferences: {
      skills: draft.skills.join("\n"),
      wanted_job_types: draft.wanted_job_types.join("\n"),
      wanted_fields: draft.wanted_fields.join("\n"),
      excluded_keywords: draft.excluded_keywords.join("\n"),
      search_notes: draft.search_notes,
    },
    version: draftVersion(draft),
    experience: draft.experience.map(reviewEntry),
    education: draft.education.map(reviewEntry),
    summary: {
      name: join([draft.first_name, draft.last_name], " "),
      skills: draft.skills,
      experience: draft.experience.map((entry) => join([entry.title, entry.company], " bei ")),
      education: draft.education.map((entry) => join([entry.degree, entry.institution], ", ")),
    },
  };
}

const radiusOf = (profile: Profile) =>
  profile.workModePreference === "remote" ? "remote" : String(profile.searchRadiusKm ?? "");

/** Step 4's Umkreis values: 25, 50, 100 km and remote, plus another radius saved before (10 km stays selectable). */
export function radiiFor(saved: string): string[] {
  const values = ["25", "50", "100", ...(saved && !["25", "50", "100", "remote"].includes(saved) ? [saved] : [])];
  return [...values.sort((a, b) => Number(a) - Number(b)), "remote"];
}

/**
 * The page for `stage` (and `step` on the question stage). Without a step the question stage resumes where the
 * account left off, which may be another page: then `{redirect}`.
 */
export async function onboardingPage(
  ctx: Ctx,
  { stage, step }: { stage: Stage; step: Step | null },
): Promise<OnboardingData | { redirect: string }> {
  const profile = await ensureProfile(ctx.db, ctx.user.id);
  if (stage === "question" && step === null) {
    const url = resumeUrl(profile);
    if (url) return { redirect: url };
  }
  const current: Step = step ?? (stage === "question" ? resumeStep(profile.onboardingStep) : 1);
  const [user] = await ctx.db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  const entries = await savedEntries(ctx.db, profile.id);
  const latestEducation = entries.education[0];
  const latestJob = entries.experience[0];
  const join = (...parts: string[]) => parts.filter(Boolean).join(", ");
  const status = await aiStatus(ctx);
  const data: OnboardingData = {
    stage,
    step: current,
    onboardingStep: profile.onboardingStep,
    canUseAi: status.available,
    preview: {
      name: user?.firstName ?? "",
      headline: latestEducation
        ? join(latestEducation.degree, latestEducation.institution)
        : latestJob
          ? join(latestJob.title, latestJob.company)
          : "",
      latest: latestJob ? `${latestJob.title}, ${latestJob.company}` : "",
      skills: profile.skills.length,
      wantedJobTypes: profile.wantedJobTypes,
      wantedFields: profile.wantedFields,
      excludedKeywords: profile.excludedKeywords,
      city: profile.city,
      radius: radiusOf(profile),
      percent: completeness({
        hasCv: Boolean(profile.cvPath),
        postalCode: profile.postalCode,
        city: profile.city,
        skills: profile.skills,
        hasExperience: entries.experience.length > 0,
        firstName: user?.firstName ?? "",
        lastName: user?.lastName ?? "",
        hasEducation: entries.education.length > 0,
        phone: profile.phone,
        website: profile.website,
        wantedJobTypes: profile.wantedJobTypes,
        wantedFields: profile.wantedFields,
      }).percent,
    },
    cv: await cvInfo(profile),
  };
  if (stage === "question") {
    if (current === 1) data.firstName = user?.firstName ?? "";
    else {
      const saved: Record<TermGroup, string[]> = {
        wanted_job_types: profile.wantedJobTypes,
        wanted_fields: profile.wantedFields,
        excluded_keywords: profile.excludedKeywords,
      };
      data.groups = STEP_GROUPS[current].map((field) => ({
        field,
        choices: termOptions(field, saved[field]),
        selected: saved[field],
      }));
      if (current === 4) {
        const radius = radiusOf(profile);
        data.place = { city: profile.city, radius, radii: radiiFor(radius) };
      }
    }
  }
  if (stage === "review") data.review = reviewData(await currentDraft(ctx.db, profile, user, entries));
  return data;
}
