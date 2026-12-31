import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Select from "./Select.svelte";
import type { SelectGroup, SelectOption } from "./select.ts";
import { all, find, press, render } from "./test/render.ts";

const OPTIONS: SelectOption[] = [
  { value: "", label: "Keine Angabe" },
  { value: "remote", label: "Remote" },
  { value: "hybrid", label: "Hybrid", disabled: true },
  { value: "office", label: "Vor Ort" },
  { value: "rotate", label: "Rotation" },
  { value: "rest", label: "Rest" },
];

function setup(props: Partial<{ value: string; options: (SelectOption | SelectGroup)[] }> = {}) {
  const changes: string[] = [];
  const label = document.createElement("label");
  label.htmlFor = "mode";
  label.textContent = "Arbeitsmodell";
  document.body.append(label);
  render(Select, {
    id: "mode",
    name: "mode",
    options: OPTIONS,
    onchange: (event: Event) => changes.push((event.currentTarget as HTMLSelectElement).value),
    ...props,
  });
  const select = find<HTMLSelectElement>("select#mode");
  select.focus();
  return { select, changes };
}

const menu = () => document.querySelector<HTMLElement>(".app-select-menu");
const activeLabel = () => menu()?.querySelector(".is-active .app-select-option-label")?.textContent;

describe("Select", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps a native select as the closed control", () => {
    const { select } = setup({ value: "office" });
    expect(select.classList).toContain("app-select-control");
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    expect(select.getAttribute("aria-expanded")).toBe("false");
    expect(all("option", select).map((option) => option.textContent)).toEqual(OPTIONS.map((option) => option.label));
    expect(select.value).toBe("office");
    expect(menu()).toBeNull();
  });

  it("Enter opens the list on the chosen option; arrows move over enabled options only", () => {
    const { select } = setup({ value: "remote" });
    expect(press(select, "Enter").defaultPrevented).toBe(true);
    const list = menu()!;
    expect(list.parentElement).toBe(document.body);
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.getAttribute("aria-label")).toBe("Arbeitsmodell");
    expect(select.getAttribute("aria-expanded")).toBe("true");
    expect(select.getAttribute("aria-controls")).toBe(list.id);
    expect(activeLabel()).toBe("Remote");
    expect(find('[aria-selected="true"]', list).textContent).toContain("✓");
    // The next arrow skips the disabled "Hybrid".
    press(select, "ArrowDown");
    expect(activeLabel()).toBe("Vor Ort");
    expect(select.getAttribute("aria-activedescendant")).toBe(find(".is-active", list).id);
    press(select, "ArrowUp");
    expect(activeLabel()).toBe("Remote");
    press(select, "End");
    expect(activeLabel()).toBe("Rest");
    press(select, "ArrowDown"); // stays on the last
    expect(activeLabel()).toBe("Rest");
    press(select, "Home");
    expect(activeLabel()).toBe("Keine Angabe");
  });

  it("an arrow on the closed control opens the list and moves at once", () => {
    const { select } = setup({ value: "remote" });
    expect(press(select, "ArrowDown").defaultPrevented).toBe(true);
    expect(activeLabel()).toBe("Vor Ort");
    expect(select.value).toBe("remote"); // moving is not choosing
  });

  it("Enter chooses, fires input and change, closes and keeps focus on the control", () => {
    const { select, changes } = setup({ value: "" });
    const inputs = vi.fn();
    select.addEventListener("input", inputs);
    press(select, "Enter");
    expect(menu()).not.toBeNull();
    press(select, "ArrowDown");
    press(select, "Enter");
    expect(menu()).toBeNull();
    expect(select.value).toBe("remote");
    expect(changes).toEqual(["remote"]);
    expect(inputs).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(select);
    expect(select.getAttribute("aria-expanded")).toBe("false");
    // Choosing the same option again changes nothing.
    press(select, "Enter");
    press(select, "Enter");
    expect(changes).toEqual(["remote"]);
  });

  it("Space opens and chooses; Escape closes without a change; Tab closes and moves on", () => {
    const { select, changes } = setup({ value: "" });
    press(select, " ");
    press(select, "ArrowDown");
    press(select, " ");
    expect(select.value).toBe("remote");

    press(select, "ArrowDown");
    press(select, "ArrowDown");
    expect(press(select, "Escape").defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
    expect(select.value).toBe("remote");
    // Escape on a closed control is left to the page (a sheet closes on it).
    expect(press(select, "Escape").defaultPrevented).toBe(false);

    press(select, "ArrowDown");
    expect(press(select, "Tab").defaultPrevented).toBe(false);
    expect(menu()).toBeNull();
    expect(changes).toEqual(["remote"]);
  });

  it("typing jumps to the first match; repeating a letter cycles; a pause starts over", () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { select } = setup({ value: "" });
    press(select, "r");
    expect(activeLabel()).toBe("Remote");
    press(select, "r");
    expect(activeLabel()).toBe("Rotation");
    press(select, "r");
    expect(activeLabel()).toBe("Rest");
    press(select, "r");
    expect(activeLabel()).toBe("Remote");
    now += 701;
    press(select, "v");
    expect(activeLabel()).toBe("Vor Ort");
    now += 701;
    press(select, "r");
    press(select, "e");
    press(select, "s");
    expect(activeLabel()).toBe("Rest");
    // A space within typing is part of the search, not a choice.
    now += 701;
    press(select, "v");
    press(select, "o");
    press(select, " ");
    expect(menu()).not.toBeNull();
    expect(activeLabel()).toBe("Vor Ort");
    press(select, "Enter");
    expect(select.value).toBe("office");
  });

  it("a pointer press toggles the list, a click on a row chooses it, an outside press closes it", () => {
    const { select, changes } = setup({ value: "" });
    const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
    select.dispatchEvent(down);
    flushSync();
    expect(down.defaultPrevented).toBe(true); // no native list
    const rows = all(".app-select-option", menu()!);
    rows[2]!.click(); // disabled
    flushSync();
    expect(menu()).not.toBeNull();
    rows[3]!.click();
    flushSync();
    expect(menu()).toBeNull();
    expect(changes).toEqual(["office"]);

    select.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    flushSync();
    expect(menu()).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    flushSync();
    expect(menu()).toBeNull();
  });

  it("its label opens it, and option groups keep their headings", () => {
    setup({
      value: "a",
      options: [
        { value: "", label: "Keine" },
        { label: "Briefe", options: [{ value: "a", label: "Anschreiben" }] },
      ],
    });
    find("label").click(); // activates the control without a pointer press (detail 0)
    flushSync();
    const list = menu()!;
    expect(find('[role="group"]', list).getAttribute("aria-label")).toBe("Briefe");
    expect(find(".app-select-group", list).textContent).toBe("Briefe");
    expect(activeLabel()).toBe("Anschreiben");
    expect(all("optgroup option").map((option) => option.textContent)).toEqual(["Anschreiben"]);
  });

  it("opens inside an open modal dialog, not under it", () => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    const select = document.createElement("div");
    dialog.append(select);
    const changes: string[] = [];
    render(Select, { options: OPTIONS, value: "", onchange: () => changes.push("x") });
    // render() mounts into the body; move the control into the dialog like a sheet would hold it.
    dialog.append(find("main"));
    press(find("select"), "ArrowDown");
    expect(menu()!.parentElement).toBe(dialog);
  });
});
