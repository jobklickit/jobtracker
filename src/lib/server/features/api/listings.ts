// The extension's work on listings it has not saved: previews of a page's listings, votes,
// the listing filters (exclusions and what the extension does with a match), and the AI helpers: judging a page's
// titles, related exclusion words, answers for an application form. Owner-scoped through ctx.user; nothing here saves
// a job.
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import {
  educations,
  jobAnalysis,
  jobs,
  jobSnapshots,
  listingFeedback,
  profiles,
  users,
} from "../../db/schema/index.ts";
import type { LISTING_FILTER_MODES } from "../../db/schema/profile.ts";
import { NoAiError } from "../../ai/client.ts";
import { fillForm, rankTitles, suggestExclusions, type FormField } from "../../ai/tasks/extension.ts";
import { plainText } from "../analysis/highlight.ts";
import { likedAndDisliked } from "../finder/agent-api.ts";
import { normalized, uniqueTerms } from "../finder/match.ts";
import { finderProfile, searchProfileMaterial } from "../finder/search.ts";
import { sanitizeDescription } from "../jobs/sanitize.ts";
import { urlAliases } from "../jobs/urls.ts";
import { profileEntries, profileRow } from "../profile/queries.ts";
import { profileChanged, withProfile } from "../profile/row.ts";
import { preview, type Feedback, type Preview } from "./previews.ts";

export type FilterMode = (typeof LISTING_FILTER_MODES)[number];

export interface ListingPreferences {
  excluded_keywords: string[];
  filter_mode: FilterMode;
}

const preferencesOf = (profile: { excludedKeywords: string[]; listingFilterMode: string }): ListingPreferences => ({
  excluded_keywords: profile.excludedKeywords,
  filter_mode: profile.listingFilterMode as FilterMode,
});

/** `GET /api/v1/listings/preferences`. */
export async function listingPreferences(ctx: Ctx): Promise<ListingPreferences> {
  return preferencesOf(await profileRow(ctx.db, ctx.user.id));
}

/** `PUT /api/v1/listings/preferences`: replaces the exclusions (de-duplicated, first spelling kept) and the mode. */
export async function replaceListingPreferences(
  ctx: Ctx,
  input: { excludedKeywords: string[]; filterMode: FilterMode },
): Promise<ListingPreferences> {
  const saved = await withProfile(ctx.db, ctx.user.id, async (tx, profile) => {
    const [row] = await tx
      .update(profiles)
      .set({ excludedKeywords: uniqueTerms(input.excludedKeywords), listingFilterMode: input.filterMode })
      .where(eq(profiles.id, profile.id))
      .returning();
    return row!;
  });
  await profileChanged(ctx, { wishes: true });
  return preferencesOf(saved);
}

/** `POST /api/v1/listings/feedback`: ±1 sets the vote on the (canonical) URL with its title, 0 removes it. */
export async function setListingVote(ctx: Ctx, input: { url: string; title: string; vote: -1 | 0 | 1 }) {
  const where = and(eq(listingFeedback.ownerId, ctx.user.id), eq(listingFeedback.canonicalUrl, input.url));
  if (input.vote === 0) await ctx.db.delete(listingFeedback).where(where);
  else
    await ctx.db
      .insert(listingFeedback)
      .values({ ownerId: ctx.user.id, canonicalUrl: input.url, title: input.title, vote: input.vote })
      .onConflictDoUpdate({
        target: [listingFeedback.ownerId, listingFeedback.canonicalUrl],
        set: { title: input.title, vote: input.vote, updatedAt: new Date() },
      });
  return { vote: input.vote };
}

/** A listing as the extension sends it: URL already canonical. */
export interface Listing {
  url: string;
  title: string;
  text: string;
}

/**
 * `POST /api/v1/listings/preview`: each listing with its preview, the user's vote on it and whether it is saved; the
 * last 500 votes and 500 saved jobs (counted as liked) are what titles are compared with.
 */
export async function previewListings(
  ctx: Ctx,
  listings: Listing[],
): Promise<{ preferences: ListingPreferences; listings: (Preview & { vote: number; saved: boolean })[] }> {
  const urls = listings.map((item) => item.url);
  const [profile, votes, saved] = await Promise.all([
    profileRow(ctx.db, ctx.user.id),
    ctx.db
      .select({ url: listingFeedback.canonicalUrl, title: listingFeedback.title, vote: listingFeedback.vote })
      .from(listingFeedback)
      .where(eq(listingFeedback.ownerId, ctx.user.id))
      .orderBy(desc(listingFeedback.updatedAt), desc(listingFeedback.id))
      .limit(500),
    ctx.db
      .select({ url: jobs.canonicalUrl, title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.ownerId, ctx.user.id), ne(jobs.title, "")))
      .orderBy(desc(jobs.updatedAt), desc(jobs.id))
      .limit(500),
  ]);
  const feedback: Feedback[] = [
    ...votes.map((row) => [row.url, row.title, row.vote] as const),
    ...saved.map((row) => [row.url, row.title, 1] as const),
  ];
  const [voted, savedHere] = await Promise.all([
    ctx.db
      .select({ url: listingFeedback.canonicalUrl, vote: listingFeedback.vote })
      .from(listingFeedback)
      .where(and(eq(listingFeedback.ownerId, ctx.user.id), inArray(listingFeedback.canonicalUrl, urls))),
    ctx.db
      .select({ url: jobs.canonicalUrl })
      .from(jobs)
      .where(and(eq(jobs.ownerId, ctx.user.id), inArray(jobs.canonicalUrl, urls))),
  ]);
  const voteOf = new Map(voted.map((row) => [row.url, row.vote]));
  const savedUrls = new Set(savedHere.map((row) => row.url));
  return {
    preferences: preferencesOf(profile),
    listings: listings.map((item) => ({
      ...preview(item, profile, feedback),
      vote: voteOf.get(item.url) ?? 0,
      saved: savedUrls.has(item.url),
    })),
  };
}

/** The page scan's AI matching is off in the settings. */
export const AI_MATCHING_OFF = "KI-Abgleich ist in den Einstellungen ausgeschaltet.";

/**
 * `POST /api/v1/listings/rank`: the AI's passt / vielleicht / nein for every title of a page, only for ids that were
 * sent. Needs the user's AI matching (else NoAiError); nothing is saved.
 */
export async function rankListings(ctx: Ctx, listings: { id: string; title: string; text: string }[]) {
  const profile = await finderProfile(ctx.db, ctx.user.id);
  if (!profile.aiMatching) throw new NoAiError(AI_MATCHING_OFF);
  const { city: _city, ...material } = await searchProfileMaterial(ctx.db, ctx.user.id, profile);
  const { liked, disliked } = await likedAndDisliked(ctx.db, ctx.user.id);
  const items = await rankTitles(ctx, { listings, material, liked, disliked });
  const known = new Set(listings.map((item) => item.id));
  return { listings: items.filter((item) => known.has(item.id)) };
}

/** Asked for suggestions without a word to start from. */
export const NO_KEYWORDS = "Bitte zuerst einen Ausschlussbegriff eingeben.";

/**
 * `POST /api/v1/listings/exclusion-suggestions`: up to 12 AI suggestions related to the keywords (de-duplicated, at
 * most 80 characters, none the user already has). Nothing is saved: the user picks and saves the filters.
 */
export async function exclusionSuggestions(ctx: Ctx, keywords: string[]): Promise<{ suggestions: string[] }> {
  if (!keywords.length) throw new NoAiError(NO_KEYWORDS);
  const answer = await suggestExclusions(ctx, keywords);
  const existing = new Set(keywords.map(normalized));
  const suggestions = uniqueTerms(answer)
    .filter((word) => [...word].length <= 80 && !existing.has(normalized(word)))
    .slice(0, 12);
  return { suggestions };
}

// The applicant's name in prompts; the real one is put in afterwards and never sent.
const NAME = "[[NAME]]";

/** "03/2024" */
const month = (day: string) => `${day.slice(5, 7)}/${day.slice(0, 4)}`;

/** The ad of a saved job as plain text: the analysed description, else the latest capture. */
async function posting(ctx: Ctx, jobId: number): Promise<string> {
  const [analysis] = await ctx.db
    .select({ description: jobAnalysis.description, fingerprint: jobAnalysis.inputFingerprint })
    .from(jobAnalysis)
    .where(eq(jobAnalysis.jobId, jobId));
  if (analysis?.fingerprint && analysis.description) return plainText(sanitizeDescription(analysis.description));
  const [snapshot] = await ctx.db
    .select({ text: jobSnapshots.rawText })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId))
    .orderBy(desc(jobSnapshots.capturedAt), desc(jobSnapshots.id))
    .limit(1);
  return snapshot?.text ?? "";
}

export interface FillInput {
  url: string;
  pageTitle: string;
  text: string;
  fields: FormField[];
}

/**
 * `POST /api/v1/fill`: AI answers for the form fields the extension could not fill itself, `{field id: value}`. The
 * saved job's ad is used when the form is on its URL, otherwise the page's own title and text (cut to 20,000). Contact
 * details reach the model only as placeholders and are put back afterwards. Answers for unknown fields, empty ones and
 * ones that are not one of the field's options are dropped; values are cut to `maxlength`. Nothing is stored.
 */
export async function fillApplicationForm(ctx: Ctx, input: FillInput): Promise<Record<string, string>> {
  const profile = await profileRow(ctx.db, ctx.user.id);
  const [user] = await ctx.db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, ctx.user.id));
  const [job] = input.url
    ? await ctx.db
        .select({ id: jobs.id, title: jobs.title, company: jobs.company })
        .from(jobs)
        .where(and(eq(jobs.ownerId, ctx.user.id), inArray(jobs.canonicalUrl, urlAliases(input.url))))
        .orderBy(desc(jobs.createdAt), desc(jobs.id))
        .limit(1)
    : [];
  const address = [profile.street, `${profile.postalCode} ${profile.city}`.trim(), profile.country].filter(Boolean);
  const contact = new Map(
    (
      [
        [NAME, `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim()],
        ["[[EMAIL]]", profile.email],
        ["[[TELEFON]]", profile.phone],
        ["[[ADRESSE]]", address.join(", ")],
        ["[[WEBSITE]]", profile.website],
      ] as const
    ).filter(([, value]) => value),
  );
  const material: Record<string, string> = { contact: [...contact.keys()].join(", ") };
  Object.assign(material, await profileEntries(ctx.db, ctx.user.id));
  // The form may ask for graduation dates, which the entries leave out.
  if (profile.id) {
    const schooling = await ctx.db
      .select({ id: educations.id, start: educations.start, end: educations.end })
      .from(educations)
      .where(eq(educations.profileId, profile.id));
    for (const e of schooling) {
      const dates = [e.start, e.end]
        .filter((day): day is string => Boolean(day))
        .map(month)
        .join(" bis ");
      if (dates && material[`education-${e.id}`] !== undefined) material[`education-${e.id}`] += ` (${dates})`;
    }
  }
  const answers = await fillForm(ctx, {
    fields: input.fields,
    title: job ? job.title : input.pageTitle,
    company: job ? job.company : "",
    posting: [...(job ? await posting(ctx, job.id) : input.text)].slice(0, 20_000).join(""),
    material,
    style: profile.writingStyle,
    styleNotes: profile.writingNotes,
  });
  const byId = new Map(input.fields.map((field) => [field.id, field]));
  const out: Record<string, string> = {};
  for (const [id, raw] of answers) {
    const field = byId.get(id);
    let value = raw;
    for (const [token, real] of contact) value = value.replaceAll(token, real);
    value = value.trim();
    if (!field || !value || (field.options?.length && !field.options.includes(value))) continue;
    out[String(id)] = field.maxlength ? [...value].slice(0, field.maxlength).join("") : value;
  }
  return out;
}
