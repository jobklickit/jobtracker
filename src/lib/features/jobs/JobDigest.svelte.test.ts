// "Das Wichtigste" and "Über <Firma>": with automatic AI the
// page starts them once, without stealing focus or touching other drafts; only an explicit click retries a failure; the AI's text is escaped; new page data (the live update) brings the result.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, render } from "../../ui/test/render.ts";
import type { CompanySection } from "../../server/features/analysis/company.ts";
import type { DigestSection } from "../../server/features/analysis/digest.ts";
import { deferred, fakeFetch, server, settle } from "./fake-actions.ts";
import CompanyBrief from "./CompanyBrief.svelte";
import JobDigest from "./JobDigest.svelte";

vi.mock("$app/forms", async () => (await import("./fake-actions.ts")).forms);
vi.mock("$app/navigation", async () => (await import("./fake-actions.ts")).navigation);

const digest = (overrides: Partial<DigestSection> = {}): DigestSection => ({
  role: "",
  state: "missing",
  error: "",
  hasDescription: true,
  canGenerate: true,
  queued: false,
  auto: false,
  ...overrides,
});

const brief = (overrides: Partial<CompanySection> = {}): CompanySection => ({
  about: "",
  facts: [],
  contact: null,
  error: "",
  hasDescription: true,
  canGenerate: true,
  queued: false,
  auto: false,
  ...overrides,
});

function draft() {
  const letter = document.createElement("textarea");
  letter.id = "letter-draft";
  letter.value = "Unsaved application";
  document.body.append(letter);
  return letter;
}

let digestProps: { jobId: number; digest: DigestSection; archived: boolean };

function mountDigest(data = digest(), archived = false) {
  const state = $state({ jobId: 42, digest: data, archived });
  digestProps = state;
  render(JobDigest, digestProps);
  return draft();
}

let briefProps: { jobId: number; company: string; brief: CompanySection };

function mountBrief(data = brief()) {
  const state = $state({ jobId: 42, company: "Acme", brief: data });
  briefProps = state;
  render(CompanyBrief, briefProps);
}

beforeEach(() => {
  server.reset();
  vi.stubGlobal("fetch", fakeFetch);
});

describe("Das Wichtigste", () => {
  it("with automatic AI starts once, without stealing focus, and shows the result the page brings", async () => {
    const pending = deferred();
    server.respond = () => pending.promise;
    const letter = mountDigest(digest({ auto: true }));
    letter.focus();
    await settle();
    expect(server.requests).toEqual([{ action: "digest", fields: {} }]);
    expect(find("[role=status]").textContent).toContain("Wird zusammengefasst");
    pending.resolve({ type: "success", status: 200, data: { op: "digest", notice: "" } });
    await settle();
    // The load ran again: queued now, then the live update brings the summary.
    digestProps.digest = digest({ queued: true });
    flushSync();
    expect(find("[role=status]").textContent).toContain("Wird zusammengefasst");
    digestProps.digest = digest({ role: "Auto summary.", state: "ready", canGenerate: false });
    flushSync();
    await settle();
    expect(find(".glance-text").textContent).toBe("Auto summary.");
    expect(server.requests).toHaveLength(1);
    expect(document.activeElement).toBe(letter);
    expect(letter.value).toBe("Unsaved application");
    expect(document.querySelector(".ai-tag")).not.toBeNull();
    expect(document.querySelector("button")).toBeNull(); // no manual (re)generate button
  });

  it("says that an archived job is not summarised, and asks for nothing", async () => {
    mountDigest(digest({ canGenerate: false }), true);
    await settle();
    expect(find(".notes").textContent).toContain("Archivierte Bewerbungen werden nicht zusammengefasst.");
    expect(server.requests).toHaveLength(0);
  });

  it("one bullet per sentence", () => {
    mountDigest(digest({ role: "Du entwickelst Software. Dabei prüfst du Risiken! Ok.", state: "ready" }));
    expect(all(".glance-text li").map((item) => item.textContent)).toEqual([
      "Du entwickelst Software.",
      "Dabei prüfst du Risiken!",
      "Ok.",
    ]);
  });

  it("without automatic AI nothing is requested and no button is offered", async () => {
    mountDigest();
    await settle();
    expect(server.requests).toHaveLength(0);
    expect(document.querySelector("button")).toBeNull();
    expect(find<HTMLAnchorElement>("a").getAttribute("href")).toBe("/settings");
    expect(document.body.textContent).toContain("wenn die automatische Auswertung");
  });

  it("a failed automatic attempt is shown and never retried; a stored failure shows without a request", async () => {
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Kontingent aufgebraucht"] } },
    });
    mountDigest(digest({ auto: true }));
    await settle();
    expect(find("[role=alert]").textContent).toContain("Kontingent aufgebraucht");
    digestProps.digest = digest({ auto: true });
    flushSync();
    await settle();
    expect(server.requests).toHaveLength(1);
    const retry = find('.card-head button[aria-label="Zusammenfassung erneut erstellen"]');
    expect(retry.textContent?.trim()).toBe("");
    expect(retry.querySelector("svg")).not.toBeNull();
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsaved application");

    document.body.replaceChildren();
    server.reset();
    mountDigest(digest({ state: "error", error: "Earlier provider failure" }));
    expect(find("[role=alert]").textContent).toBe("Earlier provider failure");
    expect(document.body.textContent).not.toContain("wenn die automatische Auswertung");
    expect(server.requests).toHaveLength(0);
    find<HTMLButtonElement>("button").click();
    await settle();
    expect(server.requests).toEqual([{ action: "digest", fields: {} }]);
  });

  it("escapes the summary; stale, unavailable and missing sources say so", () => {
    mountDigest(digest({ role: "<img src=x onerror=alert(1)>", state: "ready", canGenerate: false }));
    expect(find(".glance-text").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(all("img")).toHaveLength(0);
    digestProps.digest = digest({ state: "stale" });
    flushSync();
    expect(document.body.textContent).toContain("Die gespeicherte Zusammenfassung ist veraltet.");
    digestProps.digest = digest({ canGenerate: false });
    flushSync();
    expect(document.body.textContent).toContain("einen eigenen API-Key eintragen");
    digestProps.digest = digest({ canGenerate: false, hasDescription: false });
    flushSync();
    expect(document.querySelector("h2")).toBeNull();
    expect(server.requests).toHaveLength(0);
  });
});

describe("Über <Firma>", () => {
  it("shows nothing until there is something; with automatic AI starts once and shows the brief", async () => {
    mountBrief();
    expect(document.querySelector("#firma")).toBeNull();
    document.body.replaceChildren();

    const pending = deferred();
    server.respond = () => pending.promise;
    mountBrief(brief({ auto: true }));
    await settle();
    expect(server.requests).toEqual([{ action: "company", fields: {} }]);
    expect(find("#firma [role=status]").textContent).toBe("Wird zusammengefasst …");
    pending.resolve({ type: "success", status: 200, data: { op: "company", notice: "" } });
    await settle();
    briefProps.brief = brief({
      about: "Acme baut <b>Roboter</b>.",
      facts: ["Robotik", "Robotik"],
      contact: { name: "Miriam Keller", role: "Recruiting" },
      canGenerate: false,
    });
    flushSync();
    expect(find("#company-title").textContent).toBe("Über Acme");
    expect(find(".about").textContent).toBe("Acme baut <b>Roboter</b>.");
    expect(all(".facts li").map((item) => item.textContent)).toEqual(["Robotik", "Robotik"]);
    expect(document.querySelector("#firma .ai-tag")).not.toBeNull();
    expect(server.requests).toHaveLength(1);
  });

  it("a failure shows and is not retried", async () => {
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Gerade ist keine KI verfügbar. Prüfe den KI-Zugang in den Einstellungen."] } },
    });
    mountBrief(brief({ auto: true }));
    await settle();
    expect(find("#firma [role=alert]").textContent).toContain("Gerade ist keine KI verfügbar");
    document.body.replaceChildren();
    server.reset();
    mountBrief(brief({ error: "Die Zusammenfassung ist fehlgeschlagen." }));
    await settle();
    expect(find("#firma [role=alert]").textContent).toBe("Die Zusammenfassung ist fehlgeschlagen.");
    expect(server.requests).toHaveLength(0);
    find<HTMLButtonElement>('#firma .card-head button[aria-label="Firmenprofil erneut erstellen"]').click();
    await settle();
    expect(server.requests).toEqual([{ action: "company", fields: {} }]);
  });
});
