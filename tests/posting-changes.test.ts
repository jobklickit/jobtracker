import { expect, it } from "vitest";
import { postingChanges } from "../src/lib/server/features/jobs/posting-changes.ts";
import { captureHash } from "../src/lib/server/features/jobs/snapshots.ts";
import { textChanges } from "../src/lib/ui/text-changes.ts";

const ad = {
  "@type": "JobPosting",
  title: "Engineer",
  identifier: "A",
  description: "<p>Build tools</p>",
  validThrough: "2027-01-01",
  baseSalary: 50000,
};

it("ignores spacing, key order, timestamps and different requisitions", () => {
  expect(captureHash("A\nB", { a: 1, b: 2 })).toBe(captureHash("A  B", { b: 2, a: 1 }));
  expect(postingChanges(ad, { ...ad, description: "Build   tools", datePosted: "2026-10-10" })).toEqual([]);
  expect(postingChanges(ad, { ...ad, identifier: "B", description: "Another position" })).toEqual([]);
  expect(postingChanges(null, ad)).toEqual([]);
});
it("compares changed terms and repeated lines", () => {
  expect(
    postingChanges([ad], [{ ...ad, validThrough: "2027-02-01", baseSalary: null, jobLocationType: "TELECOMMUTE" }]),
  ).toEqual(["Bewerbungsfrist · 2027-01-01 → 2027-02-01", "Gehalt entfernt", "Arbeitsmodell hinzugefügt"]);
  expect(textChanges("A\nA\nB", "A\nC\nB")).toEqual({ removed: ["A"], added: ["C"], reordered: false });
});
