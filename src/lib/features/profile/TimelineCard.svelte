<script lang="ts">
  /* Erfahrung or Ausbildung (old routes/(app)/profile/TimelineCard.svelte): the entries as a timeline, a row opens
     its sheet, the add row a new one. `editing` (an entry id) and `adding` are bound: `?edit=` and the completeness
     card open them. */
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import EntrySheet from "./EntrySheet.svelte";
  import { describe, KINDS, type Entry, type Kind } from "./entries.ts";

  let {
    kind,
    entries,
    editing = $bindable(null),
    adding = $bindable(false),
  }: { kind: Kind; entries: readonly Entry[]; editing?: number | null; adding?: boolean } = $props();

  const spec = $derived(KINDS[kind]);
  const open = $derived(entries.find((entry) => entry.id === editing) ?? null);
</script>

<section class="box l-stack paper-card" id={kind} aria-labelledby="{kind}-title">
  <h2 class="title-card" id="{kind}-title">{spec.label}</h2>
  <ul class="timeline l-list">
    {#each entries as entry (entry.id)}
      {@const info = describe(entry)}
      <li id="{kind}-{entry.id}">
        <button type="button" class="row" aria-haspopup="dialog" onclick={() => (editing = entry.id)}
          ><span class="when text-meta">{info.when}</span><span
            ><span class="title">{info.heading}</span>{#if info.meta}<span class="org text-meta">{info.meta}</span
              >{/if}</span
          ></button
        >
      </li>
    {:else}<li class="text-meta empty">{spec.empty}</li>{/each}
  </ul>
  <button type="button" class="add-row l-row" aria-haspopup="dialog" onclick={() => (adding = true)}
    ><span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span>{spec.add}</button
  >
</section>
{#if open}<EntrySheet {kind} entry={open} onclose={() => (editing = null)} />{/if}
{#if adding}<EntrySheet {kind} entry={null} onclose={() => (adding = false)} />{/if}

<style>
  .timeline > li {
    border-bottom: 1px solid var(--line-soft);
    scroll-margin-top: var(--space-4);
  }
  .timeline > li.empty {
    padding: var(--space-3) 0;
  }
  .row {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    gap: var(--space-4);
    width: 100%;
    padding: var(--space-4) 0;
    color: var(--ink);
    text-align: left;
  }
  .row:hover .title {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .when {
    padding-top: var(--space-half);
  }
  .title {
    display: block;
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .org {
    display: block;
  }
  .add-row {
    width: 100%;
    min-height: 48px;
    color: var(--grey);
    font-size: var(--text-ui);
    font-weight: 500;
    text-align: left;
  }
  .add-row:hover {
    color: var(--ink);
  }
  @media (max-width: 760px) {
    .row {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-half);
    }
  }
</style>
