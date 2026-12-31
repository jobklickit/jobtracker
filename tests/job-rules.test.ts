import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  berlinToday,
  reached,
  reopen,
  setApplicationDate,
  statusChange,
  step,
  withdraw,
  type StatusFields,
} from "../src/lib/server/features/jobs/rules.ts";
import { normalizeUrl, urlAliases } from "../src/lib/server/features/jobs/urls.ts";
import { checkCount, limit } from "../src/lib/server/limits.ts";

const vectors = JSON.parse(readFileSync(new URL("./fixtures/canonical-urls.json", import.meta.url), "utf8")) as {
  cases: { url: string; canonical: string; aliases: string[] }[];
};

const TODAY = "2026-12-10";
const fresh: StatusFields = {
  status: "NEW",
  applicationDate: null,
  interviewDate: null,
  offerDate: null,
  closedDate: null,
  closedFrom: "",
  withdrawn: false,
  offerAcceptedDate: null,
};

describe("canonical URLs", () => {
  it.each(vectors.cases)("normalises $url like the old parser", ({ url, canonical, aliases }) => {
    expect(normalizeUrl(url)).toBe(canonical);
    expect(urlAliases(url)).toEqual(aliases);
  });
});

describe("status rules", () => {
  it("stamps the dates the steps need, keeping existing ones", () => {
    expect(statusChange(fresh, "APPLIED", TODAY)).toEqual({ status: "APPLIED", applicationDate: TODAY });
    expect(statusChange(fresh, "INTERVIEW", TODAY)).toEqual({
      status: "INTERVIEW",
      applicationDate: TODAY,
      interviewDate: TODAY,
    });
    expect(statusChange({ ...fresh, status: "INTERVIEW", applicationDate: "2026-01-01" }, "OFFER", TODAY)).toEqual({
      status: "OFFER",
      offerDate: TODAY,
    });
    expect(statusChange(null, "APPLIED", TODAY)).toEqual({ status: "APPLIED", applicationDate: TODAY });
    expect(statusChange(fresh, "NEW", TODAY)).toEqual({ status: "NEW" });
  });

  it("closes from a pipeline step and clears closing on reopen", () => {
    const applied = { ...fresh, status: "APPLIED" as const, applicationDate: "2026-11-01" };
    const closed = { ...applied, ...statusChange(applied, "REJECTED", TODAY) };
    expect(closed).toMatchObject({ status: "REJECTED", closedFrom: "APPLIED", closedDate: TODAY });
    expect(reached(closed)).toBe(1);
    expect(step(closed.status)).toBe(-1);
    expect(reopen(closed, TODAY)).toEqual({ status: "APPLIED", closedDate: null, closedFrom: "", withdrawn: false });
    expect(withdraw(applied, TODAY)).toMatchObject({ status: "REJECTED", withdrawn: true, closedFrom: "APPLIED" });
  });

  it("falls back to the last dated milestone when closed_from is missing", () => {
    expect(reached({ ...fresh, status: "REJECTED", applicationDate: "2026-01-01", interviewDate: "2026-02-01" })).toBe(
      2,
    );
    expect(reached({ ...fresh, status: "REJECTED" })).toBe(0);
  });

  it("drops an accepted offer when leaving OFFER", () => {
    const offer = { ...fresh, status: "OFFER" as const, applicationDate: "x", offerDate: "y", offerAcceptedDate: "z" };
    expect(statusChange(offer, "INTERVIEW", TODAY)).toMatchObject({ offerAcceptedDate: null, interviewDate: TODAY });
  });

  it("moves a NEW job to APPLIED when it gets an application date", () => {
    expect(setApplicationDate(fresh, "2026-12-01", TODAY)).toEqual({
      status: "APPLIED",
      applicationDate: "2026-12-01",
    });
    expect(setApplicationDate({ ...fresh, status: "INTERVIEW" }, null, TODAY)).toEqual({ applicationDate: null });
  });

  it("uses the Berlin date", () => {
    expect(berlinToday(new Date("2026-12-10T23:30:00Z"))).toBe("2026-12-11");
  });
});

describe("limits", () => {
  afterEach(() => {
    delete process.env.LIMIT_CONTACTS_PER_JOB;
  });

  it("reads overrides and reports the old message", () => {
    expect(limit("CONTACTS_PER_JOB")).toBe(30);
    process.env.LIMIT_CONTACTS_PER_JOB = "2";
    expect(() => checkCount(2, "CONTACTS_PER_JOB", "Kontakte")).toThrow("Höchstens 2 Kontakte. Lösche zuerst ältere.");
    expect(() => checkCount(1, "CONTACTS_PER_JOB", "Kontakte")).not.toThrow();
  });
});
