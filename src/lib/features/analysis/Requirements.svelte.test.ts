// "Passt die Stelle zu dir?" and the Details card's Passung row: the
// requirements in state order, "Erfülle ich" with one write at a time that keeps the row open and the focus where it
// was, failures at the requirement, the AI's evidence escaped with its source linked, the listing's states, popovers
// that close on a click elsewhere or Escape.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Passung, PassungRequirement } from "../../server/features/analysis/passung.ts";
import { all, find, press, render } from "../../ui/test/render.ts";
import { deferred, fakeFetch, jobFixture, server, settle } from "../jobs/fake-actions.ts";
import FitRow from "./FitRow.svelte";
import Requirements from "./Requirements.svelte";

vi.mock("$app/forms", async () => (await import("../jobs/fake-actions.ts")).forms);
vi.mock("$app/navigation", async () => (await import("../jobs/fake-actions.ts")).navigation);

const skill = (name: string, overrides: Partial<PassungRequirement> = {}): PassungRequirement => ({
  name,
  optional: false,
  have: false,
  matched: [],
  ai: null,
  partial: false,
  source: null,
  ...overrides,
});

function passung(overrides: Partial<Passung> = {}): Passung {
  return {
    groups: [
      {
        category: "tools",
        inline: false,
        skills: [
          skill("SQL"),
          skill("Python", { have: true, matched: ["Python"] }),
          skill("Docker", { optional: true }),
          skill("dbt", {
            partial: true,
            ai: { status: "teilweise", source: "cv", evidence: "<script>unsafe()</script>", note: "Ähnliches" },
            source: { kind: "cv", title: "lebenslauf.pdf" },
          }),
        ],
      },
    ],
    fit: { level: "maybe", total: 3, have: ["Python"], partial: ["dbt"], missing: ["SQL"] },
    preferences: { matched: [], unmentioned: [], excluded: [], total: 0 },
    fitState: "fresh",
    wishesState: "missing",
    errors: [],
    hasProfileSkills: true,
    queued: false,
    llmUnavailable: "",
    ...overrides,
  };
}

const job = (overrides: Parameters<typeof jobFixture>[0] = {}) => {
  const page = jobFixture({ listing: null, ...overrides });
  return { ...page, listing: page.listing ? { description: page.listing.description } : null };
};

function mount(data = passung(), jobData = job()) {
  const props = $state({ passung: data, job: jobData });
  render(Requirements, props);
  const draft = document.createElement("textarea");
  draft.id = "letter-draft";
  draft.value = "Unsaved cover letter";
  document.body.append(draft);
  return { props, draft };
}

const requirement = (name: string) => find<HTMLDetailsElement>(`details[data-requirement="${name}"]`);

function open(name: string) {
  const details = requirement(name);
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  flushSync();
  return details;
}

beforeEach(() => {
  server.reset();
  vi.stubGlobal("fetch", fakeFetch);
});

describe("Requirements", () => {
  it("lists the requirements Erfüllt, Teilweise, Nicht belegt, Optional with the verdict", () => {
    mount();
    expect(all(".req-name").map((node) => node.textContent)).toEqual(["Python", "dbt", "SQL", "Docker"]);
    expect(all(".req-state").map((node) => node.textContent)).toEqual([
      "Erfüllt",
      "Teilweise",
      "Nicht belegt",
      "Optional",
    ]);
    expect(requirement("dbt").querySelector(".req-check.part")).not.toBeNull();
    expect(find(".fit-line").textContent?.trim()).toBe("Könnte passen");
    expect(find(".fit-count").textContent?.trim()).toBe(
      "Pflichtanforderungen · 1 von 3 erfüllt, 1 teilweise, 1 im Profil nicht belegt.",
    );
    expect(find(".optional-count").textContent?.trim()).toBe(
      "Wunschqualifikationen · 0 von 1 erfüllt, 0 teilweise, 1 im Profil nicht belegt.",
    );
    expect(find(".ai-tag")).toBeTruthy();
    // Nothing to confirm on a requirement already met.
    expect(requirement("Python").querySelector(".req-add button")).toBeNull();
  });

  it("confirms once, keeps the row open and the focus on it, and reloads the page's data", async () => {
    const { draft } = mount();
    const details = open("SQL");
    const summary = details.querySelector("summary")!;
    const button = details.querySelector<HTMLButtonElement>(".req-add button")!;
    const pending = deferred();
    server.respond = () => pending.promise;
    button.focus();
    button.click();
    button.click();
    flushSync();
    expect(server.requests).toEqual([{ action: "confirm", fields: { name: "SQL" } }]);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("Speichern …");

    pending.resolve({
      type: "success",
      status: 200,
      data: { op: "confirm", notice: "„SQL“ zu deinen Skills hinzugefügt" },
    });
    await settle();
    flushSync();
    expect(server.invalidations).toBe(1);
    expect(requirement("SQL")).toBe(details);
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(summary);
    expect(find("[role=status]").textContent).toContain("zu deinen Skills hinzugefügt");
    expect(draft.value).toBe("Unsaved cover letter");
  });

  it("shows a refusal at the requirement and lets it be tried again", async () => {
    mount();
    const details = open("SQL");
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { name: ["Zu lang oder zu viele Skills, bitte im Profil kürzer eintragen."] } },
    });
    details.querySelector<HTMLButtonElement>(".req-add button")!.click();
    await settle();
    flushSync();
    expect(details.querySelector("[role=alert]")!.textContent).toMatch(/zu viele Skills/);
    expect(details.querySelector<HTMLButtonElement>(".req-add button")!.disabled).toBe(false);
    expect(details.open).toBe(true);
    expect(server.invalidations).toBe(0);
  });

  it("escapes the AI's evidence and links its source", () => {
    mount();
    open("dbt");
    const pop = requirement("dbt").querySelector(".pop")!;
    expect(pop.textContent?.replace(/\s+/g, " ")).toContain("Teilweise belegt: Ähnliches");
    expect(pop.textContent).toContain("„<script>unsafe()</script>“");
    expect(all("script", pop)).toHaveLength(0);
    const link = find<HTMLAnchorElement>("a[href='/profile/cv']", pop);
    expect(link.textContent).toBe("Lebenslauf, lebenslauf.pdf");
    expect([link.target, link.rel]).toEqual(["_blank", "noopener"]);
  });

  it("closes an open requirement on a click elsewhere or Escape", () => {
    const { draft } = mount();
    open("SQL");
    open("Docker");
    requirement("Docker").querySelector<HTMLElement>(".pop")!.click();
    flushSync();
    expect([requirement("SQL").open, requirement("Docker").open]).toEqual([false, true]);
    draft.click();
    flushSync();
    expect(requirement("Docker").open).toBe(false);

    const details = open("SQL");
    details.querySelector("summary")!.focus();
    press(details.querySelector("summary")!, "Escape");
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(details.querySelector("summary"));
  });

  it("only retries a failed match on request", async () => {
    const snapshots = [{ id: 1, title: "Job", capturedAt: new Date(), text: "Ad", url: "" }];
    mount(passung({ errors: ["Abgleich fehlgeschlagen."] }), job({ snapshots }));
    expect(server.requests).toHaveLength(0);
    const retry = find<HTMLButtonElement>('.fit-card button[aria-label="Abgleich erneut starten"]');
    expect(retry.textContent?.trim()).toBe("");
    expect(document.querySelector(".fit-card .ai-tag")).toBeNull();
    retry.click();
    await settle();
    expect(server.requests).toEqual([{ action: "match", fields: {} }]);
  });

  it("puts the retry icon beside Suchwünsche when requirements are missing", () => {
    const snapshots = [{ id: 1, title: "Job", capturedAt: new Date(), text: "Ad", url: "" }];
    const preferences = { matched: [], unmentioned: [], excluded: [], total: 4 };
    mount(passung({ fit: null, groups: [], preferences, wishesState: "error" }), job({ snapshots }));
    expect(find(".fit-card h2").textContent).toBe("Suchwünsche");
    expect(find(".fit-card button").getAttribute("title")).toBe("Abgleich erneut starten");
  });

  it("says what runs and what failed", () => {
    const { props } = mount(passung({ queued: true, fitState: "stale" }));
    expect(find("[role=status]").textContent).toContain("Wird abgeglichen …");
    expect(document.body.textContent).toContain("Bisher direkte Treffer in deinem Profil.");
    props.passung = passung({
      fitState: "error",
      errors: ["Der Abgleich ist fehlgeschlagen. Bitte versuche es erneut."],
    });
    flushSync();
    expect(find("[role=alert]").textContent).toContain("Der Abgleich ist fehlgeschlagen.");
    expect(document.body.textContent).not.toContain("Der letzte Abgleich war unvollständig.");
  });

  it("shows the wishes the ad mentions, the ring for them until requirements are known", () => {
    mount(
      passung({
        groups: [],
        fit: null,
        wishesState: "fresh",
        preferences: {
          matched: [{ kind: "field", term: "Informatik", evidence: "Software Engineering" }],
          unmentioned: [{ kind: "jobType", term: "Praktikum" }],
          excluded: ["Consulting"],
          total: 2,
        },
      }),
    );
    expect(find(".fit-line").textContent?.trim()).toBe("Suchwünsche");
    expect(find(".fit-count").textContent).toContain("1 in der Anzeige erwähnt, auch umschrieben.");
    const rows = all("#search-match li");
    expect(rows.map((row) => row.title)).toEqual([
      "Ausschluss: steht im Stellentitel",
      "Laut Anzeige: „Software Engineering“",
      "Stellenart, in der Anzeige nicht erwähnt",
    ]);
  });

  it("explains an empty section by the listing's state", () => {
    const empty = passung({ groups: [], fit: null, fitState: "missing" });
    const { props } = mount(empty, job({ processing: true }));
    expect(find(".progress-step").textContent).toBe("Anzeige wird gleich geladen …");
    props.job = job({ import: { state: "failed", error: "Login required" } });
    flushSync();
    expect(find("[role=alert]").textContent).toMatch(/Login required/);
    props.job = { ...job(), listing: { description: "" } };
    flushSync();
    expect(document.body.textContent).toContain("Von Hand angelegt.");
    props.job = { ...job(), listing: { description: "<p>Ad</p>" } };
    props.passung = { ...empty, llmUnavailable: "Gerade ist keine KI verfügbar." };
    flushSync();
    expect(document.body.textContent).toContain("Noch keine Anforderungen erkannt. Gerade ist keine KI verfügbar.");
  });
});

describe("FitRow", () => {
  it("counts the required points and opens the Passung", () => {
    const opened: string[] = [];
    render(FitRow, {
      fit: { level: "maybe", total: 8, have: ["a", "b"], partial: ["c"], missing: [] },
      onopen: () => opened.push("passung"),
    });
    const button = find<HTMLButtonElement>(".fit-link");
    expect(button.textContent).toBe("2 von 8 Anforderungen");
    expect(button.title).toBe(
      "2 der 8 geforderten Punkte der Anzeige sind in deinem Profil belegt, 1 weitere teilweise. Wünschenswertes zählt nicht mit.",
    );
    button.click();
    expect(opened).toEqual(["passung"]);
  });

  it("shows nothing without requirements", () => {
    const { target } = render(FitRow, { fit: null, onopen: () => {} });
    expect(target.textContent?.trim()).toBe("");
  });
});
