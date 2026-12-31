// "Über <Firma>":
// two sentences and up to three facts about the employer, and the contact person the ad names,
// from the ad only. A step of the shared pipeline that the worker never builds unasked: only when the job page asks
// (on its own while automatic AI is on). A failure is stored and not retried on its own.
import type { Ctx } from "../../context.ts";
import type { CompanyBriefData } from "../../db/schema/index.ts";
import { companyBrief } from "../../ai/tasks/company-brief.ts";
import type { ResultRow } from "./digest.ts";
import { grounded, plainText } from "./highlight.ts";
import { defineStep, fingerprint, requestStep, ResultError, results } from "./pipeline.ts";
import { adInputs, requestedAd, type Ad } from "./summaries.ts";

/** Bumped when the prompt or the cleaning changes. */
export const COMPANY_VERSION = 1;

export const COMPANY_FAILED = "Die Zusammenfassung ist fehlgeschlagen.";
export const NO_ABOUT = "Die KI hat keine Beschreibung der Firma geliefert.";

const words = (value: string | null | undefined) => (value ?? "").split(/\s+/).filter(Boolean).join(" ");
const chars = (value: string, max: number) => [...value].slice(0, max).join("");

type RawBrief = {
  about?: string | null;
  facts?: (string | null)[] | null;
  contact_name?: string | null;
  contact_role?: string | null;
};

/** Facts trimmed to 60 characters (at most 3); the contact only when its name is found in the ad. */
export function cleanCompany(raw: RawBrief, descriptionHtml: string): CompanyBriefData {
  const text = plainText(descriptionHtml);
  const name = words(raw.contact_name);
  return {
    about: (raw.about ?? "").trim(),
    facts: (raw.facts ?? [])
      .filter((fact): fact is string => Boolean(fact?.trim()))
      .map((fact) => chars(words(fact), 60))
      .slice(0, 3),
    contact: grounded(name, text) ? { name: chars(name, 200), role: chars(words(raw.contact_role), 200) } : null,
  };
}

/** The brief's input fingerprint: the ad's text (a re-parse of the same text keeps the brief). */
export const companyFingerprint = (ad: Pick<Ad, "text">) => fingerprint("company_brief", COMPANY_VERSION, ad.text);

export const companyStep = defineStep<"company_brief", Ad>({
  kind: "company_brief",
  action: "company_brief",
  preference: "aiParsing",
  failed: COMPANY_FAILED,
  inputs: adInputs,
  fingerprint: companyFingerprint,
  // Never by the worker's own accord (old: no sweep step), only when the page asks.
  automatic: () => false,
  async build(ctx, ad, request) {
    const { output, model } = await companyBrief(ctx, {
      jobId: request.jobId ?? 0,
      title: ad.title,
      company: ad.company,
      text: ad.text,
      automatic: request.automatic ?? false,
    });
    const data = cleanCompany(output, ad.description);
    if (!data.about) throw new ResultError(NO_ABOUT);
    return { data, model };
  },
});

/** "Über <Firma>" on the job page. */
export interface CompanySection {
  about: string;
  facts: string[];
  /** The contact person the ad names, offered in Ansprechperson. */
  contact: { name: string; role: string } | null;
  error: string;
  hasDescription: boolean;
  canGenerate: boolean;
  queued: boolean;
  /** The page starts it itself: can generate, no stored failure, not queued, the owner allows automatic AI. */
  auto: boolean;
}

/** The stored brief, when it is current and usable. */
export function currentCompany(row: ResultRow | undefined, ad: Pick<Ad, "text"> | null): CompanyBriefData | null {
  if (!ad || !row?.data || row.status === "failed" || row.inputFingerprint !== companyFingerprint(ad)) return null;
  const data = row.data as CompanyBriefData;
  return data.about ? data : null;
}

/** `ad` null before the first analysis; `available`: AI can be used now; `aiParsing`: the owner's automatic AI. */
export function companySection(
  row: ResultRow | undefined,
  ad: Pick<Ad, "text"> | null,
  available: boolean,
  aiParsing: boolean,
): CompanySection {
  const current = currentCompany(row, ad);
  const queued = row?.status === "pending";
  const error = ad && row?.status === "failed" && row.inputFingerprint === companyFingerprint(ad) ? row.error : "";
  const hasDescription = Boolean(ad?.text);
  const canGenerate = hasDescription && available && !current;
  return {
    about: current?.about ?? "",
    facts: current?.facts ?? [],
    contact: current?.contact ?? null,
    error: error.slice(0, 300),
    hasDescription,
    canGenerate,
    queued,
    auto: canGenerate && !error && !queued && aiParsing,
  };
}

/**
 * The job page asks for "Über <Firma>". A current brief answers at once;
 * otherwise the worker builds it and the live update shows it. Throws NotFoundError, or ValidationError when there
 * is nothing to describe or no AI right now (neither is stored).
 */
export async function requestCompany(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  const ad = await requestedAd(ctx, jobId);
  if (!currentCompany((await results(ctx.db, jobId)).company_brief, ad)) await requestStep(ctx, jobId, "company_brief");
  return { notice: "" };
}
