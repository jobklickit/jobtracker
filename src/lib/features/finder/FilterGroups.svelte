<script lang="ts">
  /* The hand-set filters as groups of pills (Arbeitsmodell, Anstellung, …, Pendelzeit, Passung): the finder's
     "Filter" sheet and the agent sheet's filter box. A chosen pill is filled ink with a check. */
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import { GROUPS, isOn, toggled, type Query } from "./filters.ts";

  let {
    hand,
    fit = true,
    disabled = false,
    onchange,
  }: {
    hand: Query;
    fit?: boolean; // with the Passung group (the agent sheet has "Melden ab Passung" instead)
    disabled?: boolean;
    onchange: (hand: Query) => void;
  } = $props();
  const uid = $props.id();
</script>

{#each GROUPS.filter((group) => fit || group.label !== "Passung") as group, i (group.label)}
  <div class="filter-group l-stack" role="group" aria-labelledby="{uid}-{i}">
    <span class="filter-group-label" id="{uid}-{i}">{group.label}</span>
    <div class="filter-group-options l-cluster">
      {#each group.options as choice (choice.key + choice.value)}<button
          type="button"
          aria-pressed={isOn(hand, choice)}
          {disabled}
          onclick={() => onchange(toggled(hand, group, choice))}
          >{#if isOn(hand, choice)}<HeaderIcon name="check" size="xs" />{/if}{choice.label}</button
        >{/each}
    </div>
  </div>
{/each}

<style>
  .filter-group {
    gap: var(--space-2);
  }
  .filter-group-label {
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--control-compact);
    padding: 0 var(--space-3);
    border-radius: var(--radius-pill);
    background: var(--option-bg, var(--paper)); /* the finder's menu sets --surface: it sits on white */
    color: var(--ink);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  button:hover:not(:disabled, [aria-pressed="true"]) {
    background: var(--hover);
  }
  button[aria-pressed="true"] {
    background: var(--ink);
    color: var(--paper);
  }
</style>
