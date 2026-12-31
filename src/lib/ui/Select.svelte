<script lang="ts">
  import type { SelectGroup, SelectOption } from "./select.ts";
  /* A single-choice select (replaces the old controls.js). The closed control stays a native <select>, so labels,
     validation, form values and the no-JavaScript case keep working; opening it draws the app's own list
     (.app-select-*), appended to the page (or the open dialog) like a menu.

     Keys on the control: ↓ ↑ Home End open the list and move; Enter or Space opens it and chooses; Escape closes
     it; Tab closes it and moves on; typing jumps to the first option starting with the typed letters (repeating
     one letter cycles through its options). A choice fires the native input and change events, so bind:value,
     onchange and form listeners see it like a native choice. */
  import type { HTMLSelectAttributes } from "svelte/elements";

  type Props = Omit<
    HTMLSelectAttributes,
    "value" | "children" | "multiple" | "size" | "onpointerdown" | "onclick" | "onkeydown"
  > & {
    value?: string;
    options: readonly (SelectOption | SelectGroup)[];
  };

  let { value = $bindable(), options, class: className = "", ...rest }: Props = $props();

  /** One row per option; `index` is the option's index in the native select. */
  type Row = { option: SelectOption; index: number };
  const entries = $derived.by(() => {
    let index = 0;
    return options.map((item) =>
      "options" in item
        ? { group: item.label, rows: item.options.map((option): Row => ({ option, index: index++ })) }
        : { group: null, rows: [{ option: item, index: index++ }] },
    );
  });
  const rows = $derived(entries.flatMap((entry) => entry.rows));

  const uid = $props.id();
  const menuId = `${uid}-list`;
  const rowId = (index: number) => `${menuId}-option-${index}`;
  let select = $state<HTMLSelectElement>();
  let menu: HTMLDivElement | undefined;
  let open = $state(false);
  let active = $state(-1);
  let menuLabel = $state("Auswahl");
  let search = "";
  let searchTime = 0;

  const enabled = (index: number) => rows[index] !== undefined && !rows[index].option.disabled;
  const choosable = () => rows.filter((row) => !row.option.disabled).map((row) => row.index);

  function show() {
    if (!select || select.disabled) return;
    menuLabel =
      select.getAttribute("aria-label") || select.labels?.[0]?.textContent?.trim() || select.name || "Auswahl";
    const current = select.selectedIndex;
    active = enabled(current) ? current : (choosable()[0] ?? -1);
    open = true;
  }

  function close() {
    open = false;
    active = -1;
    search = "";
  }

  function toggle() {
    if (open) close();
    else show();
  }

  function activate(index: number | undefined, scroll = true) {
    if (index === undefined || !enabled(index)) return;
    active = index;
    if (scroll) menu?.querySelector(`[data-option="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  function choose(index: number) {
    if (!select || !enabled(index)) return;
    const changed = select.selectedIndex !== index;
    select.selectedIndex = index;
    close();
    select.focus({ preventScroll: true });
    if (changed) {
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function pressed(event: PointerEvent) {
    if (event.button !== 0 || !select || select.disabled) return;
    event.preventDefault(); // no native list
    select.focus({ preventScroll: true });
    toggle();
  }

  function clicked(event: MouseEvent) {
    event.preventDefault();
    // A label or assistive technology activates the control without a pointerdown (detail 0); pointer clicks were
    // handled on pointerdown.
    if (event.detail === 0) {
      select?.focus({ preventScroll: true });
      toggle();
    }
  }

  function keyed(event: KeyboardEvent) {
    if (!select || select.disabled || event.isComposing) return;
    const { key } = event;
    if (key === "Tab") return close();
    if (key === "Escape") {
      if (open) {
        event.preventDefault();
        close();
      }
      return;
    }
    if (key === "Enter" || (key === " " && !search)) {
      event.preventDefault();
      if (open) choose(active);
      else show();
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
      event.preventDefault();
      if (!open) show();
      const indices = choosable();
      const place = indices.indexOf(active);
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? indices.length - 1
            : Math.max(0, Math.min(indices.length - 1, place + (key === "ArrowDown" ? 1 : -1)));
      activate(indices[next]);
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if (!open) show();
      const now = Date.now();
      search = now - searchTime > 700 ? key : search + key;
      searchTime = now;
      const needle = search.toLocaleLowerCase();
      // "aaa" cycles through the options starting with "a"; anything else is a prefix.
      const repeated = [...needle].every((letter) => letter === needle[0]);
      const prefix = repeated ? needle[0]! : needle;
      const indices = choosable();
      const place = indices.indexOf(active);
      const ordered = repeated ? [...indices.slice(place + 1), ...indices.slice(0, place + 1)] : indices;
      activate(ordered.find((index) => rows[index]!.option.label.trim().toLocaleLowerCase().startsWith(prefix)));
    }
  }

  // The list sits fixed beside the control, below it or above when there's more room there; it follows scrolling
  // and closes once the control has scrolled out of view.
  function place() {
    if (!select || !menu) return;
    if (!select.isConnected || select.disabled) return close();
    const rect = select.getBoundingClientRect();
    const viewport = window.visualViewport;
    const leftEdge = viewport?.offsetLeft || 0;
    const topEdge = viewport?.offsetTop || 0;
    const width = viewport?.width || document.documentElement.clientWidth;
    const height = viewport?.height || window.innerHeight;
    const margin = 10;
    if (rect.bottom < topEdge || rect.top > topEdge + height) return close();
    const menuWidth = Math.min(Math.max(rect.width, 180), width - margin * 2);
    menu.style.width = `${menuWidth}px`;
    menu.style.left = `${Math.max(leftEdge + margin, Math.min(rect.left, leftEdge + width - menuWidth - margin))}px`;
    const below = Math.max(0, topEdge + height - rect.bottom - margin - 6);
    const above = Math.max(0, rect.top - topEdge - margin - 6);
    const upwards = below < Math.min(menu.scrollHeight, 240) && above > below;
    menu.style.maxHeight = `${Math.min(400, upwards ? above : below)}px`;
    menu.style.top = `${upwards ? rect.top - 6 - Math.min(menu.scrollHeight, above, 400) : rect.bottom + 6}px`;
  }

  /** Moves the list to the body, or into the open modal dialog (the rest of the page is inert under it). */
  function portal(node: HTMLDivElement) {
    menu = node;
    (select?.closest("dialog[open]") ?? document.body).append(node);
    place();
    if (active >= 0) activate(active);
    const scrolled = (event: Event) => {
      if (!node.contains(event.target as Node)) place();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!node.contains(target) && !select?.contains(target)) close();
    };
    const focused = (event: FocusEvent) => {
      if (event.target !== select) close();
    };
    document.addEventListener("scroll", scrolled, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focused);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focused);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      menu = undefined;
      node.remove();
    };
  }

  // New options while the list is open: close it rather than show stale rows.
  $effect.pre(() => {
    void rows;
    close();
  });
</script>

<select
  {...rest}
  bind:this={select}
  bind:value
  class={["app-select-control", className]}
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-controls={open ? menuId : rest["aria-controls"]}
  aria-activedescendant={open && active >= 0 ? rowId(active) : undefined}
  onpointerdown={pressed}
  onclick={clicked}
  onkeydown={keyed}
>
  {#each entries as entry, i (i)}
    {#if entry.group !== null}<optgroup label={entry.group}
        >{#each entry.rows as { option, index } (index)}<option value={option.value} disabled={option.disabled}
            >{option.label}</option
          >{/each}</optgroup
      >
    {:else}{#each entry.rows as { option, index } (index)}<option value={option.value} disabled={option.disabled}
          >{option.label}</option
        >{/each}{/if}
  {/each}
</select>

{#snippet row({ option, index }: Row)}
  <div
    class="app-select-option"
    class:is-active={index === active}
    id={rowId(index)}
    role="option"
    data-option={index}
    aria-selected={option.value === value}
    aria-disabled={Boolean(option.disabled)}
  >
    <span class="app-select-option-label">{option.label || " "}</span><span class="app-select-check" aria-hidden="true"
      >{option.value === value ? "✓" : ""}</span
    >
  </div>
{/snippet}

{#if open}<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus (keys stay on the select) -->
  <div
    class="app-select-menu"
    id={menuId}
    role="listbox"
    aria-label={menuLabel}
    {@attach portal}
    onpointerdown={(event) => {
      // Mouse and pen keep the select focused; touch keeps its native panning, so long lists still scroll.
      if (event.pointerType !== "touch") event.preventDefault();
    }}
    onpointermove={(event) => {
      const option = (event.target as Element).closest<HTMLElement>(".app-select-option");
      if (option) activate(Number(option.dataset.option), false);
    }}
    onclick={(event) => {
      const option = (event.target as Element).closest<HTMLElement>(".app-select-option");
      if (option) choose(Number(option.dataset.option));
    }}
  >
    {#each entries as entry, i (i)}
      {#if entry.group !== null}<div role="group" aria-label={entry.group}>
          <div class="app-select-group" aria-hidden="true">{entry.group}</div>
          {#each entry.rows as item (item.index)}{@render row(item)}{/each}
        </div>
      {:else}{#each entry.rows as item (item.index)}{@render row(item)}{/each}{/if}
    {/each}
  </div>{/if}
