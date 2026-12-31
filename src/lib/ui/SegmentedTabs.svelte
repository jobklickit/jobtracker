<script lang="ts">
  /* The app's segmented tab bar (.segmented-tabs): a pale track, the current tab as a paper pill. `numbered` shows
     each tab as a step (1, 2, 3 …). Arrow keys, Home and End move between tabs (roving tabindex). When the bar
     scrolls (phones), the selected tab is scrolled into view, horizontally only: changing a tab never scrolls the
     page. An item's optional `count` follows its label in grey (Start's status tabs). */
  let {
    items,
    current,
    label,
    idPrefix,
    numbered = false,
    onchange,
  }: {
    items: readonly { key: string; label: string; count?: number }[];
    current: string;
    label: string;
    /** Tab ids are `${idPrefix}-tab-${key}`, panels `${idPrefix}-${key}`. */
    idPrefix: string;
    numbered?: boolean;
    onchange: (key: string) => void;
  } = $props();

  const tabs: Record<string, HTMLButtonElement | undefined> = $state({});
  let bar = $state<HTMLDivElement>();

  function keys(event: KeyboardEvent, index: number) {
    const last = items.length - 1;
    const next = ({ ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last } as Record<string, number>)[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    const item = items[(next + items.length) % items.length];
    if (!item) return;
    onchange(item.key);
    tabs[item.key]?.focus({ preventScroll: true });
  }

  function reveal(node: HTMLElement, key: string) {
    const active = tabs[key];
    if (!active || node.scrollWidth <= node.clientWidth) return;
    const bounds = node.getBoundingClientRect();
    const selected = active.getBoundingClientRect();
    if (selected.left < bounds.left) node.scrollLeft -= bounds.left - selected.left;
    else if (selected.right > bounds.right) node.scrollLeft += selected.right - bounds.right;
  }

  $effect(() => {
    const node = bar;
    const key = current;
    if (!node) return;
    let frame = requestAnimationFrame(() => reveal(node, key));
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => reveal(node, key));
    });
    resized.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
    };
  });
</script>

<div class="segmented-tabs" class:numbered role="tablist" aria-label={label} bind:this={bar}>
  {#each items as item, index (item.key)}<button
      bind:this={tabs[item.key]}
      type="button"
      role="tab"
      id="{idPrefix}-tab-{item.key}"
      aria-controls="{idPrefix}-{item.key}"
      aria-selected={current === item.key}
      tabindex={current === item.key ? 0 : -1}
      onclick={() => onchange(item.key)}
      onkeydown={(event) => keys(event, index)}
      >{#if numbered}<span class="step" aria-hidden="true">{index + 1}</span
        >{/if}{item.label}{#if item.count !== undefined}{" "}<span class="tab-count">{item.count}</span>{/if}</button
    >{/each}
</div>

<style>
  /* As wide as its tabs, also inside grid or flex parents that would stretch it. */
  .segmented-tabs {
    justify-self: start;
    align-self: start;
    width: fit-content;
  }
  .tab-count {
    margin-left: calc(var(--space-1) - var(--space-2));
    color: var(--grey);
    font-weight: 500;
  }
  .step {
    display: grid;
    place-items: center;
    width: var(--icon-lg);
    height: var(--icon-lg);
    border-radius: 50%;
    background: var(--line);
    color: var(--ink);
    font-size: var(--text-caption);
    font-weight: 700;
  }
  [aria-selected="true"] .step {
    background: var(--ink);
    color: var(--paper);
  }
  @media (max-width: 760px) {
    .numbered {
      width: 100%;
      gap: 0;
      padding: var(--space-half);
    }
    .numbered > button {
      flex: 1;
      gap: var(--space-1);
      padding: var(--space-2) var(--space-1);
      font-size: var(--text-caption);
    }
    .step {
      width: var(--icon);
      height: var(--icon);
    }
  }
</style>
