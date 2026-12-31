// The job page's "Passt die Stelle zu dir?" and the Details card's Passung row,
// and Start's ?skill= filter. Reads only: never
// calls the AI. Plain data; labels and links are the components'.
import type { Ctx } from "../../context.ts";
import type { analysisResults, FitData, WishFitData } from "../../db/schema/index.ts";
import { aiStatus } from "../../ai/client.ts";
import { jobPageRows } from "../jobs/page-rows.ts";
import { materialOf, type FitSource } from "./material.ts";
import { NO_AI, stateOf } from "./pipeline.ts";
import { currentRequirements, fitFingerprint, wishesFingerprint } from "./requirements.ts";
import {
  fitVerdict,
  matchPreferences,
  normalized,
  requirementNames,
  skillGroups,
  wishesKey,
  wishList,
  type FitVerdict,
  type PreferenceMatch,
  type Requirement,
  type RequirementGroup,
} from "./rules.ts";
import { jobFits } from "./score.ts";

/** An AI result as the section shows it: current, outdated, not there, or failed. */
export type MatchState = "fresh" | "stale" | "missing" | "error";

export interface PassungRequirement extends Requirement {
  /** Where the AI's evidence is, when there is any. */
  source: FitSource | null;
}

export interface PassungGroup extends Omit<RequirementGroup, "skills"> {
  skills: PassungRequirement[];
}

export interface Passung {
  groups: PassungGroup[];
  fit: FitVerdict | null;
  preferences: PreferenceMatch;
  fitState: MatchState;
  wishesState: MatchState;
  /** The stored messages of the last Abgleich's failed parts (requirements, fit, wishes). */
  errors: string[];
  hasProfileSkills: boolean;
  /** The worker is on the Abgleich. */
  queued: boolean;
  /** No requirements yet and no AI to read them: why. */
  llmUnavailable: string;
}

type Row = typeof analysisResults.$inferSelect;

/** A result's state for the page; a requested one keeps showing what it showed. */
function shown(row: Row | undefined, current: string): MatchState {
  if (row?.status === "pending")
    return row.data === null ? "missing" : row.inputFingerprint === current ? "fresh" : "stale";
  const state = stateOf(row, current);
  return state === "ready" ? "fresh" : state === "failed" ? "error" : state === "pending" ? "missing" : state;
}

/** The section for the signed-in user's job `jobId`; null for a missing or foreign job. */
export async function passung(ctx: Ctx, jobId: number): Promise<Passung | null> {
  const page = await jobPageRows(ctx, jobId);
  if (!page) return null;
  const owner = await materialOf(page.profile, page.experiences, page.educations, { withCv: false });
  const job = {
    title: page.job.title,
    description: page.analysis?.description ?? null,
    employmentType: page.analysis?.employmentType ?? null,
  };
  const rows = (["requirements", "fit", "wish_fit"] as const).flatMap((kind) => page.results[kind] ?? []);
  const row = (kind: string) => rows.find((item) => item.kind === kind);
  const text = job.description ?? "";

  const requirements = currentRequirements(row("requirements"), text);
  const names = requirementNames(requirements);
  const fitRow = row("fit");
  const fitState = shown(fitRow, fitFingerprint(names, owner.fingerprint));
  const items = fitState === "fresh" && fitRow?.data ? (fitRow.data as FitData).items : null;
  const groups = skillGroups(requirements, owner.skills, items).map((group) => ({
    ...group,
    skills: group.skills.map((skill) => ({
      ...skill,
      source: skill.ai && Object.hasOwn(owner.sources, skill.ai.source) ? owner.sources[skill.ai.source]! : null,
    })),
  }));

  const wishRow = row("wish_fit");
  const hasWishes = wishList(owner.wishes).length > 0;
  const wishesState = hasWishes ? shown(wishRow, wishesFingerprint(wishesKey(owner.wishes), text)) : "missing";
  const matched = wishesState === "fresh" && wishRow?.data ? (wishRow.data as WishFitData).matched : null;
  const preferences = matchPreferences(
    owner.wishes,
    { title: job.title, description: text, employmentType: job.employmentType ?? "" },
    matched,
  );

  const requirementsRow = row("requirements");
  const errors = [
    requirementsRow?.status === "failed" ? requirementsRow.error : "",
    fitState === "error" ? (fitRow?.error ?? "") : "",
    hasWishes && wishesState === "error" ? (wishRow?.error ?? "") : "",
  ].filter(Boolean);

  let llmUnavailable = "";
  if (!requirements && text && !(await aiStatus(ctx, "extract")).available) llmUnavailable = NO_AI;

  return {
    groups,
    fit: fitVerdict(groups),
    preferences,
    fitState,
    wishesState,
    errors: [...new Set(errors)],
    hasProfileSkills: owner.skills.length > 0,
    queued: rows.some((item) => item.status === "pending"),
    llmUnavailable,
  };
}

/**
 * Start's ?skill= filter: the user's saved and applied jobs whose Passung lists `skill` as
 * missing, compared ignoring case and spacing. Returns their ids.
 */
export async function jobsMissingSkill(ctx: Ctx, skill: string): Promise<Set<number>> {
  const key = normalized(skill);
  if (!key) return new Set();
  const fits = await jobFits(ctx.db, ctx.user.id);
  return new Set(
    fits
      .filter(
        ({ status, verdict }) =>
          (status === "NEW" || status === "APPLIED") && verdict?.missing.some((name) => normalized(name) === key),
      )
      .map(({ jobId }) => jobId),
  );
}
