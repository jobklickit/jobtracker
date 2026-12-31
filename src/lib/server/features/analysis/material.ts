// The applicant's own material, as the Profil-Abgleich reads it:
// labelled plain-text blocks from the profile, the CV's text, and a
// fingerprint that changes whenever any of it changes (the CV by its stored file).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { educations, experiences, profiles } from "../../db/schema/index.ts";
import { extractText } from "../documents/extract.ts";
import { cvName, uploadFile } from "../profile/cv.ts";
import type { Wishes } from "./rules.ts";

/** Characters of the CV's text the AI sees. */
export const CV_TEXT_MAX = 15_000;

/** Where an evidence quote can come from, for the requirement's popover. Labels and links are the component's. */
export type FitSource =
  | { kind: "skills" }
  | { kind: "cv"; title: string }
  | { kind: "experience"; id: number; title: string }
  | { kind: "education"; id: number; title: string };

export interface Material {
  /** label → plain text: `skills`, `experience-<id>`, `education-<id>`, and `cv` when its text could be read. */
  blocks: Record<string, string>;
  /** Changes whenever the blocks (without the CV's text) or the uploaded CV change. */
  fingerprint: string;
  /** Where each label points. */
  sources: Record<string, FitSource>;
  skills: string[];
  wishes: Wishes;
  aiParsing: boolean;
  aiMatching: boolean;
}

const collapse = (value: string) => value.split(/\s+/).filter(Boolean).join(" ");

/** "MM/YYYY" of a "YYYY-MM-DD" date column. */
const month = (value: string) => `${value.slice(5, 7)}/${value.slice(0, 4)}`;

/** Python's str.strip(chars). */
const strip = (value: string, chars: string) => {
  let start = 0;
  let end = value.length;
  while (start < end && chars.includes(value[start]!)) start += 1;
  while (end > start && chars.includes(value[end - 1]!)) end -= 1;
  return value.slice(start, end);
};

/** The uploaded CV's text; replaceable in tests. */
export const cvReader: { read: (path: string) => Promise<string> } = {
  async read(path) {
    const file = uploadFile(path);
    return file ? extractText(new Uint8Array(await readFile(file)), cvName(path)) : "";
  },
};

type ProfileFields = Pick<
  typeof profiles.$inferSelect,
  "skills" | "cvPath" | "wantedJobTypes" | "wantedFields" | "excludedKeywords" | "aiParsing" | "aiMatching"
>;
type ExperienceRow = typeof experiences.$inferSelect;
type EducationRow = typeof educations.$inferSelect;

/** The owner's material and preferences; a user without a profile row has none and the default switches. */
export async function material(db: Db, userId: number, { withCv = true } = {}): Promise<Material> {
  const [profile] = await db
    .select({
      id: profiles.id,
      skills: profiles.skills,
      cvPath: profiles.cvPath,
      wantedJobTypes: profiles.wantedJobTypes,
      wantedFields: profiles.wantedFields,
      excludedKeywords: profiles.excludedKeywords,
      aiParsing: profiles.aiParsing,
      aiMatching: profiles.aiMatching,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  if (!profile) return materialOf(null, [], [], { withCv });
  // One after the other: `db` may be a transaction (one connection).
  const experienceRows = await db
    .select()
    .from(experiences)
    .where(eq(experiences.profileId, profile.id))
    // The id breaks ties, so the page (features/jobs/page-rows.ts) and the worker build the same fingerprint.
    .orderBy(desc(experiences.start), asc(experiences.id));
  const educationRows = await db
    .select()
    .from(educations)
    .where(eq(educations.profileId, profile.id))
    .orderBy(sql`${educations.end} desc nulls first`, sql`${educations.start} desc nulls last`, asc(educations.id));
  return materialOf(profile, experienceRows, educationRows, { withCv });
}

/**
 * `material` from rows already read: the profile (null without one), its experience (newest start first) and its
 * education (by end, open first, then start).
 */
export async function materialOf(
  profile: ProfileFields | null,
  experienceRows: ExperienceRow[],
  educationRows: EducationRow[],
  { withCv = true } = {},
): Promise<Material> {
  const blocks: Record<string, string> = {};
  const sources: Record<string, FitSource> = {};
  if (!profile)
    return {
      blocks,
      fingerprint: fingerprintOf(blocks, ""),
      sources,
      skills: [],
      wishes: { wantedJobTypes: [], wantedFields: [], excludedKeywords: [] },
      aiParsing: true,
      aiMatching: true,
    };

  if (profile.skills.length) {
    blocks.skills = profile.skills.join(", ");
    sources.skills = { kind: "skills" };
  }
  for (const entry of experienceRows) {
    const until = entry.end ? month(entry.end) : "heute";
    const label = `experience-${entry.id}`;
    blocks[label] =
      `${entry.title}, ${entry.company} (${month(entry.start)} bis ${until}): ${entry.description}`.trim();
    sources[label] = { kind: "experience", id: entry.id, title: `${entry.title}, ${entry.company}` };
  }
  for (const entry of educationRows) {
    const label = `education-${entry.id}`;
    blocks[label] = strip(`${entry.degree}, ${entry.institution}: ${entry.description}`, " ,:");
    sources[label] = {
      kind: "education",
      id: entry.id,
      title: [entry.degree, entry.institution].filter(Boolean).join(", "),
    };
  }
  for (const label of Object.keys(blocks)) blocks[label] = collapse(blocks[label]!);
  const fingerprint = fingerprintOf(blocks, profile.cvPath);

  if (profile.cvPath) {
    sources.cv = { kind: "cv", title: cvName(profile.cvPath) };
    if (withCv) {
      let text = "";
      try {
        text = collapse(await cvReader.read(profile.cvPath));
      } catch (error) {
        console.warn("CV not readable for the profile fit", error);
      }
      if (text) blocks.cv = Array.from(text).slice(0, CV_TEXT_MAX).join("");
    }
  }

  return {
    blocks,
    fingerprint,
    sources,
    skills: profile.skills,
    wishes: {
      wantedJobTypes: profile.wantedJobTypes,
      wantedFields: profile.wantedFields,
      excludedKeywords: profile.excludedKeywords,
    },
    aiParsing: profile.aiParsing,
    aiMatching: profile.aiMatching,
  };
}

function fingerprintOf(blocks: Record<string, string>, cvPath: string): string {
  return createHash("sha256")
    .update(JSON.stringify([blocks, cvPath]))
    .digest("hex");
}

/** Whether there is anything to compare against: entries, skills or an uploaded CV. */
export function hasMaterial(material: Pick<Material, "blocks" | "sources">): boolean {
  return Object.keys(material.blocks).length > 0 || "cv" in material.sources;
}
