// The job page's Notizen card: quick add, the edit
// sheet, retry identity, the menu, unrelated drafts. The form actions are faked (fake-actions.ts); a successful
// write "reloads" by replacing the `notes` prop, as the job page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobNote } from "#lib/server/features/notes/queries.ts";
import { all, find, press, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, leaving, submit, type, until } from "./fake-actions.ts";
import JobNotes from "./JobNotes.svelte";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({
  invalidateAll: async () => actions.refresh(),
  goto: async () => {},
}));

const note = (id: number, text = "Saved note", fields: Partial<JobNote> = {}): JobNote => ({
  id,
  text,
  createdAt: new Date("2026-10-31T10:00:00Z"),
  pinned: false,
  isInterview: false,
  ...fields,
});

let props: { jobId: number; notes: JobNote[]; context: string };

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

function setup(notes: JobNote[] = [note(1)]) {
  const state = $state({ jobId: 42, notes, context: "Acme, Data Scientist" });
  props = state;
  render(JobNotes, props);
  // Another editor on the job page, which no note action may touch.
  const other = document.createElement("textarea");
  other.id = "letter-draft";
  other.value = "Unsaved letter";
  document.body.append(other);
}

const draft = () => find<HTMLTextAreaElement>(".note-add textarea");
const rows = () => all(".personal-note-list > li");
const sheet = () => find<HTMLDialogElement>("dialog.edit-sheet");
const sheetText = () => find<HTMLTextAreaElement>("dialog.edit-sheet textarea");
const sheetButton = (label: string) =>
  [...sheet().querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!;
const menuItem = (id: number, label: string) =>
  [...find(`#personal-note-${id}`).querySelectorAll<HTMLButtonElement>(".menu-item")].find(
    (button) => button.textContent?.trim() === label,
  );
/** A menu row's own form (Anheften/Lösen, Löschen). */
const menuForm = (id: number, label: string) => menuItem(id, label)!.closest("form")!;

describe("JobNotes", () => {
  it("Hinzufügen saves the new note, clears the field and keeps other editors", async () => {
    setup();
    const location = window.location.href;
    const field = draft();
    type(field, "A new private note");
    expect(leaving()).toBe(true);
    expect(actions.posted).toHaveLength(0);
    actions.refresh = () => (props.notes = [note(8, "A new private note"), ...props.notes]);
    submit(find("form.note-add"));
    await until(() => draft().value === "");
    expect(actions.posted).toHaveLength(1);
    expect(actions.posted[0]!.url).toBe("/jobs/42/notes?/add");
    expect(actions.posted[0]!.fields.text).toBe("A new private note");
    expect(actions.posted[0]!.fields.key).toMatch(/^[\da-f-]{36}$/i);
    expect(draft()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toMatch(/A new private note/);
    expect(leaving()).toBe(false);
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsaved letter");
    expect(window.location.href).toBe(location);
  });

  it("keeps the field read-only while the note is saved, and uses a fresh key for the next one", async () => {
    setup([]);
    let finish!: () => void;
    actions.respond = () => new Promise((resolve) => (finish = () => resolve({ type: "success", data: {} })));
    type(draft(), "First draft");
    press(draft(), "Enter", { ctrlKey: true });
    await until(() => actions.posted.length === 1);
    expect(draft().readOnly).toBe(true);
    expect(leaving()).toBe(true);
    finish();
    await until(() => draft().value === "");
    expect(draft().readOnly).toBe(false);
    actions.respond = () => ({ type: "success", data: {} });
    type(draft(), "Second");
    submit(find("form.note-add"));
    await until(() => actions.posted.length === 2);
    expect(actions.posted[1]!.fields.key).not.toBe(actions.posted[0]!.fields.key);
  });

  it("a lost answer keeps the draft and the key; the retry sends the newer draft with the same key", async () => {
    setup([]);
    actions.respond = () => "network";
    type(draft(), "Original persisted text");
    submit(find("form.note-add"));
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toMatch("Nicht gespeichert. Bitte erneut versuchen.");
    expect(find("form.note-add button[type=submit]").getAttribute("aria-label")).toBe("Notiz erneut speichern");
    expect(draft().value).toBe("Original persisted text");
    type(draft(), "Newer draft after failure");
    expect(document.querySelector("[role=alert]")).toBeNull();
    actions.respond = () => ({ type: "success", data: { op: "add", replayed: true } });
    submit(find("form.note-add"));
    await until(() => draft().value === "");
    expect(actions.posted.map((post) => post.fields.key)).toEqual([
      actions.posted[0]!.fields.key,
      actions.posted[0]!.fields.key,
    ]);
    expect(actions.posted[1]!.fields.text).toBe("Newer draft after failure");
  });

  it("the text opens the sheet; Speichern saves text and pin together", async () => {
    setup([note(1, "First"), note(2, "Second", { createdAt: new Date("2026-11-01T10:00:00Z") })]);
    find("#personal-note-1 .personal-note-text").click();
    flushSync();
    expect(sheet().open).toBe(true);
    expect(sheet().querySelector("h2")?.textContent).toBe("Notiz bearbeiten");
    expect(sheet().getAttribute("aria-labelledby")).toBe(sheet().querySelector("h2")?.id);
    expect(sheet().textContent).toContain("Acme, Data Scientist");
    expect(sheetText().value).toBe("First");
    type(sheetText(), "First, edited #Gehalt");
    find<HTMLInputElement>('dialog.edit-sheet input[type="checkbox"]').click();
    flushSync();
    expect(actions.posted).toHaveLength(0);
    expect(leaving()).toBe(true);
    actions.refresh = () =>
      (props.notes = [note(1, "First, edited #Gehalt", { pinned: true }), ...props.notes.filter((n) => n.id !== 1)]);
    submit(sheet().querySelector("form")!);
    await until(() => !sheet().open);
    expect(actions.posted).toEqual([
      {
        url: "/jobs/42/notes?/edit",
        action: "edit",
        fields: { id: "1", text: "First, edited #Gehalt", pinned: "true" },
      },
    ]);
    expect(rows()[0]!.textContent).toMatch(/First, edited.*Angeheftet/s);
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Gespeichert"]);
    expect(leaving()).toBe(false);
  });

  it("Abbrechen and Esc discard; the menu pins and deletes", async () => {
    setup([note(1, "First"), note(2, "Second")]);
    menuItem(1, "Bearbeiten")!.click();
    flushSync();
    type(sheetText(), "Thrown away");
    sheetButton("Abbrechen").click();
    flushSync();
    expect(sheet().open).toBe(false);
    expect(find("#personal-note-1 .personal-note-text").textContent?.trim()).toBe("First");
    press(find("#personal-note-1 .personal-note-text"), "Enter");
    expect(sheetText().value).toBe("First");
    sheet().dispatchEvent(new Event("cancel", { cancelable: true }));
    flushSync();
    expect(sheet().open).toBe(false);
    expect(actions.posted).toHaveLength(0);

    actions.refresh = () => (props.notes = props.notes.map((n) => (n.id === 2 ? { ...n, pinned: true } : n)));
    submit(menuForm(2, "Anheften"));
    await until(() => menuItem(2, "Lösen"));
    expect(actions.posted[0]).toMatchObject({ action: "edit", fields: { id: "2", pinned: "true" } });

    type(draft(), "Unrelated new note");
    find("#personal-note-1 .personal-note-text").click();
    flushSync();
    actions.refresh = () => (props.notes = props.notes.filter((n) => n.id !== 1));
    sheetButton("Löschen").click();
    await until(() => !document.querySelector("#personal-note-1"));
    expect(actions.posted.at(-1)).toMatchObject({ action: "delete", fields: { id: "1" } });
    expect(sheet().open).toBe(false);
    expect(toasts.items.map((toast) => toast.text)).toEqual(["Notiz gelöscht"]);
    expect(draft().value).toBe("Unrelated new note");
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsaved letter");
  });

  it("validation errors and cancelled deletion keep saved notes and drafts", async () => {
    setup();
    window.confirm = () => false;
    submit(menuForm(1, "Löschen"));
    expect(actions.posted).toHaveLength(0);
    menuItem(1, "Bearbeiten")!.click();
    flushSync();
    type(sheetText(), " ");
    submit(sheet().querySelector("form")!);
    expect(sheet().querySelector("[role=alert]")?.textContent).toMatch("Schreib etwas in die Notiz.");
    expect(actions.posted).toHaveLength(0);
    type(sheetText(), "Draft that will be rejected");
    actions.respond = () => ({
      type: "failure",
      status: 400,
      data: { errors: { text: ["Speichern fehlgeschlagen"] } },
    });
    submit(sheet().querySelector("form")!);
    await until(() => sheet().querySelector("[role=alert]")?.textContent?.includes("Speichern fehlgeschlagen"));
    expect(find("#personal-note-1 .personal-note-text").textContent?.trim()).toBe("Saved note");
    expect(sheetText().value).toBe("Draft that will be rejected");
    expect(sheet().open).toBe(true);
    expect(leaving()).toBe(true);
  });

  it("a failed pin shows above the list", async () => {
    setup();
    actions.respond = () => ({ type: "error", status: 500, error: { message: "Internal Error" } });
    submit(menuForm(1, "Anheften"));
    await until(() => document.querySelector("[role=alert]"));
    expect(find("[role=alert]").textContent).toMatch("Nicht gespeichert. Bitte erneut versuchen.");
  });

  it("shows the day and the Gespräch marker; note contents stay text", () => {
    const now = new Date();
    setup([
      note(1, "<img src=x onerror=alert(1)><script>bad()</script>", { createdAt: now }),
      note(2, "Aus dem Gespräch", { createdAt: now, isInterview: true }),
    ]);
    expect(all("img, script")).toHaveLength(0);
    expect(find("#personal-note-1 .personal-note-text").textContent).toMatch(/<script>/);
    expect(find("#personal-note-1 time").textContent).toBe("heute");
    expect(find("#personal-note-2 time").textContent).toBe("heute, Gespräch");
    expect(find("#personal-note-1 .personal-note-text").getAttribute("aria-label")).toMatch(/^Notiz bearbeiten: <img/);
  });

  it("works as plain forms without JavaScript", () => {
    setup();
    expect(find<HTMLFormElement>("form.note-add").getAttribute("action")).toBe("/jobs/42/notes?/add");
    expect(find<HTMLFormElement>("form.note-add").method).toBe("post");
    expect(find<HTMLInputElement>('form.note-add input[name="key"]').value).toMatch(/^[\da-f-]{36}$/i);
    expect(menuForm(1, "Anheften").getAttribute("action")).toBe("/jobs/42/notes?/edit");
    expect(menuForm(1, "Löschen").getAttribute("action")).toBe("/jobs/42/notes?/delete");
    expect(find("#notizen h2").textContent).toBe("Notizen");
  });
});
