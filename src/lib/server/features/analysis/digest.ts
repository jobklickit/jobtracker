// "Das Wichtigste":
// the role in 2-3 sentences, the ad's key passages and boilerplate, and the terms a
// student may not know. Only what is found in the ad is kept: passages and terms that are not in it are dropped.
// A step of the shared pipeline: built without a click for fresh jobs whose description was extracted (not the whole
// page's text), and when the job page asks (requestDigest).
import type { Ctx } from "../../context.ts";
import type { analysisResults, DigestData } from "../../db/schema/index.ts";
import { digest as askDigest } from "../../ai/tasks/digest.ts";
import { grounded, highlight, plainText, wrapFirst } from "./highlight.ts";
import { defineStep, fingerprint, requestStep, ResultError, results } from "./pipeline.ts";
import { adInputs, requestedAd, type Ad } from "./summaries.ts";

/** Bumped when the prompt or the cleaning changes: every stored digest is then stale. 2: short key phrases. */
export const DIGEST_VERSION = 2;
const CAPS = { key_passages: 12, boilerplate: 6, terms: 12 } as const;

export const DIGEST_FAILED = "Die Zusammenfassung ist fehlgeschlagen. Bitte versuche es erneut.";
export const NO_ROLE = "Die KI hat keine Zusammenfassung geliefert. Bitte versuche es erneut.";
export const SUMMARISED = "Zusammengefasst";

type RawDigest = {
  role?: string | null;
  key_passages?: (string | null)[] | null;
  boilerplate?: (string | null)[] | null;
  terms?: ({ term?: string | null; meaning?: string | null; in_role?: string | null } | null)[] | null;
};

/** Caps the lists and keeps only passages and terms that occur in the ad (`descriptionHtml`, sanitised). */
export function cleanDigest(raw: RawDigest, descriptionHtml: string): DigestData {
  const text = plainText(descriptionHtml);
  const quotes = (list: RawDigest["key_passages"], cap: number) =>
    (list ?? [])
      .slice(0, cap)
      .filter((quote): quote is string => grounded(quote, text))
      .map((quote) => quote.trim());
  return {
    role: (raw.role ?? "").trim(),
    key_passages: quotes(raw.key_passages, CAPS.key_passages),
    boilerplate: quotes(raw.boilerplate, CAPS.boilerplate),
    terms: (raw.terms ?? [])
      .slice(0, CAPS.terms)
      .filter((term) => grounded(term?.term, text))
      .map((term) => ({
        term: (term!.term ?? "").trim(),
        meaning: (term!.meaning ?? "").trim(),
        in_role: (term!.in_role ?? "").trim(),
      })),
  };
}

/**
 * The description for the job page with the digest's marks: key passages in <span class="key">, boilerplate in
 * <span class="boiler">, each explained term (first occurrence, whole word, not in headings) as
 * <button class="term" data-term="i">, then the user's skills in <mark class="skill">; longest spans first, so
 * earlier wraps do not block later ones. `descriptionHtml` must already be sanitised; the caller sanitises the result
 * once more (sanitizeMarked), so a marking bug can never emit live markup. Returns [html, skills found].
 */
export function markDescription(
  digest: Pick<DigestData, "key_passages" | "boilerplate" | "terms"> | null,
  descriptionHtml: string,
  skills: readonly string[] = [],
): [string, string[]] {
  let out = descriptionHtml;
  for (const [key, css] of [
    ["key_passages", "key"],
    ["boilerplate", "boiler"],
  ] as const)
    for (const passage of digest?.[key] ?? []) [out] = wrapFirst(out, passage, `<span class="${css}">`, "</span>");
  for (const [i, term] of (digest?.terms ?? []).entries())
    [out] = wrapFirst(out, term.term, `<button type="button" class="term" data-term="${i}">`, "</button>", {
      word: true,
      skipHeadings: true,
    });
  return highlight(out, skills);
}

/** The digest's input fingerprint: the same ad text keeps its digest across re-parses. */
export const digestFingerprint = (ad: Pick<Ad, "text">) => fingerprint("digest", DIGEST_VERSION, ad.text);

export const digestStep = defineStep<"digest", Ad>({
  kind: "digest",
  action: "digest",
  preference: "aiParsing",
  failed: DIGEST_FAILED,
  inputs: adInputs,
  fingerprint: digestFingerprint,
  // The whole captured page (navigation, other listings) waits for the AI-extracted description.
  automatic: (ad) => ad.descriptionSource !== "page-text",
  async build(ctx, ad, request) {
    const { output, model } = await askDigest(ctx, {
      jobId: request.jobId ?? 0,
      title: ad.title,
      company: ad.company,
      text: ad.text,
      automatic: request.automatic ?? false,
    });
    const data = cleanDigest(output, ad.description);
    if (!data.role) throw new ResultError(NO_ROLE);
    return { data, model };
  },
});

/** The digest's state on the job page. */
export interface DigestSection {
  /** The summary; "" until there is a current one. */
  role: string;
  state: "ready" | "missing" | "stale" | "error";
  error: string;
  hasDescription: boolean;
  /** A description, AI available and no summary yet. */
  canGenerate: boolean;
  /** A task is on it. */
  queued: boolean;
  /** The page starts it itself: can generate, no stored failure, not queued, the owner allows automatic AI. */
  auto: boolean;
}

export type ResultRow = Pick<typeof analysisResults.$inferSelect, "status" | "error" | "inputFingerprint" | "data">;

/** The stored digest, when it is current and usable. */
export function currentDigest(row: ResultRow | undefined, ad: Pick<Ad, "text"> | null): DigestData | null {
  if (!ad || !row?.data || row.status === "failed" || row.inputFingerprint !== digestFingerprint(ad)) return null;
  return row.data as DigestData;
}

/** `ad` null before the first analysis; `available`: AI can be used now; `aiParsing`: the owner's automatic AI. */
export function digestSection(
  row: ResultRow | undefined,
  ad: Pick<Ad, "text"> | null,
  available: boolean,
  aiParsing: boolean,
): DigestSection {
  const role = currentDigest(row, ad)?.role.trim() ?? "";
  const queued = row?.status === "pending";
  const error = ad && row?.status === "failed" && row.inputFingerprint === digestFingerprint(ad) ? row.error : "";
  const hasDescription = Boolean(ad?.text);
  const canGenerate = hasDescription && available && !role;
  return {
    role,
    state: role ? "ready" : error ? "error" : row?.data ? "stale" : "missing",
    error: error.slice(0, 300),
    hasDescription,
    canGenerate,
    queued,
    auto: canGenerate && !error && !queued && aiParsing,
  };
}

/**
 * The job page asks for the digest. A current one answers at once without an AI
 * call; otherwise the worker builds it and the live update shows it. Throws NotFoundError, or ValidationError when
 * there is nothing to summarise or no AI right now (neither is stored).
 */
export async function requestDigest(ctx: Ctx, jobId: number): Promise<{ notice: string }> {
  const ad = await requestedAd(ctx, jobId);
  if (currentDigest((await results(ctx.db, jobId)).digest, ad)?.role) return { notice: SUMMARISED };
  await requestStep(ctx, jobId, "digest");
  return { notice: "" };
}
