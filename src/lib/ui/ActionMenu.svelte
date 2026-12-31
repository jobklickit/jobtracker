<script lang="ts">
  /* A dropdown menu on <details>: the trigger is the summary, the rows are the caller's (.menu-item buttons and
     links). An outside click or Escape closes it; Escape returns focus to the trigger. `close(true)` does the same
     from a row. */
  import { onMount, type Snippet } from "svelte";
  import type { HTMLDetailsAttributes } from "svelte/elements";
  import HeaderIcon from "./HeaderIcon.svelte";
  import type { IconName } from "./icons.ts";
  type Props = Omit<HTMLDetailsAttributes, "children" | "open"> & {
    label: string;
    icon?: IconName;
    open?: boolean;
    align?: "start" | "end";
    children?: Snippet;
    iconOnly?: boolean;
    triggerClass?: string;
    /** Custom trigger content instead of icon + label (the label stays its accessible name). */
    trigger?: Snippet;
  };
  let {
    label,
    icon,
    open = $bindable(false),
    align = "end",
    children,
    iconOnly = false,
    triggerClass = "btn btn-small",
    trigger,
    class: className = "",
    ...rest
  }: Props = $props();
  // The panel is anchored to its own trigger, so it can flip to whichever side has room (CSS anchor positioning).
  const uid = $props.id();
  const anchor = `--menu-${uid}`;
  let root: HTMLDetailsElement;
  let summary: HTMLElement;
  export function close(restoreFocus = false) {
    open = false;
    if (restoreFocus) summary?.focus();
  }
  onMount(() => {
    const outside = (event: MouseEvent) => {
      if (open && !root.contains(event.target as Node)) close();
    };
    const escaped = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open) {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener("click", outside);
    document.addEventListener("keydown", escaped);
    return () => {
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", escaped);
    };
  });
</script>

<details
  {...rest}
  bind:this={root}
  bind:open
  class="action-menu {className}"
  data-align={align}
  style:--anchor={anchor}
>
  <summary bind:this={summary} class={triggerClass} aria-label={label} aria-expanded={open} style:anchor-name={anchor}>
    {#if trigger}{@render trigger()}{:else}
      {#if icon || iconOnly}<HeaderIcon name={icon || "more"} />{/if}
      {#if !iconOnly}{label}{/if}
    {/if}
  </summary>
  <div class="action-menu-panel" style:position-anchor={anchor}>{@render children?.()}</div>
</details>

<style>
  .action-menu {
    position: relative;
    display: inline-block;
  }
  summary {
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  .action-menu-panel {
    position: absolute;
    z-index: 60;
    inset-block-start: calc(100% + var(--space-2));
    inset-inline-end: 0;
    min-width: 200px;
    max-width: min(360px, calc(100vw - var(--space-6)));
    max-height: calc(100dvh - var(--space-8));
    overflow-y: auto;
    padding: var(--space-2);
    border-radius: var(--radius-md); /* design menu: white, soft shadow; rows 16 - 6 = 10px (.menu-item) */
    background: var(--paper);
    box-shadow:
      var(--shadow-lg),
      0 0 0 1px var(--line); /* the hairline keeps it apart from the page in dark mode */
  }
  [data-align="start"] > .action-menu-panel {
    inset-inline-start: 0;
    inset-inline-end: auto;
  }
  /* Browsers with anchor positioning (Chrome 128, Safari 26, Firefox 147): open below the trigger toward the aligned
     side and flip when that runs off screen. The details must not be the containing block, or the flip only checks
     the space inside it. Older browsers keep the fixed insets above. */
  @supports (position-area: bottom) {
    .action-menu {
      position: static;
    }
    .action-menu-panel {
      inset: auto;
      margin-block-start: var(--space-2);
      position-area: bottom span-left;
      position-try-fallbacks:
        flip-inline,
        flip-block,
        flip-block flip-inline;
    }
    [data-align="start"] > .action-menu-panel {
      inset: auto;
      position-area: bottom span-right;
    }
  }
</style>
