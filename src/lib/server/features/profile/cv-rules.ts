// Pure rules of the CV draft, shared by the
// reading task and the onboarding review.
import type { OnboardingCvData } from "../../db/schema/profile.ts";
import { limit } from "../../limits.ts";
import { uniqueTerms } from "../finder/match.ts";

/** "2023-04" or "2023" → "2023-04-01" / "2023-01-01"; anything else → null. */
export function month(value: unknown): string | null {
  const match = /^\s*(\d{4})(?:-(\d{1,2}))?\s*$/.exec(String(value ?? ""));
  if (!match) return null;
  const monthNumber = Number(match[2] ?? 1);
  if (monthNumber < 1 || monthNumber > 12) return null;
  return `${match[1]}-${String(monthNumber).padStart(2, "0")}-01`;
}

const CONTACT = ["email", "phone", "website", "street", "postal_code", "city", "country"] as const;
const ENTRY_KEYS = {
  experience: ["title", "company", "location", "start", "end", "description"],
  education: ["institution", "degree", "location", "start", "end", "description"],
} as const;

/** The draft as stored, whatever the model answered: strings ≤200, descriptions ≤TEXT, ≤CV_ENTRIES entries. */
export function boundedCv(data: Partial<Record<string, unknown>>): OnboardingCvData {
  const str = (value: unknown, max: number) =>
    (value === null || value === undefined ? "" : String(value)).slice(0, max);
  const clean: Record<string, unknown> = {};
  for (const key of ["first_name", "last_name", ...CONTACT]) clean[key] = str(data[key], 200);
  const skills = Array.isArray(data.skills) ? data.skills : [];
  clean.skills = uniqueTerms(
    skills.filter((skill): skill is string => typeof skill === "string").map((skill) => skill.slice(0, limit("SKILL"))),
  ).slice(0, limit("SKILLS"));
  for (const kind of ["experience", "education"] as const) {
    const items = Array.isArray(data[kind]) ? (data[kind] as unknown[]) : [];
    clean[kind] = items
      .slice(0, limit("CV_ENTRIES"))
      .filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item),
      )
      .map((item) =>
        Object.fromEntries(
          ENTRY_KEYS[kind].map((key) => [key, str(item[key], key === "description" ? limit("TEXT") : 200)]),
        ),
      );
  }
  return clean as OnboardingCvData;
}
