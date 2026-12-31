// The Passung's labels and links: the
// server's queries return kinds; the words and the profile anchors are the page's.
import type { FitSource } from "../../server/features/analysis/material.ts";
import type { PreferenceHit } from "../../server/features/analysis/rules.ts";

/** Where the AI's evidence is, as the requirement's popover links it. */
export function sourceLink(source: FitSource): { kind: string; title: string; href: string; newTab: boolean } {
  switch (source.kind) {
    case "skills":
      return { kind: "Skills", title: "Bewerberprofil", href: "/profile#skills", newTab: false };
    case "cv":
      return { kind: "Lebenslauf", title: source.title, href: "/profile/cv", newTab: true };
    case "experience":
      return { kind: "Erfahrung", title: source.title, href: `/profile#experience-${source.id}`, newTab: false };
    case "education":
      return { kind: "Ausbildung", title: source.title, href: `/profile#education-${source.id}`, newTab: false };
  }
}

export const WISH_KINDS: Record<PreferenceHit["kind"], string> = { jobType: "Stellenart", field: "Bereich" };
