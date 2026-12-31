// The Notizen page: list, filters, search, create, the link
// offer, pin, the job picker and the edit sheet. The form actions are faked (fake-actions.ts); a successful write
// "reloads" by replacing the `notes` prop, as the page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteCard, NoteJob } from "#lib/server/features/notes/queries.ts";
import { all, find, press, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, leaving, submit, type, until } from "./fake-actions.ts";
import NotesPage from "./NotesPage.svelte";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({
  invalidateAll: async () => actions.refresh(),
  goto: async () => {},
}));

const note = (id: number, fields: Partial<NoteCard> = {}): NoteCard => ({
  id,
  kind: "note",
  title: "",
  text: `Notiz ${id}`,
  pinned: false,
  createdAt: new Date(`2026-12-0${id}T10:00:00Z`),
  isInterview: false,
  job: null,
  ...fields,
});
const job = { id: 5, company: "Acme", title: "Data Scientist" };
const jobs: NoteJob[] = [job];

let props: { notes: NoteCard[]; jobs: NoteJob[]; today: string };

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

function mount(notes: NoteCard[], choices: NoteJob[] = jobs) {
  const state = $state({ notes, jobs: choices, today: "2026-12-03" });
  props = state;
  render(NotesPage, props);
}

/** Replaces note `id` in the props, like a reload after its save. */
const reload = (id: number, fields: Partial<NoteCard>) => () =>
  (props.notes = props.notes.map((n) => (n.id === id ? { ...n, ...fields } : n)));

const sample = () => [
  note(1, { title: "Alt, angeheftet", text: "#Interview", pinned: true, job }),
  note(2, { kind: "link", text: "Startup\nhttps://example.com/team/" }),
  note(3, { text: "Frau M.\nRecruiting" }),
];
const titles = () => all(".note-card .note-title").map((el) => el.textContent?.trim());
const chip = (label: string) => all(".filters button").find((b) => b.textContent?.trim().startsWith(label))!;
const card = (text: string) => all(".note-card").find((el) => el.textContent?.includes(text))!;
const search = () => find<HTMLInputElement>('input[aria-label="Notizen durchsuchen"]');

describe("Notizen page", () => {
  it("pinned first, then newest; first line is the title; links and jobs", () => {
    // The load orders them; the page keeps that order.
    mount([sample()[0]!, sample()[2]!, sample()[1]!]);
    expect(titles()).toEqual(["Alt, angeheftet", "Frau M.", "Startup"]);
    expect(find(".note-card.pinned .note-pin").getAttribute("aria-pressed")).toBe("true");
    expect(find(".note-card.pinned .note-pin").getAttribute("aria-label")).toBe("Nicht mehr anheften");
    expect(find(".note-card:not(.pinned) .note-pin").getAttribute("aria-label")).toBe("Oben anheften");
    expect(find(".note-link").getAttribute("href")).toBe("https://example.com/team/");
    expect(find(".note-link").textContent?.trim()).toBe("example.com/team");
    expect(find(".note-link").getAttribute("rel")).toBe("noopener");
    expect(find(".note-job").getAttribute("href")).toBe("/jobs/5");
    expect(find(".note-job").textContent).toBe("Acme");
    expect(all(".note-assign")).toHaveLength(2);
    expect(find(".note-tag").textContent).toBe("#Interview");
    expect(all(".filters button").map((b) => b.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Alle 3",
      "Angeheftet 1",
      "Mit Bewerbung 1",
      "Ohne Zuordnung 2",
      "Links 1",
    ]);
    expect(find("time").textContent).toBe("vor 2 Tagen");
    expect(document.body.textContent).not.toContain("·");
  });

  it("filters and search", () => {
    mount(sample());
    chip("Links").click();
    flushSync();
    expect(chip("Links").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Alle").getAttribute("aria-pressed")).toBe("false");
    expect(titles()).toEqual(["Startup"]);
    chip("Angeheftet").click();
    flushSync();
    expect(titles()).toEqual(["Alt, angeheftet"]);
    chip("Mit Bewerbung").click();
    flushSync();
    expect(titles()).toEqual(["Alt, angeheftet"]);
    chip("Ohne Zuordnung").click();
    flushSync();
    expect(titles()).toEqual(["Startup", "Frau M."]);
    chip("Alle").click();
    type(search(), "#interview");
    expect(titles()).toEqual(["Alt, angeheftet"]);
    type(search(), "acme");
    expect(titles()).toEqual(["Alt, angeheftet"]);
    type(search(), "nichts dergleichen");
    expect(find(".notes-empty").textContent).toBe("Hier ist noch nichts.");
  });

  it("#tags show as chips, not in the text; URLs and C# stay", () => {
    mount([
      note(1, {
        title: "#Interview Vorbereitung",
        text: "Fragen sammeln #Interview\n#Tipps\nC# und https://x.de/a#teil",
      }),
    ]);
    expect(find(".note-title").textContent?.trim()).toBe("Vorbereitung");
    expect(find(".note-body").textContent).toBe("Fragen sammeln\nC# und https://x.de/a#teil");
    expect(all(".note-tag").map((el) => el.textContent)).toEqual(["#Interview", "#Tipps"]);
  });

  it("create; a link offers an application; a failure keeps the text and the key", async () => {
    mount([]);
    expect(find(".notes-empty").textContent).toMatch(/Noch keine Notizen/);
    expect(document.activeElement).toBe(find("#neue-notiz"));
    // Speichern is greyed out until something is typed; Ctrl+Enter on an empty note posts nothing.
    const save = find<HTMLButtonElement>("form.capture button[type=submit]");
    expect(save.disabled).toBe(true);
    press(find("#neue-notiz"), "Enter", { ctrlKey: true });
    expect(actions.posted).toHaveLength(0);
    expect(find("[role=alert]").textContent).toMatch("Schreib zuerst etwas in die Notiz.");
    expect(find("#neue-notiz").getAttribute("aria-invalid")).toBe("true");
    type(find("#neue-notiz"), "x");
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(save.disabled).toBe(false);
    type(find("#neue-notiz"), "Gesehen: https://example.com/job/1. Bewerben?");
    expect(find(".link-offer a").getAttribute("href")).toBe("/jobs/new?url=https%3A%2F%2Fexample.com%2Fjob%2F1");
    expect(find(".link-offer .ai-tag")).toBeTruthy();
    type(find("#neue-notiz"), "Gehalt erfragen #Gehalt");
    expect(document.querySelector(".link-offer")).toBeNull();

    actions.respond = () => ({ type: "error", status: 503, error: { message: "Service Unavailable" } });
    submit(find("form.capture"));
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toMatch("Nicht gespeichert. Bitte erneut versuchen.");
    expect(find<HTMLTextAreaElement>("#neue-notiz").value).toBe("Gehalt erfragen #Gehalt");
    const key = actions.posted[0]!.fields.key;

    const created = note(4, { text: "Gehalt erfragen #Gehalt" });
    actions.respond = () => ({ type: "success", data: { op: "add", note: created, replayed: false } });
    actions.refresh = () => (props.notes = [created, ...props.notes]);
    submit(find("form.capture"));
    await until(() => all(".note-card").length === 1);
    expect(actions.posted[1]).toEqual({
      url: "/notizen?/add",
      action: "add",
      fields: { text: "Gehalt erfragen #Gehalt", key },
    });
    expect(find<HTMLTextAreaElement>("#neue-notiz").value).toBe("");
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Notiz gespeichert."]);
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("a new note the filter would hide resets the filter to Alle", async () => {
    mount(sample());
    chip("Angeheftet").click();
    flushSync();
    const created = note(4, { text: "Neu" });
    actions.respond = () => ({ type: "success", data: { op: "add", note: created } });
    actions.refresh = () => (props.notes = [created, ...props.notes]);
    type(find("#neue-notiz"), "Neu");
    submit(find("form.capture"));
    await until(() => chip("Alle").getAttribute("aria-pressed") === "true");
    expect(titles()).toContain("Neu");
  });

  it("pin from the card, then assign via the job picker", async () => {
    mount(sample());
    actions.refresh = reload(3, { pinned: true, createdAt: new Date("2026-12-04T10:00:00Z") });
    submit(card("Frau M.").querySelector<HTMLFormElement>(".note-head form")!);
    await until(() => card("Frau M.").classList.contains("pinned"));
    expect(actions.posted[0]).toEqual({ url: "/notizen?/edit", action: "edit", fields: { id: "3", pinned: "true" } });
    expect(toasts.items).toEqual([]);

    card("Frau M.").querySelector<HTMLButtonElement>(".note-assign")!.click();
    flushSync();
    expect(find<HTMLDialogElement>("dialog.job-chooser").open).toBe(true);
    expect(find(".chooser-list button").textContent).toBe("AcmeData Scientist");
    type(find("#job-chooser-filter"), "nichts");
    expect(find(".chooser-none").textContent).toBe("Keine Stelle gefunden.");
    type(find("#job-chooser-filter"), "acme");
    actions.refresh = reload(3, { job });
    find<HTMLButtonElement>(".chooser-list button").click();
    await until(() => card("Frau M.").querySelector(".note-job"));
    expect(actions.posted[1]!.fields).toEqual({ id: "3", job: "5" });
    expect(find<HTMLDialogElement>("dialog.job-chooser").open).toBe(false);
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Notiz zugeordnet."]);
  });

  it("the picker offers a new job when there is none", () => {
    mount([note(1)], []);
    find<HTMLButtonElement>(".note-assign").click();
    flushSync();
    expect(find("dialog.job-chooser p").textContent).toBe("Noch keine aktive Bewerbung. Leg zuerst eine Stelle an.");
    expect(find("dialog.job-chooser a").getAttribute("href")).toBe("/jobs/new");
  });

  it("the title opens the edit sheet; Speichern sends only what changed", async () => {
    mount([
      note(1, {
        title: "Messe",
        text: "Stand B4 #Messe #Alt\nhttps://old.example/x",
        job: { id: 9, company: "Archiv GmbH", title: "Alt" },
      }),
      note(2),
    ]);
    const sheet = () => find<HTMLDialogElement>("dialog.edit-sheet");
    const field = (label: string) =>
      [...sheet().querySelectorAll(".sheet-field")].find((el) => el.firstChild?.textContent === label)!;
    const open = () => {
      card("Messe").querySelector<HTMLButtonElement>(".note-title button")!.click();
      flushSync();
    };
    open();
    expect(sheet().open).toBe(true);
    await until(() => document.activeElement === field("Titel").querySelector("input"));
    expect(field("Text").querySelector("textarea")!.value).toBe("Stand B4 #Messe #Alt\nhttps://old.example/x");
    expect(field("Link").querySelector("input")!.value).toBe("https://old.example/x");
    expect(field("Tags").querySelector("input")!.value).toBe("#Messe #Alt");
    const options = [...field("Gehört zu").querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual(["Archiv GmbH", "Acme", "Keine Bewerbung"]);
    expect(field("Gehört zu").querySelector("select")!.value).toBe("9");
    // Abbrechen discards.
    type(field("Text").querySelector("textarea")!, "Weg damit");
    expect(leaving()).toBe(true);
    [...sheet().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Abbrechen")!.click();
    flushSync();
    expect(sheet().open).toBe(false);
    expect(actions.posted).toHaveLength(0);
    expect(leaving()).toBe(false);
    // Edit again: the draft is gone; new link, a tag swapped, pinned; the job is left alone.
    open();
    expect(field("Text").querySelector("textarea")!.value).toBe("Stand B4 #Messe #Alt\nhttps://old.example/x");
    type(field("Link").querySelector("input")!, "https://new.example/y");
    type(field("Tags").querySelector("input")!, "#Messe #Gehalt");
    sheet().querySelector<HTMLInputElement>(".sheet-check input")!.click();
    flushSync();
    actions.refresh = reload(1, { text: "Stand B4 #Messe\nhttps://new.example/y #Gehalt", pinned: true });
    submit(sheet().querySelector("form")!);
    await until(() => !sheet().open);
    expect(actions.posted[0]!.fields).toEqual({
      id: "1",
      text: "Stand B4 #Messe\nhttps://new.example/y #Gehalt",
      pinned: "true",
    });
    // A failed save keeps the sheet open with its fields.
    open();
    type(field("Titel").querySelector("input")!, "Neu");
    actions.respond = () => ({ type: "failure", status: 400, data: { errors: { title: ["Zu lang."] } } });
    submit(sheet().querySelector("form")!);
    await until(() => sheet().querySelector("[role=alert]"));
    expect(sheet().querySelector("[role=alert]")!.textContent).toMatch("Nicht gespeichert. Bitte erneut versuchen.");
    expect(all(".notes > [role=alert]").map((el) => el.textContent?.trim())).toEqual(["Zu lang."]);
    expect(field("Titel").querySelector("input")!.value).toBe("Neu");
    // Löschen in the sheet deletes after confirming.
    actions.respond = () => ({ type: "success", data: { op: "delete", deleted: 1 } });
    actions.refresh = () => (props.notes = props.notes.filter((n) => n.id !== 1));
    [...sheet().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Löschen")!.click();
    await until(() => !card("Messe"));
    expect(actions.posted.at(-1)).toMatchObject({ action: "delete", fields: { id: "1" } });
    expect(sheet().open).toBe(false);
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Notiz gelöscht."]);
  });

  it("moves a note to Keine Bewerbung from the sheet", async () => {
    mount([note(1, { title: "Abgelegt", job })]);
    card("Abgelegt").querySelector<HTMLButtonElement>(".note-title button")!.click();
    flushSync();
    // The app's list: End moves to the last option, Enter chooses it.
    const select = find<HTMLSelectElement>("dialog.edit-sheet select");
    press(select, "End");
    press(select, "Enter");
    expect(select.value).toBe("");
    expect(leaving()).toBe(true);
    submit(find("dialog.edit-sheet form"));
    await until(() => actions.posted.length === 1);
    expect(actions.posted[0]!.fields).toEqual({ id: "1", job: "" });
  });
});
