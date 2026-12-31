// The ad card: the sanitised description, the sources with a failed fetch
// and its retry, and the "Anzeigentext einfügen" sheet that keeps drafts through errors, saves and new page data.
// The digest's marks come from the server; a term opens its explanation.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, press, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import type { JobPage } from "../../server/features/jobs/page.ts";
import { deferred, fakeFetch, input, jobFixture, server, settle, submit } from "./fake-actions.ts";
import JobContent from "./JobContent.svelte";

vi.mock("$app/forms", async () => (await import("./fake-actions.ts")).forms);
vi.mock("$app/navigation", async () => (await import("./fake-actions.ts")).navigation);

const captured = new Date("2026-10-31T09:00:00Z");

function failed(): JobPage {
  return jobFixture({
    import: { state: "failed", error: "Die Seite antwortet nicht." },
    listing: {
      status: "ready",
      error: "",
      description: "<p>Wir suchen <strong>dich</strong>.</p>",
      skills: [],
      terms: [],
      remoteType: "",
      employmentTypes: [],
      contractTerm: "",
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: "",
      parserVersion: 7,
      llmModel: "gpt-x",
      analysedAt: captured,
      source: { capturedAt: captured, title: "Engineer bei Acme", url: "https://www.example.com/ad" },
    },
    snapshots: [
      { id: 1, capturedAt: captured, title: "Engineer bei Acme", url: "https://www.example.com/ad", text: "Roh" },
    ],
  });
}

let props: { job: JobPage };

function mount(job = failed()) {
  const state = $state({ job });
  props = state;
  render(JobContent, props);
  const letter = document.createElement("textarea");
  letter.id = "letter-draft";
  letter.value = "Unsent document";
  document.body.append(letter);
}

function openSheet() {
  find<HTMLButtonElement>('#sources [aria-haspopup="dialog"]').click();
  flushSync();
}

beforeEach(() => {
  server.reset();
  vi.stubGlobal("fetch", fakeFetch);
});

describe("listing content", () => {
  it("compares the two latest captures without rendering ad markup", () => {
    const job = failed();
    job.snapshots.unshift({
      ...job.snapshots[0]!,
      id: 2,
      text: "<script>changed</script>",
      changes: ["Gehalt entfernt"],
    });
    mount(job);
    expect(find("#listing-changes del").textContent).toBe("Roh");
    expect(find("#listing-changes ins").textContent).toBe("<script>changed</script>");
    expect(find("#listing-changes").textContent).toContain("Gehalt entfernt");
    expect(all("#listing-changes script")).toHaveLength(0);
  });

  it("shows the stored ad, its source and the failed fetch, without asking anything", () => {
    mount();
    expect(server.requests).toHaveLength(0);
    expect(all("img, script")).toHaveLength(0);
    // A failed import opens the ad and its sources.
    expect(find<HTMLDetailsElement>("details#description").open).toBe(true);
    expect(find<HTMLDetailsElement>("details#sources").open).toBe(true);
    expect(find("#desc-text").innerHTML).toBe("<p>Wir suchen <strong>dich</strong>.</p>");
    expect(find<HTMLAnchorElement>(".original").textContent).toBe("Auf example.com öffnen");
    expect(find(".provenance").textContent).toMatch(/mit Parser v7 und LLM \(gpt-x\) aus\s+Engineer bei Acme am/);
    expect(find("#sources").textContent).toContain("Die Seite antwortet nicht.");
    expect(find("#sources pre").textContent).toBe("Roh");
  });

  it("uses no class name that ad blockers hide (EasyList: .ad-title, .ad-hint, .ad-body, …)", () => {
    mount();
    expect(find("#description summary").textContent).toContain("Originalanzeige");
    expect(all('[class^="ad-"], [class*=" ad-"]')).toHaveLength(0);
  });

  it("is collapsed once a description is there and the fetch worked", () => {
    mount({ ...failed(), import: { state: "complete", error: "" } });
    expect(find<HTMLDetailsElement>("details#description").open).toBe(false);
    expect(find<HTMLDetailsElement>("details#sources").open).toBe(false);
  });

  it("retries a failed fetch once per click", async () => {
    mount();
    const pending = deferred();
    server.respond = () => pending.promise;
    submit("#sources form");
    submit("#sources form");
    await settle();
    expect(server.requests).toEqual([{ action: "retry", fields: {} }]);
    props.job = { ...props.job, import: { state: "pending", error: "" } };
    pending.resolve({ type: "success", status: 200, data: { notice: "Der Abruf wird erneut versucht." } });
    await settle();
    expect(find("#sources [role=status]").textContent).toContain("wird im Hintergrund geladen");
    expect(toasts.items.map((item) => item.text)).toEqual(["Der Abruf wird erneut versucht."]);
  });

  it("keeps the pasted text through a refusal and newer typing through a save", async () => {
    mount();
    openSheet();
    input("#listing-text", "Unsaved source");
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { text: ["Schon zu viele Fassungen dieser Anzeige gespeichert."] } },
    });
    submit("#listing-source");
    await settle();
    expect(find("#listing-source").textContent).toContain("Schon zu viele Fassungen");
    expect(find<HTMLTextAreaElement>("#listing-text").value).toBe("Unsaved source");
    const pending = deferred();
    server.respond = () => pending.promise;
    submit("#listing-source");
    await settle();
    expect(find("#description").textContent).toContain("Wird gespeichert …");
    input("#listing-text", "Kept typing");
    pending.resolve({ type: "success", status: 200, data: { notice: "Anzeigentext gespeichert." } });
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "capture", fields: { text: "Unsaved source" } });
    expect(find<HTMLTextAreaElement>("#listing-text").value).toBe("Kept typing");
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsent document");
  });

  it("closes the sheet once its text is taken", async () => {
    mount();
    openSheet();
    input("#listing-text", "Wir suchen dich.");
    submit("#listing-source");
    await settle();
    expect(document.querySelector("#listing-source")).toBeNull();
    expect(server.invalidations).toBe(1);
  });

  it("keeps an open draft, its element and focus when new page data arrives, and guards leaving", async () => {
    mount();
    openSheet();
    input("#listing-text", "Keep my source draft");
    const textarea = find<HTMLTextAreaElement>("#listing-text");
    textarea.focus();
    props.job = { ...props.job, import: { state: "complete", error: "" } };
    flushSync();
    expect(find("#listing-text")).toBe(textarea);
    expect(textarea.value).toBe("Keep my source draft");
    expect(find<HTMLDetailsElement>("details#description").open).toBe(true);
    expect(document.activeElement).toBe(textarea);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it("says when nothing was captured", () => {
    mount(jobFixture());
    expect(find("#description").textContent).toContain("Noch kein Anzeigentext gespeichert.");
    expect(find("#sources").textContent).toContain("Keine Seiten erfasst.");
  });

  it("explains a marked term without asking anything; Escape closes it and returns focus", async () => {
    const base = failed();
    mount({
      ...base,
      listing: {
        ...base.listing!,
        description:
          '<h2>Rolle</h2><p>Baue <button type="button" class="term" data-term="0">Python</button> Tools.</p>' +
          '<p><span class="key">bis 30.11.</span> <mark class="skill">Python</mark></p>',
        skills: ["Python"],
        terms: [{ term: "Python", meaning: "Eine Programmiersprache", inRole: "Du baust Werkzeuge" }],
      },
    });
    expect(find("#description").textContent).toContain("Grün markiert: was zu deinem Profil passt.");
    const button = find<HTMLButtonElement>("#desc-text .term");
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    flushSync();
    expect(find("[role=dialog]").getAttribute("aria-label")).toBe("Python");
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    flushSync();
    expect(document.querySelector("[role=dialog]")).toBeNull();

    button.click();
    flushSync();
    await settle();
    const dialog = find("[role=dialog]");
    expect(dialog.textContent).toContain("Eine Programmiersprache");
    expect(dialog.textContent).toContain("Du baust Werkzeuge");
    expect(document.activeElement).toBe(dialog);
    // A pinned explanation stays while the pointer moves on.
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    flushSync();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    press(dialog, "Escape");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(button);

    button.click();
    flushSync();
    document.body.click();
    flushSync();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(server.requests).toHaveLength(0);
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsent document");
  });

  it("without skills found, no hint", () => {
    mount();
    expect(find("#description").textContent).not.toContain("Grün markiert");
  });
});
