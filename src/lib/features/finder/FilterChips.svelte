<script lang="ts">
  /* A search's filters as pills, each dropped with ×: grey ones the AI (or the profile) set, ringed ones set by
     hand. The parent decides what a drop does (finder: search again, agent sheet: on Speichern). */
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import type { SearchFilter } from "./filters.ts";

  let {
    filters,
    disabled = false,
    ondrop,
  }: {
    filters: SearchFilter[];
    disabled?: boolean;
    ondrop: (filter: SearchFilter) => void;
  } = $props();
</script>

{#each filters as filter (filter.key)}<button
    type="button"
    class="filter-chip pill pill-grey"
    class:hand={filter.hand}
    {disabled}
    title="{filter.label}: {filter.hand ? 'von dir gesetzt' : 'erkannt'}"
    aria-label="Filter {filter.value} entfernen"
    onclick={() => ondrop(filter)}>{filter.value}<HeaderIcon name="x" size="xs" /></button
  >{/each}

<style>
  .filter-chip {
    gap: var(--space-2);
    max-width: 100%;
    min-height: var(--control-compact);
    padding: 0 var(--space-3) 0 var(--space-4);
    overflow-wrap: anywhere;
    text-align: left;
  }
  .filter-chip.hand {
    background: var(--paper);
    box-shadow: inset 0 0 0 1.5px var(--ink);
  }
  .filter-chip.hand:hover:not(:disabled) {
    background: var(--surface);
  }
  .filter-chip :global(svg.lucide) {
    flex: none;
    color: var(--grey);
  }
</style>
