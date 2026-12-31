// The Profil-Abgleich and the wish check:
// result kinds `fit` and `wish_fit`, the "Abgleich" that the
// job page starts on a visit, and "Erfülle ich". The AI's claims only count with evidence: a fit's quote must occur in
// the named material block, a wish's in the job title or ad; otherwise the requirement stays open, the wish
// unrecognised.
import { and, eq, inArray } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb, type Db } from "../../db/client.ts";
import {
  analysisResults,
  experiences,
  jobAnalysis,
  jobs,
  jobSnapshots,
  profiles,
  type FitData,
  type ResultKind,
  type WishFitData,
} from "../../db/schema/index.ts";
import { aiStatus } from "../../ai/client.ts";
import { matchWishes } from "../../ai/tasks/match-wishes.ts";
import { profileFit } from "../../ai/tasks/profile-fit.ts";
import { parse, ValidationError } from "../../errors.ts";
import { limit } from "../../limits.ts";
import { notify } from "../../live/notify.ts";
import { DESCRIPTION_MAX } from "../../../schemas/profile.ts";
import { confirmRequirement } from "../../../schemas/analysis.ts";
import { grounded, plainText } from "./highlight.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { hasMaterial, material, materialOf, type Material } from "./material.ts";
import {
  defineStep,
  enqueueStep,
  isFreshJob,
  markPending,
  NO_AI,
  analysableJob,
  ownJob,
  ResultError,
  results,
  stateOf,
} from "./pipeline.ts";
import { aiCurrent, currentRequirements, fitFingerprint, wishesFingerprint } from "./requirements.ts";
import { normalized, requirementNames, wishesKey, wishList } from "./rules.ts";
import { refreshFitScores } from "./score.ts";
import { NO_TEXT } from "./extract.ts";

export const NO_REQUIREMENTS = "Die Anzeige nennt keine Anforderungen.";
export const EMPTY_PROFILE = "Dein Bewerberprofil ist noch leer.";
export const NO_WISHES = "Du hast noch keine Suchwünsche eingetragen.";
export const MATCH_FAILED = "Der Abgleich ist fehlgeschlagen. Bitte versuche es erneut.";
export const NOT_CURRENT = "Diese Anforderung ist nicht mehr aktuell. Bitte lade die Stelle neu.";
export const TOO_MANY_SKILLS = "Zu lang oder zu viele Skills, bitte im Profil kürzer eintragen.";

/** The ad's current description, "" before the first analysis. */
async function description(db: Db, jobId: number): Promise<{ description: string; source: string } | null> {
  const [row] = await db
    .select({ description: jobAnalysis.description, source: jobAnalysis.descriptionSource })
    .from(jobAnalysis)
    .where(eq(jobAnalysis.jobId, jobId));
  return row ?? null;
}

async function ownerOf(db: Db, jobId: number) {
  const [job] = await db.select({ ownerId: jobs.ownerId, title: jobs.title }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new ResultError(MATCH_FAILED);
  return job;
}

// --- Profil-Abgleich -----------------------------------------------------------------------------------------------

interface FitInputs {
  jobId: number;
  requirements: string[];
  material: Material;
}

export const fitStep = defineStep<"fit", FitInputs>({
  kind: "fit",
  action: "profile_fit",
  preference: "aiMatching",
  failed: MATCH_FAILED,

  async inputs(db, jobId) {
    const job = await ownerOf(db, jobId);
    const ad = await description(db, jobId);
    const requirements = requirementNames(
      currentRequirements((await results(db, jobId)).requirements, ad?.description ?? ""),
    );
    if (!requirements.length) throw new ResultError(NO_REQUIREMENTS);
    const owner = await material(db, job.ownerId);
    if (!Object.keys(owner.blocks).length) throw new ResultError(EMPTY_PROFILE);
    return { jobId, requirements, material: owner };
  },

  fingerprint: (input) => fitFingerprint(input.requirements, input.material.fingerprint),

  async build(ctx, input, request) {
    const { requirements, material: owner } = input;
    const { output, model } = await profileFit(ctx, {
      jobId: input.jobId,
      requirements,
      material: owner.blocks,
      automatic: request.automatic ?? false,
    });
    return { data: { items: checkedFit(output.items, requirements, owner.blocks) }, model };
  },

  after: (jobId) => refreshFitScores(getDb(), { jobId }).then(() => undefined),
});

/**
 * The AI's verdicts by requirement name. A "belegt" or "teilweise" counts only when its evidence is found word for
 * word in the named material block; otherwise the requirement stays "offen".
 */
export function checkedFit(
  items: {
    requirement: number;
    status: "belegt" | "teilweise" | "offen";
    source: string;
    evidence: string;
    note: string;
  }[],
  requirements: string[],
  blocks: Record<string, string>,
): FitData["items"] {
  const checked: FitData["items"] = {};
  for (const item of items) {
    if (!(item.requirement >= 0 && item.requirement < requirements.length)) continue;
    let status = item.status;
    let source = item.source.trim().replace(/^\[+|\]+$/g, "");
    let evidence = item.evidence.trim();
    if (status !== "offen" && !(Object.hasOwn(blocks, source) && grounded(evidence, blocks[source]!))) {
      // A claim the material doesn't back isn't shown as a match.
      status = "offen";
      source = "";
      evidence = "";
    }
    checked[requirements[item.requirement]!] = { status, source, evidence, note: item.note.trim() };
  }
  return checked;
}

// --- Suchwünsche ---------------------------------------------------------------------------------------------------

interface WishInputs {
  jobId: number;
  wishes: string[];
  key: string;
  title: string;
  description: string;
  descriptionSource: string;
}

export const wishStep = defineStep<"wish_fit", WishInputs>({
  kind: "wish_fit",
  action: "match_wishes",
  preference: "aiMatching",
  failed: MATCH_FAILED,

  async inputs(db, jobId) {
    const job = await ownerOf(db, jobId);
    const owner = await material(db, job.ownerId, { withCv: false });
    const wishes = wishList(owner.wishes);
    if (!wishes.length) throw new ResultError(NO_WISHES);
    const ad = await description(db, jobId);
    return {
      jobId,
      wishes,
      key: wishesKey(owner.wishes),
      title: job.title,
      description: ad?.description ?? "",
      descriptionSource: ad?.source ?? "",
    };
  },

  fingerprint: (input) => wishesFingerprint(input.key, input.description),
  // Not against the whole captured page (navigation, other listings): that waits for the extracted description.
  automatic: (input) => input.description !== "" && input.descriptionSource !== "page-text",

  async build(ctx, input, request) {
    const posting = plainText(input.description);
    const { output, model } = await matchWishes(ctx, {
      jobId: input.jobId,
      wishes: input.wishes,
      title: input.title,
      posting,
      automatic: request.automatic ?? false,
    });
    return { data: { matched: checkedWishes(output.items, input.wishes, `${input.title} ${posting}`) }, model };
  },
});

/** The wishes the job fits, with the ad's words that show it; an unbacked claim stays "nicht erkannt". */
export function checkedWishes(
  items: { wish: number; fits: boolean; evidence: string }[],
  wishes: string[],
  source: string,
): WishFitData["matched"] {
  const matched: WishFitData["matched"] = {};
  for (const item of items)
    if (item.wish >= 0 && item.wish < wishes.length && item.fits && grounded(item.evidence, source))
      matched[wishes[item.wish]!] = item.evidence.trim();
  return matched;
}

// --- Abgleich ------------------------------------------------------------------------------------------------------

/** What an "Abgleich" would build for the job now, and why the page may start it on its own. */
export interface MatchPlan {
  kinds: ResultKind[];
  /** No requirements hold for today's ad text. */
  noRequirements: boolean;
  /** A result of the Abgleich failed: the page waits for a click instead of retrying on every visit. */
  failed: boolean;
  /** The parse has not finished: the extraction waits for it. */
  parsing: boolean;
}

/** One explicit Abgleich: the requirements unless the current extractor read them, then profile and
 *  wishes, each only where it is not current. */
export async function matchPlan(db: Db, userId: number, jobId: number): Promise<MatchPlan> {
  const [rows, ad, owner, [analysis]] = await Promise.all([
    results(db, jobId),
    description(db, jobId),
    material(db, userId, { withCv: false }),
    db.select({ status: jobAnalysis.status }).from(jobAnalysis).where(eq(jobAnalysis.jobId, jobId)),
  ]);
  return planOf(rows, ad, owner, analysis ?? null);
}

/** `matchPlan` from what was read: the results, the ad's description, the owner's material, the parse's status. */
function planOf(
  rows: Partial<Record<ResultKind, typeof analysisResults.$inferSelect>>,
  ad: { description: string } | null,
  owner: Material,
  analysis: { status: string } | null,
): MatchPlan {
  const text = ad?.description ?? "";
  const requirements = currentRequirements(rows.requirements, text);
  const names = requirementNames(requirements);
  const requirementsFailed = rows.requirements?.status === "failed";
  // Once the AI read today's text its answer stands, also "no requirements": asking again on every visit never ends.
  const extraction = requirementsFailed || !aiCurrent(rows.requirements, text);
  const fit = stateOf(rows.fit, fitFingerprint(names, owner.fingerprint));
  const wishes = wishList(owner.wishes);
  const wish = stateOf(rows.wish_fit, wishesFingerprint(wishesKey(owner.wishes), text));
  const kinds: ResultKind[] = [];
  if (extraction) kinds.push("requirements");
  if (hasMaterial(owner) && (extraction || (names.length && fit !== "ready"))) kinds.push("fit");
  if (wishes.length && wish !== "ready") kinds.push("wish_fit");
  return {
    kinds,
    noRequirements: requirements === null,
    failed: requirementsFailed || fit === "failed" || (wishes.length > 0 && wish === "failed"),
    parsing: !analysis || analysis.status === "pending",
  };
}

/** Marks the plan's results requested and enqueues them; the extraction first, it continues with the others. */
async function startMatch(ctx: Ctx, jobId: number, plan: MatchPlan): Promise<void> {
  await ctx.db.transaction((tx) => markPending(tx, ctx.user.id, jobId, plan.kinds));
  // While the listing is still parsed, the parse's follow-up (afterParse) runs the pending extraction.
  if (plan.kinds.includes("requirements")) {
    if (!plan.parsing) await enqueueStep("requirements", jobId);
  } else for (const kind of plan.kinds) await enqueueStep(kind, jobId);
}

/**
 * "Abgleich" on request: runs in the worker, regardless of the owner's
 * automatic-AI switches; the page shows "Wird abgeglichen …" until every requested result is stored.
 */
export async function requestMatch(ctx: Ctx, jobId: number): Promise<{ queued: boolean }> {
  await analysableJob(ctx, jobId);
  const [snapshot] = await ctx.db
    .select({ id: jobSnapshots.id })
    .from(jobSnapshots)
    .where(eq(jobSnapshots.jobId, jobId))
    .limit(1);
  if (!snapshot) throw ValidationError.of("__all__", NO_TEXT);
  if (!(await aiStatus(ctx, "extract")).available) throw ValidationError.of("__all__", NO_AI);
  const plan = await matchPlan(ctx.db, ctx.user.id, jobId);
  if (plan.kinds.length) await startMatch(ctx, jobId, plan);
  return { queued: plan.kinds.length > 0 };
}

/**
 * Opening the job page starts the Abgleich itself when the job is not
 * archived, the owner allows
 * automatic matching, AI is available, the ad is read and nothing runs, no part of the last Abgleich failed, and
 * there is something to do: requirements are missing, or the fit or the wish check is missing or outdated. Silent:
 * a foreign or missing job does nothing here (the page's own query answers 404).
 */
export async function startMatchOnVisit(ctx: Ctx, jobId: number): Promise<boolean> {
  // The page's own rows (features/jobs/page-rows.ts): within the page load the sections read them again for free.
  const page = await jobPageRows(ctx, jobId);
  const analysis = page?.analysis;
  if (!page || !analysis || page.job.archivedAt) return false;
  const busy =
    (page.import !== null && ["pending", "fetching"].includes(page.import.state)) ||
    Object.values(page.results).some((result) => result.status === "pending");
  const aiMatching = page.profile?.aiMatching ?? true;
  if (busy || !aiMatching || analysis.status === "pending" || !analysis.description) return false;
  const owner = await materialOf(page.profile, page.experiences, page.educations, { withCv: false });
  const plan = planOf(page.results, analysis, owner, analysis);
  const wanted = plan.noRequirements || plan.kinds.includes("fit") || plan.kinds.includes("wish_fit") ? plan.kinds : [];
  if (plan.failed || !wanted.length) return false;
  if (!(await aiStatus(ctx, "extract")).available) return false;
  await startMatch(ctx, jobId, plan);
  return true;
}

// --- Erfülle ich ---------------------------------------------------------------------------------------------------

/**
 * "Erfülle ich": adds the requirement's exact name to the profile's
 * skills, once (compared ignoring case and spacing). The fits that were current stay current: adding evidence cannot
 * make a comparison wrong. Every job's Passung follows the new skill.
 */
export async function confirmSkill(
  ctx: Ctx,
  jobId: number,
  input: unknown,
  experienceId?: number,
): Promise<{ notice: string }> {
  const { name } = parse(confirmRequirement, input);
  await ownJob(ctx, jobId);
  const ad = await description(ctx.db, jobId);
  const names = requirementNames(
    currentRequirements((await results(ctx.db, jobId)).requirements, ad?.description ?? ""),
  );
  if (!names.includes(name)) throw ValidationError.of("name", NOT_CURRENT);

  const created = await ctx.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await tx.insert(profiles).values({ userId: ctx.user.id }).onConflictDoNothing();
    // Serialises confirmations from different tabs, so one append cannot overwrite another.
    const [profile] = await tx
      .select({ id: profiles.id, skills: profiles.skills })
      .from(profiles)
      .where(eq(profiles.userId, ctx.user.id))
      .for("update");
    if (!profile) throw new Error("profile missing");
    if (profile.skills.some((skill) => normalized(skill) === normalized(name))) return false;
    if (Array.from(name).length > limit("SKILL") || profile.skills.length >= limit("SKILLS"))
      throw ValidationError.of("name", TOO_MANY_SKILLS);
    const before = (await material(db, ctx.user.id, { withCv: false })).fingerprint;
    if (experienceId !== undefined) {
      const owned = and(eq(experiences.id, experienceId), eq(experiences.profileId, profile.id));
      const [entry] = await tx
        .select({ description: experiences.description })
        .from(experiences)
        .where(owned)
        .for("update");
      if (!entry) throw ValidationError.of("name", "Bitte wähle eine eigene berufliche Station aus.");
      const description = [entry.description, name].filter(Boolean).join("\n");
      if (description.length > DESCRIPTION_MAX)
        throw ValidationError.of("name", "Die Beschreibung dieser Station ist zu lang. Bitte kürze sie zuerst.");
      await tx.update(experiences).set({ description }).where(owned);
    }

    await tx
      .update(profiles)
      .set({ skills: [...profile.skills, name] })
      .where(eq(profiles.id, profile.id));
    const after = (await material(db, ctx.user.id, { withCv: false })).fingerprint;
    await keepFitsCurrent(db, ctx.user.id, before, after);
    await refreshFitScores(db, { userId: ctx.user.id });
    await notify(tx, { userId: ctx.user.id, topic: "job", id: jobId });
    return true;
  });
  return { notice: created ? `„${name}“ zu deinen Skills hinzugefügt` : `„${name}“ steht schon in deinen Skills` };
}

/** Moves every fit of the user that was current for the material `before` to `after`. */
async function keepFitsCurrent(db: Db, userId: number, before: string, after: string): Promise<void> {
  const rows = await db
    .select({
      jobId: analysisResults.jobId,
      kind: analysisResults.kind,
      status: analysisResults.status,
      inputFingerprint: analysisResults.inputFingerprint,
      model: analysisResults.model,
      data: analysisResults.data,
      description: jobAnalysis.description,
    })
    .from(analysisResults)
    .innerJoin(jobs, eq(jobs.id, analysisResults.jobId))
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, analysisResults.jobId))
    .where(and(eq(jobs.ownerId, userId), inArray(analysisResults.kind, ["requirements", "fit"])));
  const requirementsOf = new Map(rows.filter((row) => row.kind === "requirements").map((row) => [row.jobId, row]));
  for (const fit of rows.filter((row) => row.kind === "fit" && row.status === "ready")) {
    const names = requirementNames(currentRequirements(requirementsOf.get(fit.jobId), fit.description ?? ""));
    if (fit.inputFingerprint !== fitFingerprint(names, before)) continue;
    await db
      .update(analysisResults)
      .set({ inputFingerprint: fitFingerprint(names, after) })
      .where(and(eq(analysisResults.jobId, fit.jobId), eq(analysisResults.kind, "fit")));
  }
}

// --- Profile changes -----------------------------------------------------------------------------------------------

/**
 * After the owner's profile changed (skills, entries, CV, wishes; phase 5's commands call this after their commit):
 * the list's Passung follows at once (word matches), and the fresh jobs (created or captured in the last 2 days) get
 * their Profil-Abgleich and wish check again in the worker, as far as the owner allows automatic matching. Older jobs
 * update when their page is opened.
 */
export async function profileChanged(userId: number): Promise<void> {
  const db = getDb();
  await refreshFitScores(db, { userId });
  const owned = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.ownerId, userId));
  for (const { id } of owned) {
    if (!(await isFreshJob(db, id))) continue;
    await enqueueStep("fit", id);
    await enqueueStep("wish_fit", id);
  }
}
