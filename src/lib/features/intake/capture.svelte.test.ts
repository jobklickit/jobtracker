// Stelle hinzufügen. `enhance`
// is replaced by a fake that records what each form would post (action and fields) and answers with a chosen
// action result, so the steps are tested as the browser submits them.
import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult, SubmitFunction } from "$app/forms";
import { EXTENSION_URL } from "../../copy/links.ts";
import type { CaptureStep } from "../../schemas/intake.ts";
import { all, find, render } from "../../ui/test/render.ts";
import Capture from "./Capture.svelte";
import type { CaptureResult } from "./draft.svelte.ts";

const harness = vi.hoisted(() => ({
  requests: [] as { action: string; fields: Record<string, string> }[],
  respond: (_action: string): ActionResult => ({
    type: "error",
    status: 503,
    error: { message: "Unavailable", status: 503 },
  }),
  hold: null as Promise<void> | null,
  applied: [] as ActionResult[],
}));

vi.mock("$app/forms", () => ({
  enhance(form: HTMLFormElement, submit: SubmitFunction) {
    const listener = async (event: SubmitEvent) => {
      event.preventDefault();
      // happy-dom names the form itself as the submitter of requestSubmit(); a browser names none.
      const submitter = event.submitter instanceof HTMLButtonElement ? event.submitter : null;
      const action = new URL(
        submitter?.getAttribute("formaction") ?? form.getAttribute("action") ?? "",
        "http://app.test/jobs/new",
      );
      const formData = new FormData(form, submitter);
      let cancelled = false;
      const callback = await submit({
        action,
        formData,
        formElement: form,
        submitter,
        controller: new AbortController(),
        cancel: () => (cancelled = true),
      });
      if (cancelled) return;
      harness.requests.push({ action: action.search, fields: Object.fromEntries(formData) as Record<string, string> });
      if (harness.hold) await harness.hold;
      const result = harness.respond(action.search);
      await callback?.({ action, formData, formElement: form, result, update: async () => {} });
    };
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
  applyAction: async (result: ActionResult) => void harness.applied.push(result),
}));

beforeEach(() => {
  harness.requests = [];
  harness.applied = [];
  harness.hold = null;
  harness.respond = () => ({ type: "error", status: 503, error: { message: "Unavailable", status: 503 } });
});

// SvelteKit 3 results carry the address the page shows afterwards.
const ok = (data: Record<string, unknown>): ActionResult => ({
  type: "success",
  status: 200,
  data,
  location: "/jobs/new",
});
const failure = (data: Record<string, unknown>): ActionResult => ({
  type: "failure",
  status: 400,
  data,
  location: "/jobs/new",
});

const settle = async () => {
  for (let round = 0; round < 5; round += 1) await Promise.resolve();
  flushSync();
};

function mountCapture(initial: { url?: string; step?: CaptureStep; shortcut?: boolean; form?: CaptureResult } = {}) {
  const steps: CaptureStep[] = [];
  const props = $state({
    url: initial.url ?? "",
    step: initial.step ?? ("link" as CaptureStep),
    shortcut: initial.shortcut ?? false,
    form: initial.form ?? null,
    onstep: (step: CaptureStep) => {
      steps.push(step);
      props.step = step;
    },
  });
  render(Capture, props);
  return { props, steps };
}

function button(text: string): HTMLButtonElement {
  const match = all<HTMLButtonElement>("button").find((item) => item.textContent?.trim().startsWith(text));
  if (!match) throw new Error(`No button "${text}"`);
  return match;
}

async function click(text: string) {
  button(text).click();
  await settle();
}

function type(selector: string, value: string) {
  const field = find<HTMLInputElement | HTMLTextAreaElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

/** Picks a file in the file tab's input, as the browser does. */
function choose(name: string) {
  const input = find<HTMLInputElement>("#capture-file");
  const list = new FileList() as FileList & File[];
  list.push(new File(["https://example.com/job"], name, { type: "text/plain" }));
  input.files = list;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  flushSync();
}

const value = (selector: string) => find<HTMLInputElement>(selector).value;

const STRUCTURED = { "@type": "JobPosting", title: "Original", hiringOrganization: { name: "Acme" } };
const PREVIEW = {
  title: "From source",
  company: "Acme",
  location: "Tübingen",
  remoteType: "remote",
  text: "Original text",
  structuredData: STRUCTURED,
};

describe("Stelle hinzufügen", () => {
  it("four tabs; ?step=form opens Von Hand; switching tabs asks the page to keep the tab", async () => {
    const { steps } = mountCapture({ step: "form" });
    expect(all("[role=tab]").map((tab) => tab.textContent)).toEqual([
      "Link",
      "Text einfügen",
      "Von Hand",
      "Mehrere aus Datei",
    ]);
    expect(find("[role=tab][aria-selected=true]").textContent).toBe("Von Hand");
    expect(find("#capture-title")).toBeTruthy();
    await click("Text einfügen");
    expect(steps).toEqual(["text"]);
    expect(find("#capture-text").tagName).toBe("TEXTAREA");
    expect(find("[role=tabpanel]").getAttribute("aria-labelledby")).toBe("art-tab-text");
    await click("Link");
    expect(steps).toEqual(["text", "link"]);
    expect(find("#capture-url")).toBeTruthy();
    expect(harness.requests).toEqual([]);
    expect(find<HTMLAnchorElement>(".hint a").href).toBe(EXTENSION_URL);
    expect(find<HTMLAnchorElement>(".extension a").href).toBe(EXTENSION_URL);
    expect(find(".extension").textContent).toMatch("Rechtsklick auf die Anzeige");
    expect(find(".side").textContent).toMatch("app.jobklick.it/");
    expect(document.querySelector("#capture-file")).toBeNull();
    await click("Mehrere aus Datei");
    expect(steps).toEqual(["text", "link", "file"]);
    expect(find("#capture-file")).toBeTruthy();
  });

  it("Übernehmen stays active and asks for a link instead of posting an empty one", async () => {
    mountCapture();
    expect(button("Übernehmen").disabled).toBe(false);
    expect(button("Nur Link speichern").disabled).toBe(true);
    await click("Übernehmen");
    expect(find(".errorlist").textContent).toMatch("Link zur Anzeige");
    expect(find("#capture-url").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement?.id).toBe("capture-url");
    expect(harness.requests).toEqual([]);
  });

  it("a draft the server sent back keeps its fields and structured data on Von Hand", async () => {
    mountCapture({
      step: "form",
      form: {
        errors: { __all__: ["Höchstens 500 gespeicherte Stellen. Lösche zuerst ältere."] },
        values: {
          url: "",
          title: "Bound draft",
          company: "Acme",
          text: "Original source text",
          structured_data: JSON.stringify(STRUCTURED),
          status: "NEW",
        },
      },
    });
    expect(value("#capture-title")).toBe("Bound draft");
    expect(find("[role=alert]").textContent).toMatch("Höchstens 500");
    expect(find(".form-grid").textContent).toMatch("Der Text der geladenen Anzeige wird mitgespeichert.");
    expect(harness.requests).toEqual([]);
    await click("Bewerbung anlegen");
    expect(find("[role=alert]").textContent).toMatch("Das hat nicht geklappt");
    const [request] = harness.requests;
    expect(request!.action).toBe("?/save&step=form");
    expect(JSON.parse(request!.fields.structured_data!)).toEqual(STRUCTURED);
    expect(request!.fields.text).toBe("Original source text");
  });

  it("drafts survive tab switches and each tab posts only its own fields", async () => {
    mountCapture({ step: "form" });
    type("#capture-title", "Engineer");
    type("#capture-company", "Acme");
    await click("Text einfügen");
    type("#capture-text", "Pasted listing");
    await click("Von Hand");
    expect(value("#capture-title")).toBe("Engineer");
    expect(document.querySelector("#capture-status")).toBeNull();
    await click("Bewerbung anlegen");
    expect(find("[role=alert]")).toBeTruthy();
    expect(harness.requests[0]!.fields).toEqual({
      status: "NEW",
      text: "",
      structured_data: "",
      title: "Engineer",
      company: "Acme",
      location: "",
      url: "",
    });
    expect(value("#capture-title")).toBe("Engineer");
    expect(find<HTMLInputElement>("#capture-company").disabled).toBe(false);
    await click("Text einfügen");
    expect(value("#capture-text")).toBe("Pasted listing");
    await click("Auslesen und anlegen");
    const second = harness.requests[1]!;
    expect(second.action).toBe("?/save&step=text");
    expect(Object.keys(second.fields).sort()).toEqual(["status", "text", "url"]);
    expect(second.fields.text).toBe("Pasted listing");
  });

  it("Übernehmen previews; the card saves with status, note and the original structured data", async () => {
    harness.respond = (action) =>
      action === "?/preview"
        ? ok({ url: "https://example.com/job", preview: PREVIEW })
        : { type: "error", status: 503, error: { message: "Unavailable", status: 503 } };
    const { steps } = mountCapture({ url: "https://example.com/job" });
    expect(value("#capture-url")).toBe("https://example.com/job");
    expect(harness.requests).toEqual([]);
    await click("Übernehmen");
    expect(harness.requests).toEqual([
      { action: "?/preview", fields: { url: "https://example.com/job", status: "NEW" } },
    ]);
    expect(find(".loaded").textContent).toMatch("Anzeige geladen");
    expect(find(".result-title").textContent).toBe("From source");
    expect(find(".result-meta").textContent).toBe("Acme, Tübingen, Remote");
    expect(find(".avatar").textContent).toBe("AC");
    const choices = all<HTMLLabelElement>(".status-choice label");
    expect(choices.map((choice) => choice.textContent)).toEqual(["Gemerkt", "Beworben", "Gespräch"]);
    expect(find<HTMLInputElement>(".status-choice input[value=NEW]").checked).toBe(true);
    find<HTMLInputElement>(".status-choice input[value=APPLIED]").click();
    flushSync();
    expect(choices[1]!.classList.contains("checked")).toBe(true);
    type("#capture-note", "Über die Messe");
    await click("Bewerbung anlegen");
    expect(find("[role=alert]")).toBeTruthy();
    const saved = harness.requests[1]!;
    expect(saved.action).toBe("?/save");
    expect(JSON.parse(saved.fields.structured_data!)).toEqual(STRUCTURED);
    expect(saved.fields).toMatchObject({
      url: "https://example.com/job",
      title: "From source",
      company: "Acme",
      location: "Tübingen",
      text: "Original text",
      note: "Über die Messe",
      status: "APPLIED",
    });
    expect(saved.fields).not.toHaveProperty("remote_type");
    expect(saved.fields).not.toHaveProperty("remoteType");
    await click("Angaben korrigieren");
    expect(steps).toEqual(["form"]);
    expect(value("#capture-title")).toBe("From source");
    expect(value("#capture-company")).toBe("Acme");
  });

  it("a failed second preview drops the first listing's text and data", async () => {
    harness.respond = () => ok({ url: "https://example.com/a", preview: PREVIEW });
    mountCapture({ url: "https://example.com/a" });
    await click("Übernehmen");
    expect(find(".result")).toBeTruthy();
    type("#capture-url", "https://example.com/b");
    expect(document.querySelector(".result")).toBeNull();
    harness.respond = (action) =>
      action === "?/preview"
        ? failure({ errors: { url: ["Abruf blockiert"] }, values: {}, preview: null })
        : { type: "error", status: 503, error: { message: "Unavailable", status: 503 } };
    await click("Übernehmen");
    expect(find(".notice").textContent).toMatch("Abruf blockiert");
    await click("Von Hand eintragen");
    await click("Bewerbung anlegen");
    expect(harness.requests[2]!.fields).toMatchObject({ url: "https://example.com/b", text: "", structured_data: "" });
  });

  it("Nur Link speichern saves the link alone, via the shortcut source", async () => {
    mountCapture({ url: "https://example.com/job", shortcut: true });
    await click("Nur Link speichern");
    expect(harness.requests).toEqual([
      { action: "?/save", fields: { url: "https://example.com/job", status: "NEW", via: "shortcut" } },
    ]);
  });

  it("a failed preview stays on Link with the URL and offers Text and Von Hand", async () => {
    harness.respond = (action) =>
      action === "?/preview"
        ? failure({ errors: { url: ["Abruf blockiert"] }, values: {}, preview: null })
        : failure({ errors: { text: ["Bitte prüfen"] }, values: {} });
    const { steps } = mountCapture({ url: "https://example.com/job", shortcut: true });
    await click("Übernehmen");
    expect(find(".notice").getAttribute("role")).toBe("alert");
    expect(find(".notice").textContent).toMatch("Die Anzeige konnte nicht ausgelesen werden.");
    expect(find(".notice").textContent).toMatch("Abruf blockiert");
    expect(value("#capture-url")).toBe("https://example.com/job");
    expect(document.querySelector(".result")).toBeNull();
    find<HTMLButtonElement>(".notice button").click();
    await settle();
    expect(steps).toEqual(["text"]);
    expect(value("#capture-url")).toBe("https://example.com/job");
    type("#capture-text", "Pasted source");
    await click("Auslesen und anlegen");
    expect(find(".errorlist").textContent).toMatch("Bitte prüfen");
    expect(value("#capture-text")).toBe("Pasted source");
    expect(harness.requests[1]!.fields).toMatchObject({ url: "https://example.com/job", via: "shortcut" });
  });

  it("a save opens the job page and blocks a second post meanwhile", async () => {
    let release = () => {};
    harness.hold = new Promise<void>((resolve) => (release = resolve));
    harness.respond = () => ({ type: "redirect", status: 303, location: "/jobs/7" });
    mountCapture({ step: "form" });
    type("#capture-title", "Engineer");
    type("#capture-company", "Acme");
    await click("Bewerbung anlegen");
    expect(find("[role=status]").textContent).toBe("Bewerbung wird gespeichert …");
    expect(find("[role=tabpanel]").getAttribute("aria-busy")).toBe("true");
    find<HTMLFormElement>(".form-grid").requestSubmit();
    await settle();
    expect(harness.requests).toHaveLength(1);
    release();
    await settle();
    expect(harness.applied).toEqual([{ type: "redirect", status: 303, location: "/jobs/7" }]);
  });

  it("without JavaScript the page shows what Übernehmen answered: the card, or why it failed", () => {
    mountCapture({ form: { url: "https://example.com/job", preview: PREVIEW } });
    expect(value("#capture-url")).toBe("https://example.com/job");
    expect(find(".result-title").textContent).toBe("From source");
    expect(find<HTMLInputElement>('.result input[name="text"]').value).toBe("Original text");
    document.body.innerHTML = "";
    mountCapture({
      form: { errors: { url: ["Abruf blockiert"] }, values: { url: "https://example.com/x" }, preview: null },
    });
    expect(value("#capture-url")).toBe("https://example.com/x");
    expect(find(".notice").textContent).toMatch("Abruf blockiert");
  });

  it("captured text stays text", async () => {
    harness.respond = () =>
      ok({ url: "https://example.com/job", preview: { ...PREVIEW, title: "<img src=x onerror=alert(1)>" } });
    mountCapture({ url: "https://example.com/job" });
    await click("Übernehmen");
    expect(document.querySelector(".result img")).toBeNull();
    expect(find(".result-title").textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("file import posts the file as multipart, prevents duplicate posts and keeps a refused file chosen", async () => {
    mountCapture({ step: "file" });
    const form = find<HTMLFormElement>(".file-form");
    expect([form.getAttribute("action"), form.getAttribute("enctype")]).toEqual([
      "?/file&step=file",
      "multipart/form-data",
    ]);
    const input = find<HTMLInputElement>("#capture-file");
    expect(input.accept).toBe(".csv,.docx,.json,.md,.odt,.pdf,.txt");
    expect(find(".drop").textContent).toMatch(
      "Eine Zeile pro Stelle: Link, Stelle, Firma, Ort, Status. Linkliste, Tabelle (CSV), JSON-Export, Notizen oder Anzeigen als PDF/Word. Höchstens 10 MB.",
    );
    const template = find<HTMLAnchorElement>("a.template[download]");
    expect(template.getAttribute("download")).toBe("jobklick-vorlage.csv");
    expect(decodeURIComponent(template.href.split(",")[1]!)).toBe("Link,Stelle,Firma,Ort,Status\n");

    choose("links.txt");
    expect(find(".drop-title").textContent).toBe("links.txt");

    let release = () => {};
    harness.hold = new Promise<void>((resolve) => (release = resolve));
    harness.respond = () => failure({ errors: { file: ["Datei konnte nicht gelesen werden"] }, values: {} });
    await click("Importieren");
    expect(find("[role=status]").textContent).toBe("Datei wird ausgewertet …");
    form.requestSubmit();
    await settle();
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.action).toBe("?/file&step=file");
    expect((harness.requests[0]!.fields.file as unknown as File).name).toBe("links.txt");
    release();
    await settle();
    expect(find(".errorlist").textContent).toMatch("Datei konnte nicht gelesen werden");
    expect(find<HTMLInputElement>("#capture-file").files?.[0]?.name).toBe("links.txt");
    expect(button("Importieren").disabled).toBe(false);
  });

  it("a file with jobs opens Start; one without says so on the tab, also without JavaScript", async () => {
    harness.respond = () => ({ type: "redirect", status: 303, location: "/" });
    mountCapture({ step: "file" });
    choose("liste.csv");
    await click("Importieren");
    expect(harness.applied).toEqual([{ type: "redirect", status: 303, location: "/" }]);
    // Busy until Start opens.
    expect(button("Importieren").disabled).toBe(true);
    document.body.innerHTML = "";
    mountCapture({ step: "file" });
    choose("liste.csv");
    harness.respond = () => ok({ imported: { created: 0, existing: 0, skipped: 2, ai: true } });
    await click("Importieren");
    expect(find(".file-form").textContent).toMatch("In der Datei wurden keine Stellen gefunden.");
    document.body.innerHTML = "";
    mountCapture({ step: "file", form: { imported: { created: 0, existing: 0, skipped: 0, ai: false } } });
    expect(find(".file-form").textContent).toMatch("In der Datei wurden keine Stellen gefunden.");
  });
});
