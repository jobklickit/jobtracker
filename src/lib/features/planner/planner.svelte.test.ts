// The job page's "Als Nächstes" and Aufgaben:
// the step with its CTA and "Erledigt", the letter card, the list's lines, the add row, the edit
// sheet. The form actions are faked (../notes/fake-actions.ts); a successful write "reloads" by replacing the props,
// as the job page's load would.
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextActions as Next, Task } from "#lib/server/features/planner/rules.ts";
import { all, find, render } from "../../ui/test/render.ts";
import { toasts } from "../../ui/toast.svelte.ts";
import { FakeActions, leaving, submit, type, until } from "../notes/fake-actions.ts";
import NextActions from "./NextActions.svelte";
import { dueLine, relativeDay, whenPill } from "./present.ts";
import Tasks from "./Tasks.svelte";

const actions = new FakeActions();
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) }));
vi.mock("$app/navigation", () => ({ invalidateAll: async () => actions.refresh(), goto: async () => {} }));

beforeEach(() => {
  actions.posted = [];
  actions.respond = () => ({ type: "success", data: {} });
  actions.refresh = () => {};
  vi.stubGlobal("fetch", actions.fetch);
  window.confirm = () => true;
});
afterEach(() => vi.unstubAllGlobals());

const TODAY = "2026-11-03";
const task = (id: number, fields: Partial<Task> = {}): Task => ({
  id,
  title: `Step ${id}`,
  dueDate: "2026-11-04",
  dueTime: "09:30",
  completed: false,
  isInterview: false,
  suggestionKey: "",
  modified: false,
  category: "general",
  remind: "none",
  ...fields,
});
const next = (fields: Partial<Next> = {}): Next => ({
  mode: "next",
  next: task(1),
  later: [task(2), task(3)],
  total: 4,
  documentId: null,
  letter: null,
  ...fields,
});
const button = (label: string, root: ParentNode = document) =>
  all<HTMLButtonElement>("button", root).find((b) => b.textContent?.trim() === label);

describe("present", () => {
  it("names the day, the due line and the when-pill", () => {
    expect(
      ["2026-11-03", "2026-11-04", "2026-11-02", "2026-11-06", "2026-10-31"].map((d) => relativeDay(d, TODAY)),
    ).toEqual(["Heute", "Morgen", "Gestern", "in 3 Tagen", "vor 3 Tagen"]);
    expect(dueLine(task(1, { dueDate: "2026-10-31", dueTime: "10:30" }), "2026-10-31")).toBe("bis 31.10., 10:30");
    expect(dueLine(task(1, { dueDate: "2026-11-02", dueTime: null }), TODAY)).toBe("überfällig seit 02.11.");
    expect(dueLine(task(1, { dueDate: "2026-11-02", completed: true, dueTime: null }), TODAY)).toBe("bis 02.11.");
    expect(dueLine(task(1, { dueDate: null }), TODAY)).toBe("ohne Datum");
    expect(whenPill(task(1, { dueDate: "2026-11-02" }), TODAY)).toBe("Überfällig seit 2. November, 09:30");
    expect(whenPill(task(1, { dueDate: "2026-11-06", dueTime: null }), TODAY)).toBe("In 3 Tagen");
  });
});

describe("NextActions", () => {
  let props: { jobId: number; next: Next; today: string };
  function setup(initial: Next) {
    const state = $state({ jobId: 42, next: initial, today: TODAY });
    props = state;
    render(NextActions, props);
    const draft = document.createElement("textarea");
    draft.id = "letter-draft";
    draft.value = "Unsaved letter";
    document.body.append(draft);
  }

  it("shows the next step with its CTA, the letter card, or nothing", () => {
    setup(next({ next: task(1, { title: "Unterlagen prüfen", suggestionKey: "receipt", dueDate: "2026-11-02" }) }));
    expect(actions.posted).toHaveLength(0);
    expect(find("#next-title").textContent).toMatch(/Unterlagen prüfen/);
    expect(find(".next-when").textContent).toBe("Überfällig seit 2. November, 09:30");
    expect(find(".next-when").classList.contains("late")).toBe(true);
    const cta = find<HTMLAnchorElement>(".next-acts a.next-go");
    expect([cta.textContent?.trim(), cta.getAttribute("href")]).toEqual([
      "Unterlagen öffnen",
      "/jobs/42#kommunikation",
    ]);

    props.next = next({ next: task(2, { title: "Ohne Ziel" }) });
    flushSync();
    expect(document.querySelector(".next-acts a")).toBeNull();
    expect(button("Erledigt")).toBeTruthy();
    // A done step has no CTA either.
    props.next = next({ next: task(2, { suggestionKey: "review", completed: true }) });
    flushSync();
    expect(document.querySelector(".next-acts a")).toBeNull();

    props.next = next({ mode: "send", next: null, later: [], documentId: 9, letter: { title: "", done: 2, total: 5 } });
    flushSync();
    expect(find(".next-card #next-title").textContent).toMatch(/Motivationsschreiben fertigstellen/);
    expect(find(".next-card [role=img]").getAttribute("aria-label")).toBe("2 von 5 Abschnitten abgehakt");
    expect(find(".next-card a.next-go").getAttribute("href")).toBe("/jobs/42?doc=9#kommunikation");
    expect(find(".next-card a.next-go").textContent?.trim()).toBe("Weiterschreiben");
    props.next = next({ mode: "send", next: null, later: [], letter: { title: "Brief an Acme", done: 0, total: 5 } });
    flushSync();
    expect(find("#next-title").textContent).toMatch(/Brief an Acme fertigstellen/);

    props.next = next({ mode: "idle", next: null, later: [], letter: null });
    flushSync();
    expect(document.querySelector(".next-card")).toBeNull();
    expect(document.querySelector("#next-title")).toBeNull();
  });

  it("Erledigt saves once and keeps URL, focus and another editor", async () => {
    setup(next());
    let finish!: (answer: { type: "success"; data: Record<string, unknown> }) => void;
    actions.respond = () => new Promise((resolve) => (finish = resolve));
    actions.refresh = () => (props.next = next({ next: task(2), later: [task(3)] }));
    const location = window.location.href;
    const letter = find<HTMLTextAreaElement>("#letter-draft");
    submit(button("Erledigt")!.closest("form")!);
    submit(button("Erledigt")!.closest("form")!);
    expect(actions.posted).toHaveLength(1);
    expect(actions.posted[0]).toMatchObject({ url: "/jobs/42/tasks?/step", fields: { id: "1", completed: "true" } });
    letter.focus();
    finish({ type: "success", data: { notice: "Schritt erledigt" } });
    await until(() => find("#next-title").textContent?.includes("Step 2"));
    expect(find("#letter-draft")).toBe(letter);
    expect(letter.value).toBe("Unsaved letter");
    expect(document.activeElement).toBe(letter);
    expect(window.location.href).toBe(location);
    expect(toasts.items.map((t) => t.text)).toContain("Schritt erledigt");
  });

  it("titles stay text; a failed save keeps the step and says so", async () => {
    setup(next({ next: task(1, { title: "<img src=x onerror=alert(1)>" }) }));
    expect(all("img")).toHaveLength(0);
    actions.respond = () => "network";
    submit(button("Erledigt")!.closest("form")!);
    await until(() => document.querySelector(".next-card .warn"));
    expect(find("#next-title").textContent).toMatch(/<img/);
    expect(button("Erledigt")!.disabled).toBe(false);
    expect(find<HTMLTextAreaElement>("#letter-draft").value).toBe("Unsaved letter");
  });

  it("works without JavaScript: Erledigt is a form post", () => {
    setup(next());
    const form = button("Erledigt")!.closest("form")!;
    expect([form.method, form.getAttribute("action")]).toEqual(["post", "/jobs/42/tasks?/step"]);
    expect(Object.fromEntries(new FormData(form))).toEqual({ id: "1", completed: "true" });
  });
});

describe("Tasks", () => {
  let props: { jobId: number; tasks: Task[]; today: string; context: string };
  function setup(tasks: Task[]) {
    const state = $state({ jobId: 42, tasks, today: "2026-10-31", context: "Acme, Data Scientist" });
    props = state;
    render(Tasks, props);
  }
  const sheet = () => find<HTMLDialogElement>("dialog.edit-sheet");
  const chip = (label: string) => all<HTMLButtonElement>(".quick-pick", sheet()).find((b) => b.textContent === label)!;
  const saveSheet = () => submit(find<HTMLFormElement>("form", sheet()));
  const select = (element: HTMLSelectElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  };
  const base = task(1, { title: "Task", dueDate: "2026-10-31", dueTime: "10:30" });

  it("rows: count, state, due line, the first three and Alle N anzeigen", () => {
    setup([
      base,
      task(2, { title: "Spät", dueDate: "2026-10-29", dueTime: null, suggestionKey: "receipt" }),
      task(3, { title: "Angepasst", suggestionKey: "followup", modified: true }),
      task(4, { title: "Fertig", completed: true }),
      task(5, { title: "Irgendwann", dueDate: null, dueTime: null }),
    ]);
    expect(find(".tasks-open").textContent).toBe("4 offen");
    expect(find("#action-1 .action-meta").textContent?.trim()).toBe("bis 31.10., 10:30");
    expect(find("#action-2 .action-meta").textContent?.trim()).toBe("Vorgeschlagenüberfällig seit 29.10.");
    expect(find("#action-2").classList.contains("late")).toBe(true);
    expect(find("#action-3 .action-state").textContent).toBe("Angepasst");
    expect(find("#action-4 .action-state").textContent).toBe("Erledigt");
    expect(find("#action-5 .action-meta").textContent?.trim()).toBe("ohne Datum");
    expect(all(".action-row:not([hidden])")).toHaveLength(3);
    expect(find("[aria-label='Fertig: wieder öffnen']").getAttribute("aria-pressed")).toBe("true");
    find(".tasks-more").click();
    flushSync();
    expect(all(".action-row:not([hidden])")).toHaveLength(5);
    expect(find(".tasks-more").textContent).toBe("Weniger anzeigen");
  });

  it("the check button ticks a task off and back on", async () => {
    setup([base]);
    actions.refresh = () => (props.tasks = [{ ...base, completed: true }]);
    submit(find("[aria-label='Task: erledigen']").closest("form")!);
    await until(() => document.querySelector("[aria-label='Task: wieder öffnen']"));
    expect(actions.posted[0]).toMatchObject({
      url: "/jobs/42/tasks?/complete",
      fields: { id: "1", completed: "true" },
    });
    expect(find(".tasks-open").textContent).toBe("0 offen");
  });

  it("the sheet edits title, date, category and reminder; refreshes don't touch its draft", async () => {
    setup([base]);
    find("[aria-label='Task bearbeiten']").click();
    flushSync();
    expect(sheet().open).toBe(true);
    expect(find("h2", sheet()).textContent).toBe("Aufgabe bearbeiten");
    expect(find(".sheet-context", sheet()).textContent).toBe("Acme, Data Scientist");
    expect(chip("Heute").getAttribute("aria-pressed")).toBe("true");
    type(find<HTMLTextAreaElement>("textarea", sheet()), "Unsaved edit");
    expect(leaving()).toBe(true);
    chip("Morgen").click();
    flushSync();
    expect(find<HTMLInputElement>("input[type=date]", sheet()).value).toBe("2026-11-01");
    expect([chip("Morgen").getAttribute("aria-pressed"), chip("Heute").getAttribute("aria-pressed")]).toEqual([
      "true",
      "false",
    ]);
    const [category, remind] = all<HTMLSelectElement>("select", sheet());
    select(category!, "documents");
    select(remind!, "before");
    props.tasks = [{ ...base, title: "Updated externally" }];
    flushSync();
    expect(find<HTMLTextAreaElement>("textarea", sheet()).value).toBe("Unsaved edit");
    expect(find(".task-name").textContent).toBe("Updated externally");

    actions.respond = () => ({ type: "failure", status: 400, data: { errors: { title: ["Invalid title"] } } });
    saveSheet();
    await until(() => sheet().textContent?.includes("Invalid title"));
    expect(sheet().open).toBe(true);
    expect(find<HTMLTextAreaElement>("textarea", sheet()).value).toBe("Unsaved edit");

    let done!: (answer: { type: "success" }) => void;
    actions.respond = () => new Promise((resolve) => (done = resolve));
    actions.refresh = () => (props.tasks = [{ ...base, title: "Unsaved edit", dueDate: "2026-11-01" }]);
    saveSheet();
    saveSheet();
    expect(actions.posted).toHaveLength(2);
    expect(actions.posted[1]).toMatchObject({
      url: "/jobs/42/tasks?/edit",
      fields: {
        id: "1",
        title: "Unsaved edit",
        due_date: "2026-11-01",
        due_time: "10:30",
        category: "documents",
        remind: "before",
      },
    });
    done({ type: "success" });
    await until(() => !sheet().open);
    expect(find(".task-name").textContent).toBe("Unsaved edit");
    expect(leaving()).toBe(false);
  });

  it("Kein Datum clears time and reminder; an empty title is refused; Löschen asks first", async () => {
    const undated = task(2, { title: "Someday", dueDate: null, dueTime: null });
    setup([{ ...base, remind: "day" }, undated]);
    find("#action-1 .task-open").click();
    flushSync();
    chip("Kein Datum").click();
    flushSync();
    expect(chip("Kein Datum").getAttribute("aria-pressed")).toBe("true");
    expect(find<HTMLInputElement>("input[type=time]", sheet()).disabled).toBe(true);
    const remind = all<HTMLSelectElement>("select", sheet())[1]!;
    expect([remind.disabled, remind.textContent]).toEqual([true, "Keine"]);
    expect(sheet().textContent).toContain("Ohne Datum gibt es keine Erinnerung.");
    type(find<HTMLTextAreaElement>("textarea", sheet()), "  ");
    saveSheet();
    expect(sheet().textContent).toContain("Bitte gib der Aufgabe einen Titel.");
    expect(actions.posted).toHaveLength(0);
    type(find<HTMLTextAreaElement>("textarea", sheet()), "Task");
    saveSheet();
    await until(() => !sheet().open);
    expect(actions.posted[0]!.fields).toMatchObject({ due_date: "", due_time: "", remind: "none" });

    find("#action-2 .task-edit").click();
    flushSync();
    window.confirm = () => false;
    button("Löschen", sheet())!.click();
    flushSync();
    expect(actions.posted).toHaveLength(1);
    window.confirm = () => true;
    actions.refresh = () => (props.tasks = []);
    button("Löschen", sheet())!.click();
    await until(() => !sheet().open);
    expect(actions.posted[1]).toMatchObject({ url: "/jobs/42/tasks?/delete", fields: { id: "2" } });
    expect(find(".empty").textContent).toBe("Noch keine Aufgaben.");
  });

  it("the add row: Heute by default, Datum … with a time, one key per task, the draft kept on failure", async () => {
    setup([]);
    const title = find<HTMLInputElement>("input[aria-label='Neue Aufgabe']");
    expect([title.placeholder, title.maxLength]).toEqual(["Neue Aufgabe …", 200]);
    expect(find(".task-when").closest(".task-row")!.hasAttribute("hidden")).toBe(true);
    type(title, "Gehalt recherchieren");
    expect(find(".task-when").closest(".task-row")!.hasAttribute("hidden")).toBe(false);
    expect(leaving()).toBe(true);
    const form = title.closest("form")!;
    actions.respond = () => "network";
    submit(form);
    await until(() => form.textContent?.includes("Nicht gespeichert"));
    expect(title.value).toBe("Gehalt recherchieren");
    const first = actions.posted[0]!.fields;
    expect(first).toMatchObject({ title: "Gehalt recherchieren", when: "0", due_date: "", due_time: "" });
    expect(first.key).toMatch(/^[\da-f-]{36}$/i);

    actions.respond = () => ({ type: "success", data: { notice: "Gespeichert" } });
    submit(form); // the retry keeps its key
    await until(() => title.value === "");
    expect(actions.posted[1]!.fields.key).toBe(first.key);

    type(title, "Termin");
    const dated = all<HTMLInputElement>(".task-when input").find((input) => input.value === "date")!;
    dated.click();
    flushSync();
    type(find<HTMLInputElement>("input[aria-label=Datum]"), "2026-11-20");
    type(find<HTMLInputElement>("input[type=time]"), "14:00");
    submit(form);
    await until(() => title.value === "");
    expect(actions.posted[2]!.fields).toMatchObject({
      title: "Termin",
      when: "date",
      due_date: "2026-11-20",
      due_time: "14:00",
    });
    expect(actions.posted[2]!.fields.key).not.toBe(first.key);
  });
});
