// Extraction and parsing against recorded vectors (tests/fixtures/listing-parse.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPage } from "../src/lib/server/features/jobs/extract.ts";
import { bounded, contractTerm, parse } from "../src/lib/server/features/jobs/parser.ts";

type Case = {
  name: string;
  html: string;
  error?: string;
  capture?: { source_url: string; page_title: string; text: string; structured_data: unknown[] | null };
  parsed?: {
    title: string;
    company: string;
    location: string;
    description: string;
    employment_type: string;
    remote_type: string;
    salary_min: number | null;
    salary_max: number | null;
    salary_currency: string;
    analysis_data: {
      source: string;
      description_source: string;
      date_posted: string | null;
      valid_through: string | null;
      contract_term: string;
      required_skills?: { name: string; category: string }[];
      optional_skills?: unknown[];
    };
  };
};

const vectors = JSON.parse(readFileSync(new URL("./fixtures/listing-parse.json", import.meta.url), "utf8")) as {
  cases: Case[];
  contract_terms: [string, string][];
};

describe("listing extraction and parsing", () => {
  it.each(vectors.cases)("$name matches the old code", ({ html, error, capture, parsed }) => {
    if (error) {
      expect(() => extractPage(html, "https://example.com/job")).toThrow(error);
      return;
    }
    const page = extractPage(html, "https://example.com/job");
    expect(page).toEqual({
      sourceUrl: capture!.source_url,
      pageTitle: capture!.page_title,
      text: capture!.text,
      structuredData: capture!.structured_data,
    });
    const result = parse(page.pageTitle, page.text, page.structuredData);
    const old = parsed!;
    expect(result).toEqual({
      title: old.title,
      company: old.company,
      location: old.location,
      description: old.description,
      employmentType: old.employment_type,
      remoteType: old.remote_type,
      salaryMin: old.salary_min,
      salaryMax: old.salary_max,
      salaryCurrency: old.salary_currency,
      source: old.analysis_data.source,
      descriptionSource: old.analysis_data.description_source,
      datePosted: old.analysis_data.date_posted,
      validThrough: old.analysis_data.valid_through,
      contractTerm: old.analysis_data.contract_term,
      requirements: old.analysis_data.required_skills
        ? { required: old.analysis_data.required_skills, optional: [] }
        : null,
    });
  });

  it.each(vectors.contract_terms)("contract term of %j is %j", (text, expected) => {
    expect(contractTerm(text)).toBe(expected);
  });

  // Kinderspital Zürich (stellen.kispi-jobs.ch, 2026-12): grouped amounts, currency in a list.
  it.each([
    ["98'000", "108'000", ["CHF"], 98000, 108000, "CHF"],
    ["98’000", "1’200’000", "CHF", 98000, 1200000, "CHF"],
    ["1'2", 108000, ["EUR", "CHF"], null, 108000, ""],
  ])("reads a Swiss salary %j–%j %j", (minValue, maxValue, currency, salaryMin, salaryMax, salaryCurrency) => {
    const baseSalary = { currency, value: { minValue, maxValue, unitText: ["YEAR"] } };
    expect(parse("", "", { "@type": "JobPosting", title: "Fellow", baseSalary })).toMatchObject({
      salaryMin,
      salaryMax,
      salaryCurrency,
    });
  });

  it("bounds the stored fields to plain text within the column sizes", () => {
    const result = bounded(parse("", "", { "@type": "JobPosting", title: `<b>${"x".repeat(600)}</b>` }));
    expect(result.title).toBe("x".repeat(500));
  });
});
