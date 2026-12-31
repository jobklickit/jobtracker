// The digest's and the company brief's part of the job page:
// both sections' state, and the ad's description with the digest's marks and the user's skills. Reads never call AI.
import type { Ctx } from "../../context.ts";
import type { analysisResults, ResultKind } from "../../db/schema/index.ts";
import { aiStatus } from "../../ai/client.ts";
import { sanitizeMarked } from "../jobs/sanitize.ts";
import { companySection, type CompanySection } from "./company.ts";
import { currentDigest, digestSection, markDescription, type DigestSection } from "./digest.ts";
import { plainText } from "./highlight.ts";

export type { CompanySection } from "./company.ts";
export type { DigestSection } from "./digest.ts";

/** A term of the ad the digest explains; `data-term` in the description is its index. */
export interface AdTerm {
  term: string;
  meaning: string;
  inRole: string;
}

export interface Summaries {
  digest: DigestSection;
  company: CompanySection;
  /** The description, sanitised, with key passages, boilerplate, terms and skills marked. */
  description: string;
  /** The user's skills found in the ad, in profile order. */
  skills: string[];
  terms: AdTerm[];
}

/**
 * The job page's summaries of the signed-in user's job (the caller checked ownership and read its AI `results`).
 * `description` is the analysis' sanitised description, null before the first analysis; `profile` the owner's skills
 * and AI setting, and whether the job is archived (then nothing can be generated).
 */
export async function summaries(
  ctx: Ctx,
  description: string | null,
  profile: { skills: string[]; aiParsing: boolean; archived: boolean },
  results: Partial<Record<ResultKind, typeof analysisResults.$inferSelect>>,
): Promise<Summaries> {
  const available = !profile.archived && (await aiStatus(ctx, "digest")).available;
  const row = (kind: "digest" | "company_brief") => results[kind];
  const ad = description === null ? null : { text: plainText(description) };
  const digest = currentDigest(row("digest"), ad);
  const [marked, skills] = markDescription(digest, description ?? "", profile.skills);
  return {
    digest: digestSection(row("digest"), ad, available, profile.aiParsing),
    company: companySection(row("company_brief"), ad, available, profile.aiParsing),
    description: sanitizeMarked(marked),
    skills,
    terms: (digest?.terms ?? []).map((term) => ({ term: term.term, meaning: term.meaning, inRole: term.in_role })),
  };
}
