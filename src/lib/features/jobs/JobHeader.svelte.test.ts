// The job header, the status rail and the tags: facts and avatar, the
// heart, "Angaben bearbeiten" with errors and drafts, the rail's steps and actions, the offer, the tags, escaping and
// the ⋯ menu. The page's actions are faked (fake-actions.ts); a save that succeeds hands the new job in as props,
// as the page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { all, find, render } from "../../ui/test/render.ts";
import type { JobPage } from "../../server/features/jobs/page.ts";
import { deferred, fakeFetch, input, jobFixture, press, server, settle, submit } from "./fake-actions.ts";
import { JobForm } from "./job-form.svelte.ts";
import JobHeader from "./JobHeader.svelte";
import JobStepper from "./JobStepper.svelte";
import JobTags from "./JobTags.svelte";

vi.mock("$app/forms", async () => (await import("./fake-actions.ts")).forms);
vi.mock("$app/navigation", async () => (await import("./fake-actions.ts")).navigation);

const button = (label: string, root: ParentNode = document) =>
  all<HTMLButtonElement>("button", root).find((item) => item.textContent?.trim() === label);

let props: { job: JobPage; form: JobForm };

function mountAll(job = jobFixture()) {
  const state = $state({ job, form: new JobForm() });
  props = state;
  render(JobHeader, props);
  render(JobStepper, props);
  render(JobTags, props);
  // An unrelated draft elsewhere on the page (a letter) must never be touched.
  const draft = document.createElement("textarea");
  draft.id = "letter-draft";
  draft.value = "Unrelated draft";
  document.body.append(draft);
}

/** The server applies the posted change and the page's load hands the new job down. */
function applying(change: (fields: Record<string, string>, action: string) => Partial<JobPage>) {
  server.respond = ({ action, fields }) => {
    props.job = { ...props.job, ...change(fields, action) };
    return { type: "success", status: 200, data: { op: action, notice: "Gespeichert" } };
  };
}

beforeEach(() => {
  server.reset();
  vi.stubGlobal("fetch", fakeFetch);
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

describe("job header", () => {
  it("does not link to local files from imported jobs", () => {
    mountAll(jobFixture({ url: "file:///tmp/role.html" }));
    expect(document.querySelector(".job-open")).toBeNull();
  });

  it("shows the company with fact pills, initials and the ad link", () => {
    mountAll(jobFixture({ position: null, listing: null }));
    expect(find(".job-meta").textContent).toMatch(/Acme[\s\S]*Berlin/);
    expect(find(".avatar").textContent).toBe("AC");
    const place = find<HTMLAnchorElement>(".job-meta a");
    expect(place.href).toBe("https://www.google.com/maps/search/?api=1&query=Acme%2C+Berlin");
    expect(place.rel).toBe("noopener noreferrer");
    expect(find<HTMLAnchorElement>(".job-open").href).toBe("https://example.com/role");
  });

  it("toggles the heart and takes it back when the save fails", async () => {
    mountAll();
    const heart = find<HTMLButtonElement>(".fav");
    expect(heart.getAttribute("aria-pressed")).toBe("false");
    press(heart);
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "interest", fields: { interest: "3" } });
    expect(heart.getAttribute("aria-pressed")).toBe("true");
    server.respond = () => ({ type: "error", status: 500, error: new Error("down") });
    press(heart);
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "interest", fields: { interest: "" } });
    expect(heart.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.textContent).toContain("Favorit nicht gespeichert. Bitte erneut versuchen.");
  });

  it("saves the details in place, once, keeping other editors and the shown title until saved", async () => {
    mountAll();
    find<HTMLButtonElement>("#edit-job").click();
    flushSync();
    input("#job-title", "New title");
    input("#job-url", "https://example.com/changed");
    const pending = deferred();
    server.respond = () => pending.promise;
    submit("#job-edit");
    submit("#job-edit");
    await settle();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      action: "details",
      fields: { title: "New title", url: "https://example.com/changed", company: "Acme", work_mode: "" },
    });
    expect(server.requests[0]!.fields).not.toHaveProperty("application_date");
    expect(find("h1").textContent).toBe("Engineer");
    props.job = { ...props.job, title: "New title", url: "https://example.com/changed" };
    pending.resolve({ type: "success", status: 200, data: { notice: "Gespeichert" } });
    await settle();
    expect(find("h1").textContent).toBe("New title");
    expect(document.querySelector("#job-edit")).toBeNull();
    expect(find<HTMLAnchorElement>(".job-open").href).toBe("https://example.com/changed");
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unrelated draft");
    expect(server.invalidations).toBe(1);
  });

  it("keeps inputs and the saved header after a refused save, and guards leaving", async () => {
    mountAll();
    find<HTMLButtonElement>("#edit-job").click();
    flushSync();
    input("#job-title", "Kept title draft");
    input("#job-url", "https://example.com/duplicate");
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { url: ["Dieser Link gehört bereits zu einer anderen gespeicherten Bewerbung."] } },
    });
    submit("#job-edit");
    await settle();
    expect(find("#job-edit").textContent).toContain("Dieser Link gehört bereits");
    expect(find<HTMLInputElement>("#job-title").value).toBe("Kept title draft");
    expect(find("h1").textContent).toBe("Engineer");
    expect(find("#job-url").getAttribute("aria-invalid")).toBe("true");
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it("keeps the sheet open with newer text typed while saving", async () => {
    mountAll();
    find<HTMLButtonElement>("#edit-job").click();
    flushSync();
    input("#job-title", "Submitted title");
    const pending = deferred();
    server.respond = () => pending.promise;
    submit("#job-edit");
    await settle();
    input("#job-title", "Newer unsaved title");
    props.job = { ...props.job, title: "Submitted title" };
    pending.resolve({ type: "success", status: 200, data: { notice: "Gespeichert" } });
    await settle();
    expect(find("h1").textContent).toBe("Submitted title");
    expect(document.querySelector("#job-edit")).not.toBeNull();
    expect(find<HTMLInputElement>("#job-title").value).toBe("Newer unsaved title");
  });

  it("saves work mode and application date with the details; archive keeps drafts", async () => {
    mountAll();
    find<HTMLButtonElement>("#edit-job").click();
    flushSync();
    input("#job-work-mode", "hybrid");
    input("#job-application-date", "2026-10-12");
    applying((fields) => ({ workMode: fields.work_mode, applicationDate: fields.application_date ?? null }));
    submit("#job-edit");
    await settle();
    expect(server.requests[0]!.fields).toMatchObject({ work_mode: "hybrid", application_date: "2026-10-12" });
    applying((_, action) => ({ archived: action === "archive" }));
    press(button("Archivieren")!);
    await settle();
    expect(server.requests.at(-1)!.action).toBe("archive");
    expect(button("Wiederherstellen")).toBeDefined();
    expect(find(".job-meta").textContent).toContain("Archiviert");
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unrelated draft");
  });

  it("keeps captured text escaped", () => {
    mountAll(jobFixture({ title: "<img src=x onerror=alert(1)>", tags: ["<script>bad()</script>"] }));
    expect(all("img, script")).toHaveLength(0);
    expect(find("h1").textContent).toContain("<img");
    expect(find(".tags").textContent).toContain("<script>");
  });

  it("offers a withdrawal in ⋯ only while the job is open, and asks before deleting", async () => {
    mountAll(jobFixture({ status: "APPLIED", reached: 1, step: 1 }));
    const menu = find(".action-menu-panel");
    expect(button("Duplizieren", menu)).toBeUndefined();
    applying(() => ({ status: "REJECTED", closed: true, withdrawn: true, closedDate: "2026-12-06", step: -1 }));
    press(button("Ich habe zurückgezogen", menu)!);
    await settle();
    expect(server.requests).toEqual([{ action: "withdraw", fields: {} }]);
    expect(button("Ich habe zurückgezogen", menu)).toBeUndefined();
    window.confirm = () => false;
    press(button("Löschen", menu)!);
    await settle();
    expect(server.requests).toHaveLength(1);
    let asked = "";
    window.confirm = (question) => ((asked = String(question)), true);
    server.respond = () => ({ type: "redirect", status: 303, location: "/" });
    press(button("Löschen", menu)!);
    await settle();
    expect(asked).toBe(
      "„Acme“ endgültig löschen? Notizen, Dokumente und Aufgaben dazu werden mit gelöscht. Archivieren behält alles.",
    );
    expect(server.requests.at(-1)!.action).toBe("delete");
  });
});

describe("status rail", () => {
  const PIPELINE = ["NEW", "APPLIED", "INTERVIEW", "OFFER"] as const;

  it("moves on, closes and reopens through the shared header form without replacing editors", async () => {
    mountAll();
    find<HTMLButtonElement>("#edit-job").click();
    flushSync();
    const editor = find("#job-title");
    applying((fields, action) => {
      const closing = fields.status === "REJECTED";
      const status = action === "reopen" ? PIPELINE[props.job.reached]! : (fields.status as JobPage["status"]);
      return {
        status,
        closed: closing,
        reached: closing || action === "reopen" ? props.job.reached : PIPELINE.indexOf(status as never),
        closedDate: closing ? "2026-12-06" : null,
        applicationDate: "2026-10-31",
      };
    });
    press(all<HTMLButtonElement>(".stepper .step")[1]!);
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "status", fields: { status: "APPLIED" } });
    expect(find<HTMLInputElement>("#job-application-date").value).toBe("2026-10-31");
    expect(button("Als „Gespräch“ markieren", find(".stepper .acts"))).toBeDefined();
    press(button("Absage erhalten", find(".stepper .acts"))!);
    await settle();
    expect(server.requests.at(-1)!.fields).toEqual({ status: "REJECTED" });
    expect(find(".stepper").classList.contains("closed")).toBe(true);
    expect(all('[aria-current="step"]')).toHaveLength(0);
    expect(find(".closed-pill").textContent).toBe("Absage am 6. Dezember");
    // Steps of a closed job do nothing.
    press(all<HTMLButtonElement>(".stepper .step")[2]!);
    await settle();
    expect(server.requests.at(-1)!.fields).toEqual({ status: "REJECTED" });
    press(button("Rückgängig", find(".stepper .acts"))!);
    await settle();
    expect(server.requests.at(-1)!.action).toBe("reopen");
    expect(find('[aria-current="step"] .label').textContent).toBe("Beworben");
    expect(find("#job-title")).toBe(editor);
  });

  it("does nothing on the current step and sends one save at a time", async () => {
    mountAll();
    press(all<HTMLButtonElement>(".stepper .step")[0]!);
    await settle();
    expect(server.requests).toHaveLength(0);
    const pending = deferred();
    server.respond = () => pending.promise;
    press(all<HTMLButtonElement>(".stepper .step")[2]!);
    await settle();
    expect(find(".stepper").getAttribute("aria-busy")).toBe("true");
    press(all<HTMLButtonElement>(".stepper .step")[3]!);
    await settle();
    expect(server.requests).toHaveLength(1);
    pending.resolve({ type: "success", status: 200, data: { notice: "Gespeichert" } });
    await settle();
    expect(find(".stepper").getAttribute("aria-busy")).toBe("false");
  });

  it("accepts or declines an offer, and acceptance can be undone", async () => {
    mountAll(jobFixture({ status: "OFFER", reached: 3, step: 3 }));
    applying((_, action) => ({
      offerAcceptedDate: action === "acceptOffer" ? "2026-12-06" : null,
      ...(action === "withdraw"
        ? { status: "REJECTED", closed: true, withdrawn: true, closedDate: "2026-12-06", step: -1 }
        : {}),
    }));
    const acts = () => find(".stepper .acts");
    // Each step shows the day it was reached; later steps are "noch offen".
    expect(all(".stepper .sub")[0]!.textContent).toBe("am 1. Oktober");
    press(button("Angebot annehmen", acts())!);
    await settle();
    expect(find(".accepted-pill").textContent).toContain("Angebot angenommen");
    expect(server.requests.at(-1)!.action).toBe("acceptOffer");
    press(button("Rückgängig", acts())!);
    await settle();
    expect(server.requests.at(-1)!.action).toBe("unacceptOffer");
    press(button("Ablehnen", acts())!);
    await settle();
    expect(server.requests.at(-1)!.action).toBe("withdraw");
    expect(find(".closed-pill").textContent).toBe("Zurückgezogen am 6. Dezember");
  });

  it("shows the server's message under the rail", async () => {
    mountAll(jobFixture({ status: "INTERVIEW", reached: 2, step: 2 }));
    server.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { __all__: ["Es liegt kein Angebot vor."] } },
    });
    press(button("Als „Angebot“ markieren", find(".stepper .acts"))!);
    await settle();
    expect(find(".stepper [role=alert]").textContent).toContain("Es liegt kein Angebot vor.");
  });
});

describe("tags", () => {
  it("+ opens a field, Enter saves without the leading #, × removes, repeats are not sent", async () => {
    mountAll(jobFixture({ knownTags: ["Remote", "Traumjob"] }));
    applying((fields) => ({
      tags: fields.add_tag
        ? [...props.job.tags, fields.add_tag]
        : props.job.tags.filter((tag) => tag !== fields.remove_tag),
    }));
    expect(all(".tag-chip")).toHaveLength(1);
    find<HTMLButtonElement>(".tag-add").click();
    flushSync();
    expect(all<HTMLOptionElement>("#job-known-tags option").map((option) => option.value)).toEqual([
      "Remote",
      "Traumjob",
    ]);
    input(".tag-new input", "#Another tag");
    submit(".tag-new");
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "tags", fields: { add_tag: "Another tag" } });
    expect(all(".tag-chip")).toHaveLength(2);
    // A tag the job already has (any spelling) is not sent again.
    find<HTMLButtonElement>(".tag-add").click();
    flushSync();
    input(".tag-new input", "favorit");
    submit(".tag-new");
    await settle();
    expect(server.requests).toHaveLength(1);
    press(find<HTMLButtonElement>('[aria-label="Tag Favorit entfernen"]'));
    await settle();
    expect(server.requests.at(-1)).toEqual({ action: "tags", fields: { remove_tag: "Favorit" } });
    expect(all(".tag-chip")).toHaveLength(1);
  });
});
