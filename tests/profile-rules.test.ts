// The profile's pure rules against vectors in tests/fixtures/profile-rules.json.
import { describe, expect, it } from "vitest";
import { mentionedTerms } from "../src/lib/server/features/finder/match.ts";
import {
  defaultGroup,
  duplicateSkills,
  fieldsFromSkills,
  mergeSkills,
  skillKey,
  uniqueTerms,
} from "../src/lib/server/features/profile/rules.ts";
import vectors from "./fixtures/profile-rules.json" with { type: "json" };

describe("profile rules match the old Python", () => {
  const skills: string[] = vectors.skills;

  it("puts each skill in the old default group", () => {
    expect(Object.fromEntries(skills.map((s) => [s, defaultGroup(s)]))).toEqual(vectors.default_group);
  });

  it("keys spelling variants alike and finds the same duplicates", () => {
    expect(Object.fromEntries(skills.map((s) => [s, skillKey(s)]))).toEqual(vectors.skill_key);
    expect(duplicateSkills(skills)).toEqual(vectors.duplicates);
  });

  it("merges like the old merge_skills", () => {
    for (const [skill, merged] of Object.entries(vectors.merge)) expect(mergeSkills(skills, skill)).toEqual(merged);
  });

  it("points skills to the same fields", () => {
    expect(fieldsFromSkills(skills)).toEqual(vectors.fields_from_skills);
    expect(fieldsFromSkills(skills, ["data science", "Design"])).toEqual(vectors.fields_from_skills_excluding);
  });

  it("keeps the same unique terms", () => {
    expect(uniqueTerms(skills)).toEqual(vectors.unique_terms);
  });
});

it("matches interests together with aliases, normalized phrases and whole-word boundaries", () => {
  const terms = ["Consulting", "Data Science", "Straße", "Java", "C++"];
  expect(mentionedTerms(terms, "Berater für DATA   SCIENCE, STRASSE, JavaScript und C++")).toEqual([
    "Consulting",
    "Data Science",
    "Straße",
    "C++",
  ]);
});
