/**
 * Reading the CV with AI.
 * Slow (one model call of 10–30 s), so it is a keyed task: the page asks for it
 * with `requestCvRead`, shows "wird eingelesen" from the `_read` state in the CV data, and the task's live update
 * (topic `profile`) brings the result.
 *
 * Two modes:
 * - `draft` (onboarding): the extracted facts become the CV draft the review shows; nothing is applied implicitly.
 * - `import` (profile page, "Aus Lebenslauf übernehmen"): the facts fill empty fields and add missing entries, and
 *   `_read.message` says how many ("Übernommen: …").
 */
import { describeAiError } from "../../ai/errors.ts";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { reviewContact } from "../../../schemas/onboarding.ts";
import { NoAiError, withAi } from "../../ai/client.ts";
import type { Ctx, SessionUser } from "../../context.ts";
import { getDb } from "../../db/client.ts";
import { educations, experiences, profiles, users, type CvRead, type OnboardingCvData } from "../../db/schema/index.ts";
import { ValidationError } from "../../errors.ts";
import { limit } from "../../limits.ts";
import { notify } from "../../live/notify.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { extractText, UnreadableDocument } from "../documents/extract.ts";
import { casefold } from "../finder/match.ts";
import { profileChanged as analysisProfileChanged } from "../analysis/fit.ts";
import { enqueueHomeGeocode } from "../jobs/geo.ts";
import { boundedCv, month } from "./cv-rules.ts";
import { cvName, ensureProfile, IMPORT_FAILED, READ_FAILED, setRead, uploadFile } from "./cv.ts";

const Position = z.object({
  title: z.string(),
  company: z.string(),
  location: z.string(),
  start: z.string(),
  end: z.string(),
  description: z.string(),
});
const Schooling = z.object({
  institution: z.string(),
  degree: z.string(),
  location: z.string(),
  start: z.string(),
  end: z.string(),
  description: z.string(),
});
/** The model's answer. */
export const CVFields = z.object({
  first_name: z.string(),
  last_name: z.string(),
  email: z.string(),
  phone: z.string(),
  website: z.string(),
  street: z.string(),
  postal_code: z.string(),
  city: z.string(),
  country: z.string(),
  experience: z.array(Position),
  education: z.array(Schooling),
  skills: z.array(z.string()),
});
export type CVFields = z.output<typeof CVFields>;

// Product content, tuned: change the wording with care.
export const CV_PROMPT = `Extract the applicant's data from this CV (Lebenslauf). It may be in German or English.
Use "" or [] when the CV does not state a value; never guess.
experience: jobs, internships (Praktika), working-student jobs (Werkstudent), part-time jobs, newest first.
Not school or university education. Dates as "YYYY-MM", or "YYYY" if only the year is given; end "" if ongoing ("heute", "seit").
description: the tasks as written, short.
education: school, vocational training (Ausbildung), university degrees, newest first.
  institution: school or university; degree: the qualification as written ("B.Sc. Informatik", "Abitur", "Ausbildung zum Fachinformatiker").
  Same date format; if only one year is given (e.g. graduation), put it in end and leave start "".
  description: focus, thesis or grade if stated, short.
skills: concrete skills, tools, programming and spoken languages, as short names ("Python", "Englisch C1").

CV text:
{text}`;

export const READ_DONE = "Lebenslauf eingelesen. Die erkannten Angaben kannst du vor dem Speichern prüfen.";
export const NO_CV = "Lade zuerst einen Lebenslauf hoch.";

/**
 * Reads the stored CV `cvPath` with the user's AI access: refused (NoAiError) before the document is parsed, then
 * the text (UnreadableDocument), then one structured call. Charged only when it succeeds.
 */
export async function extractCv(ctx: Ctx, cvPath: string): Promise<CVFields> {
  return withAi(ctx, { action: "extract_cv" }, async (ai) => {
    const file = uploadFile(cvPath);
    if (!file)
      throw new UnreadableDocument("Die Datei ließ sich nicht öffnen. Ist sie beschädigt oder passwortgeschützt?");
    const text = await extractText(new Uint8Array(await readFile(file)), cvName(cvPath));
    // One pass, like Python's str.format: braces inside the CV text stay as they are.
    return ai.generate({ name: "CVFields", schema: CVFields, prompt: CV_PROMPT.replace("{text}", () => text) });
  });
}

type Mode = CvRead["mode"];

/** The worker's context for `userId` (no session: the task runs on the user's behalf). */
async function userContext(userId: number): Promise<Ctx | null> {
  const db = getDb();
  const [user] = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, isStaff: users.isStaff })
    .from(users)
    .where(eq(users.id, userId));
  return user ? { db, user: user satisfies SessionUser } : null;
}

/** The user's message for a failed read, never a provider's details. */
function failure(mode: Mode, error: unknown): string {
  const known = error instanceof UnreadableDocument || error instanceof NoAiError;
  if (!known) console.warn("CV reading failed", describeAiError(error));
  if (mode === "import") return known ? error.message : IMPORT_FAILED;
  return known ? `Lebenslauf gespeichert. ${error.message} Du kannst ohne Einlesen fortfahren.` : READ_FAILED;
}

/** Reads the user's current CV and stores the result for `mode` (the task's body; exported for tests). */
export async function readCv(userId: number, mode: Mode): Promise<void> {
  const ctx = await userContext(userId);
  if (!ctx) return;
  const [profile] = await ctx.db.select({ cvPath: profiles.cvPath }).from(profiles).where(eq(profiles.userId, userId));
  const file = profile?.cvPath;
  if (!file) return;
  let data: CVFields | null = null;
  let message = "";
  try {
    data = await extractCv(ctx, file);
  } catch (error) {
    message = failure(mode, error);
  }
  const at = new Date().toISOString();
  let geocode = false;
  let merged = false;
  await ctx.db.transaction(async (tx) => {
    if (!data) {
      if (await setRead(tx, userId, { state: "failed", mode, file, message, at }))
        await notify(tx, { userId, topic: "profile" });
      return;
    }
    if (mode === "draft") {
      const draft: OnboardingCvData = {
        ...boundedCv(data),
        _revision: randomUUID().replaceAll("-", ""),
        _source_file: file,
        _read: { state: "done", mode, file, message: READ_DONE, at },
      };
      const stored = await tx
        .update(profiles)
        .set({ onboardingCvData: draft })
        .where(and(eq(profiles.userId, userId), eq(profiles.cvPath, file)))
        .returning({ id: profiles.id });
      if (stored.length) await notify(tx, { userId, topic: "profile" });
      return;
    }
    const [locked] = await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.userId, userId), eq(profiles.cvPath, file)))
      .for("update");
    if (!locked) return;
    const counts = await mergeCv({ ...ctx, db: tx as unknown as Ctx["db"] }, data);
    geocode = counts.address;
    merged = true;
    const notice =
      `Übernommen: ${counts.experience} Einträge, ${counts.education} Ausbildungen, ` +
      `${counts.skills} Skills, ${counts.details} Angaben.`;
    await setRead(tx, userId, { state: "done", mode, file, message: notice, at });
    await notify(tx, { userId, topic: "profile" });
  });
  if (geocode) await enqueueHomeGeocode(userId);
  // The profile gained skills and entries: the fit on fresh jobs is checked again.
  if (merged) await analysisProfileChanged(userId);
}

export const cvReadTask = defineTask<{ userId: number; mode: Mode }>({
  name: "profile-cv-read",
  // A failure is stored for the user, who can try again; a crashed worker's read shows as failed after 15 minutes.
  retryLimit: 0,
  async handler({ userId, mode }) {
    await readCv(userId, mode);
  },
});

/**
 * Asks for the stored CV to be read: `draft` for the onboarding review, `import` for the profile page. Marks the
 * read as pending (the page shows it) and enqueues the task; a read of the same mode already waiting covers it.
 */
export async function requestCvRead(ctx: Ctx, mode: Mode): Promise<void> {
  const profile = await ensureProfile(ctx.db, ctx.user.id);
  if (!profile.cvPath) throw ValidationError.of(mode === "import" ? "__all__" : "cv", NO_CV);
  await setRead(ctx.db, ctx.user.id, {
    state: "pending",
    mode,
    file: profile.cvPath,
    message: "",
    at: new Date().toISOString(),
  });
  await enqueue(cvReadTask, { userId: ctx.user.id, mode }, { key: `cv-${mode}:${ctx.user.id}` });
}

/** Fills an empty field with `value` when it passes the field's own check; returns whether it did. */
function fillBlank(current: string, value: string, schema: z.ZodType): string | null {
  if (current || !value.trim()) return null;
  const parsed = schema.safeParse(value);
  return parsed.success && parsed.data ? String(parsed.data) : null;
}

/**
 * Adds the CV's facts to the profile without overwriting anything: empty name and contact fields,
 * skills not yet listed, experience not present by (title, company, start) and education not present by
 * (institution, degree, start, end). Runs in the caller's transaction.
 */
export async function mergeCv(ctx: Ctx, data: CVFields) {
  const db = ctx.db;
  const profile = await ensureProfile(db, ctx.user.id);
  const [user] = await db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  const nameSchema = z.string().trim().max(150);
  const names: Partial<Record<"firstName" | "lastName", string>> = {};
  for (const [key, field] of [
    ["firstName", "first_name"],
    ["lastName", "last_name"],
  ] as const) {
    const value = fillBlank(user?.[key] ?? "", data[field] ?? "", nameSchema);
    if (value !== null) names[key] = value;
  }
  const contactKeys = {
    email: "email",
    phone: "phone",
    website: "website",
    street: "street",
    postal_code: "postalCode",
    city: "city",
    country: "country",
  } as const;
  const contact: Partial<Record<(typeof contactKeys)[keyof typeof contactKeys], string>> = {};
  for (const [field, key] of Object.entries(contactKeys) as [
    keyof typeof contactKeys,
    (typeof contactKeys)[keyof typeof contactKeys],
  ][]) {
    const value = fillBlank(profile[key], (data[field] ?? "").trim(), reviewContact.shape[field]);
    if (value !== null) contact[key] = value;
  }
  if (Object.keys(names).length) await db.update(users).set(names).where(eq(users.id, ctx.user.id));

  const skills = [...profile.skills];
  const known = new Set(skills.map((skill) => casefold(skill)));
  for (const raw of data.skills.join(",").split(",")) {
    const skill = raw.trim();
    if (skill && !known.has(casefold(skill)) && skill.length <= limit("SKILL") && skills.length < limit("SKILLS")) {
      skills.push(skill);
      known.add(casefold(skill));
    }
  }
  await db
    .update(profiles)
    .set({ ...contact, skills })
    .where(eq(profiles.id, profile.id));

  const savedExperience = await db
    .select({ title: experiences.title, company: experiences.company, start: experiences.start })
    .from(experiences)
    .where(eq(experiences.profileId, profile.id));
  const experienceKeys = new Set(
    savedExperience.map((e) => JSON.stringify([casefold(e.title), casefold(e.company), e.start])),
  );
  let addedExperience = 0;
  for (const position of data.experience) {
    const start = month(position.start);
    const end = month(position.end);
    const title = position.title.trim();
    const company = position.company.trim();
    const key = JSON.stringify([casefold(title), casefold(company), start]);
    if (!(start && title && company) || experienceKeys.has(key)) continue;
    await db.insert(experiences).values({
      profileId: profile.id,
      title: title.slice(0, 200),
      company: company.slice(0, 200),
      location: position.location.trim().slice(0, 200),
      start,
      end: end && end >= start ? end : null,
      description: position.description.trim(),
    });
    experienceKeys.add(key);
    addedExperience += 1;
  }

  const savedEducation = await db
    .select({
      institution: educations.institution,
      degree: educations.degree,
      start: educations.start,
      end: educations.end,
    })
    .from(educations)
    .where(eq(educations.profileId, profile.id));
  const educationKeys = new Set(
    savedEducation.map((e) => JSON.stringify([casefold(e.institution), casefold(e.degree), e.start, e.end])),
  );
  let addedEducation = 0;
  for (const entry of data.education) {
    const start = month(entry.start);
    let end = month(entry.end);
    const institution = entry.institution.trim();
    const degree = entry.degree.trim();
    if (start && end && end < start) end = null;
    const key = JSON.stringify([casefold(institution), casefold(degree), start, end]);
    if (!(institution && (start || end)) || educationKeys.has(key)) continue;
    await db.insert(educations).values({
      profileId: profile.id,
      institution: institution.slice(0, 200),
      degree: degree.slice(0, 200),
      location: entry.location.trim().slice(0, 200),
      start,
      end,
      description: entry.description.trim(),
    });
    educationKeys.add(key);
    addedEducation += 1;
  }
  return {
    experience: addedExperience,
    education: addedEducation,
    skills: skills.length - profile.skills.length,
    details: Object.keys(names).length + Object.keys(contact).length,
    address: ["street", "postalCode", "city", "country"].some((key) => key in contact),
  };
}
