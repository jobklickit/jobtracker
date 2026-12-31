// What the Gespräch tab shows from the Passung:
// the Spickzettel's strongest evidences and open gaps, and "Beleg aus deinem Profil:" under a likely
// question the AI tied to a requirement. Pure functions over the job page's `passung`; nothing is read twice.
import type { Passung } from "../../server/features/analysis/passung.ts";
import { sourceLink } from "../analysis/labels.ts";

/** Python's `str.casefold()`, as far as German text needs it (as the analysis rules compare). */
const casefold = (value: string) => value.toLowerCase().replaceAll("ß", "ss");

export interface Evidence {
  /** The requirement. */
  name: string;
  /** The quote from the profile, or the matching skills; may be empty in the Spickzettel. */
  evidence: string;
  /** Where the quote is from ("Bewerberprofil", the CV entry's title …), or "". */
  source: string;
}

type Groups = Passung["groups"];

/** The Spickzettel's strongest evidences: covered required points, those the AI backed with a quote first. */
export function strongestEvidence(groups: Groups, limit = 3): Evidence[] {
  const covered = groups
    .filter((group) => !group.inline)
    .flatMap((group) => group.skills)
    .filter((skill) => skill.have && !skill.optional);
  const quoted = (skill: (typeof covered)[number]) => Boolean(skill.ai?.evidence);
  return [...covered.filter(quoted), ...covered.filter((skill) => !quoted(skill))].slice(0, limit).map((skill) => ({
    name: skill.name,
    evidence: skill.ai?.evidence ?? "",
    source: skill.ai && skill.source ? sourceLink(skill.source).title : "",
  }));
}

/** The required points the profile does not show (at most six). */
export function openGaps(fit: Passung["fit"]): string[] {
  return (fit?.missing ?? []).slice(0, 6);
}

/** "Beleg aus deinem Profil:" for the requirement a question is about; null when the profile does not back it. */
export function evidenceFor(groups: Groups, requirement: string): Evidence | null {
  if (!requirement) return null;
  const key = casefold(requirement);
  for (const group of groups)
    for (const skill of group.skills) {
      if (casefold(skill.name) !== key || !(skill.have || skill.partial)) continue;
      const evidence = (skill.ai?.evidence || skill.matched.join(", ")).trim();
      if (!evidence) continue;
      const source = skill.source ? sourceLink(skill.source).title : skill.matched.length ? "Skills" : "";
      return { name: skill.name, evidence: evidence.slice(0, 300), source };
    }
  return null;
}
