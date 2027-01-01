// The finder's pure rules against recorded vectors (tests/fixtures/finder.json). The agent mails' vectors are checked in finder-mails.test.ts.
import { readFileSync } from "node:fs";
import { describe as group, expect, it } from "vitest";
import { jobQueryPrompt } from "../src/lib/server/features/finder/job-query.ts";
import { excludedTerms, profileSkills, suggestionCheck } from "../src/lib/server/features/finder/match.ts";
import {
  agentChoice,
  chips,
  describe,
  fromJobdata,
  handOf,
  handOk,
  jobdataUrl,
  jobTags,
  refinedWish,
  toFilters,
  withHand,
  type FinderQuery,
} from "../src/lib/server/features/finder/rules.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- recorded JSON, shapes checked by the assertions
const vectors = JSON.parse(readFileSync(new URL("./fixtures/finder.json", import.meta.url), "utf8")) as any;
type Vector<I, O> = { input: I; output: O };

const CODES: Record<string, string> = {
  "flex.homeoffice": "Mit Homeoffice",
  "contract.working_student": "Werkstudentenvertrag",
  "extra.travel": "Reisetätigkeit",
};

group("search filters (recorded)", () => {
  it("turns the AI's query into the job database's filters", () => {
    for (const { input, codes, output } of vectors.to_filters as (Vector<FinderQuery, FinderQuery> & {
      codes: string[];
    })[])
      expect(toFilters(input, new Set(codes))).toEqual(output);
  });

  it("describes a search as the page's rows", () => {
    for (const { input, output } of vectors.describe) expect(describe(input, CODES)).toEqual(output);
  });

  it("marks hand-set chips and drops the radius a commute replaces", () => {
    for (const { query, hand, fit, output } of vectors.chips) expect(chips(query, CODES, hand, fit)).toEqual(output);
  });

  it("reads the hand-set filters, refusing what the page can't send", () => {
    for (const { input, output, error } of vectors.hand_of) {
      if (error) expect(handOf(input), JSON.stringify(input)).toBeNull();
      else expect(handOf(input), JSON.stringify(input)).toEqual(output);
    }
  });

  it("puts the hand-set filters on a search", () => {
    for (const { query, hand, city, output } of vectors.with_hand) expect(withHand(query, hand, city)).toEqual(output);
  });

  it("reads a search back from the job database's address", () => {
    for (const { input, output } of vectors.from_jobdata) expect(fromJobdata(input)).toEqual(output);
  });

  it("links a search to the job database's website", () => {
    for (const { input, output } of vectors.jobdata_url) expect(jobdataUrl("https://data.example", input)).toBe(output);
  });
});

group("hits (recorded)", () => {
  it("ignores zero salary placeholders and keeps real bounds", () => {
    const hit = { salary_min: "0.00", salary_max: 0, salary_currency: "EUR", salary_period: "month" };
    expect(jobTags(hit)).toEqual([]);
    expect(jobTags({ ...hit, salary_max: 5000 })).toEqual(["bis 5.000 € / Monat"]);
    expect(jobTags({ ...hit, salary_min: 4000 })).toEqual(["ab 4.000 € / Monat"]);
  });

  it("labels a hit's facts", () => {
    for (const { hit, output } of vectors.job_tags) expect(jobTags(hit), JSON.stringify(hit)).toEqual(output);
  });

  it("checks a hit against the hand-set filters again", () => {
    for (const { hit, hand, output } of vectors.hand_ok) expect(handOk(hit, hand)).toBe(output);
  });

  it("checks a suggestion against the profile", () => {
    for (const { profile, suggestion, output } of vectors.fit) {
      const check = suggestionCheck(
        {
          skills: profile.skills,
          wantedJobTypes: profile.wanted_job_types,
          wantedFields: profile.wanted_fields,
          excludedKeywords: profile.excluded_keywords,
        },
        { title: suggestion.title, snippet: suggestion.snippet, adText: suggestion.ad_text },
      );
      expect(check, `${profile.skills} / ${suggestion.title}`).toEqual(output);
    }
  });

  it("names what the agent and the search leave out", () => {
    for (const { excluded, extra, output } of vectors.excluded_terms)
      expect(excludedTerms({ excludedKeywords: excluded }, extra)).toEqual(output);
  });

  it("adds the user's refinements to the words", () => {
    for (const { wish, said, output } of vectors.refined_wish) expect(refinedWish(wish, said)).toBe(output);
  });
});

group("saved searches and the AI's prompt (recorded)", () => {
  it("reads a search agent's sheet", () => {
    for (const { data, record, output, error } of vectors.agent_settings) {
      const chosen = agentChoice(
        data,
        record && { minFit: record.min_fit, commute: record.commute, notify: record.notify, hand: record.hand },
      );
      if (error) expect(chosen, JSON.stringify(data)).toBeNull();
      else
        expect(chosen, JSON.stringify(data)).toEqual({
          minFit: output.min_fit,
          commute: output.commute,
          notify: output.notify,
          hand: output.hand,
        });
    }
  });

  it("asks the AI with the old prompt", () => {
    for (const { wish, material, attributes, prompt } of vectors.job_query_prompt)
      expect(jobQueryPrompt(wish, material, attributes)).toBe(prompt);
  });
});

it("reuses skill patterns across ads while preserving case and longest matches", () => {
  const profile = {
    skills: ["Go", "Go Team", "Java", "Java Script", "IT"],
    wantedJobTypes: ["Trainee"],
    wantedFields: ["Entwicklung"],
    excludedKeywords: ["Praktikum"],
  };
  const skills = profileSkills(profile.skills);
  const check = (title: string) => suggestionCheck(profile, { title, snippet: "Entwicklung", adText: "" }, skills);
  const first = check("Go Team mit JAVA SCRIPT und IT");
  expect(first.have).toEqual(["Go Team", "Java Script", "IT"]);
  expect(first.wishes).toEqual(["Entwicklung"]);
  expect(check("go it Java").have).toEqual(["Java"]);
  expect(check("Go Team mit JAVA SCRIPT und IT")).toEqual(first);
});
