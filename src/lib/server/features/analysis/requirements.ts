// Which inputs each matching result stands for:
// a result counts only while its fingerprint equals the one its inputs give today. Requirements stand for
// the ad's text; the fit for the requirement names and the applicant's material; the wish check for the wishes and the
// ad's text. A changed prompt bumps its version constant, which changes every fingerprint.
import { createHash } from "node:crypto";
import type { RequirementsData } from "../../db/schema/index.ts";
import { REQUIREMENTS_VERSION } from "../../ai/tasks/extract.ts";
import { plainText } from "./highlight.ts";
import { fingerprint } from "./fingerprint.ts";

/** Bumped when the fit's prompt or checks change. */
export const FIT_VERSION = 1;
/** Bumped when the wish check's prompt or checks change. */
export const WISHES_VERSION = 1;

/** Requirements the publisher listed in the page's JSON-LD (`model` empty), for this description. */
export function publisherFingerprint(description: string): string {
  return createHash("sha256")
    .update(`requirements:json-ld:${plainText(description)}`)
    .digest("hex");
}

/** Requirements the AI read, for this description. */
export function aiRequirementsFingerprint(description: string): string {
  return fingerprint("requirements", REQUIREMENTS_VERSION, plainText(description));
}

/** A stored requirements row as far as currency goes. */
export interface RequirementsRow {
  status: string;
  inputFingerprint: string;
  model: string;
  data: unknown;
}

/** The requirements that hold for today's description (publisher's or AI's), or null. A failed refresh keeps them. */
export function currentRequirements(row: RequirementsRow | undefined, description: string): RequirementsData | null {
  if (!row?.data || !(row.status === "ready" || row.status === "failed" || row.status === "pending")) return null;
  const expected = row.model ? aiRequirementsFingerprint(description) : publisherFingerprint(description);
  return row.inputFingerprint === expected ? (row.data as RequirementsData) : null;
}

/** Read by the AI's current extractor for today's description. */
export function aiCurrent(row: RequirementsRow | undefined, description: string): boolean {
  return Boolean(row?.model) && currentRequirements(row, description) !== null;
}

/** The fit stands for these requirement names and this material. */
export function fitFingerprint(requirements: string[], materialFingerprint: string): string {
  return fingerprint("fit", FIT_VERSION, ...requirements, "|", materialFingerprint);
}

/** The wish check stands for these wishes and this ad text. */
export function wishesFingerprint(wishesKey: string, description: string): string {
  return fingerprint("wishes", WISHES_VERSION, wishesKey, plainText(description));
}
