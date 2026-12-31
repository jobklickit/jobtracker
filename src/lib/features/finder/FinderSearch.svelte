<script lang="ts">
  /* The finder's search: the user's words in a white pill with the ink "Suchen", the chips below it (the AI's grey
     under "KI Erkannte Filter", the hand-set ones ringed), the "Filter" sheet, "Als Agent speichern" and the AI's
     one open question. The requests stay with JobFinder; this reports what was asked for. */
  import type { FinderActions } from "./actions.svelte.ts";
  import Button from "#lib/ui/Button.svelte";
  import EditSheet from "#lib/ui/EditSheet.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import AiTag from "#lib/ui/AiTag.svelte";
  import StatusMessage from "#lib/ui/StatusMessage.svelte";
  import FilterChips from "./FilterChips.svelte";
  import FilterGroups from "./FilterGroups.svelte";
  import { chipsOf, type Query, type SearchFilter } from "./filters.ts";

  let {
    wish = $bindable(),
    hand = $bindable(),
    question = $bindable(),
    sent,
    saving,
    canSave,
    saved,
    moreFilters,
    onsearch,
    ondrop,
    onrefilter,
    onanswer,
    onsave,
  }: {
    wish: string;
    hand: Query;
    question: string;
    sent: { reason: string; filters: SearchFilter[]; refused: string; ai?: boolean | null } | null;
    saving: FinderActions;
    canSave: boolean; // a job agent is configured: the search can become one
    saved: boolean; // this search was saved as an agent
    moreFilters: string; // the search on the job database's website, with the way back
    onsearch: () => void;
    ondrop: (filter: SearchFilter) => void;
    onrefilter: () => void; // the sheet set other filters by hand
    onanswer: () => void;
    onsave: () => void;
  } = $props();

  const chips = $derived(chipsOf(sent?.filters ?? [], hand));
  const aiChips = $derived(!!sent?.ai && chips.some((chip) => !chip.hand));

  // "Filter": the sheet changes a copy of the hand-set filters; its button searches with them.
  let draft = $state<Query | null>(null);
  function apply() {
    const changed = JSON.stringify(draft) !== JSON.stringify(hand);
    if (draft && changed) hand = draft;
    draft = null;
    if (changed) onrefilter();
  }
  const set = $derived(chips.filter((chip) => chip.hand).length);
</script>

<form
  class="finder-search l-stack"
  method="POST"
  action="?/search"
  aria-busy={saving.key === "search" || saving.key === "refine"}
  onsubmit={(event) => {
    event.preventDefault();
    onsearch();
  }}
>
  <label class="search-box l-row">
    <HeaderIcon name="search" />
    <input
      type="search"
      name="wish"
      bind:value={wish}
      maxlength="1000"
      aria-label="Was möchtest du machen?"
      placeholder="Was möchtest du machen?"
    />
    <Button variant="ink" type="submit" aria-busy={saving.key === "search" || undefined} disabled={saving.pending}
      >{saving.key === "search" ? "Sucht …" : "Suchen"}</Button
    >
  </label>
  <input type="hidden" name="hand" value={JSON.stringify(hand)} />
  <div class="chips l-cluster-center">
    {#if aiChips}<span class="chips-label text-meta" title={sent?.reason || "Aus deinem Satz und deinem Profil erkannt"}
        ><AiTag />Erkannte Filter</span
      >{/if}
    <FilterChips filters={chips} disabled={saving.pending} {ondrop} />
    <Button variant="ink" size="small" aria-haspopup="dialog" onclick={() => (draft = { ...hand })}
      ><HeaderIcon name="sliders-horizontal" />Filter{#if set}<span class="set-count">{set}</span>{/if}</Button
    >
    {#if canSave && sent}
      {#if saved}<span class="saved-pill pill"><HeaderIcon size="sm" name="check" />Als Agent gespeichert</span
        >{:else}<button type="button" class="save-search pill" onclick={onsave}
          ><HeaderIcon size="sm" name="bell" />Als Agent speichern</button
        >{/if}
    {/if}
  </div>
  {#if question}
    <div class="ask on-marker l-cluster-center" role="status">
      <AiTag />
      <span class="ask-text">{question}</span>
      <Button variant="ink" disabled={saving.pending} onclick={onanswer}>Ja, zeigen</Button>
      <Button variant="paper" onclick={() => (question = "")}>Nein</Button>
    </div>
  {/if}
  {#if sent?.refused}<StatusMessage kind="error"
      >Die Jobsuche hat einen Filter abgelehnt ({sent.refused}). Gesucht wurde daher ohne Ort.</StatusMessage
    >{/if}
</form>

<EditSheet
  open={draft !== null}
  heading="Filter"
  saveLabel="Stellen anzeigen"
  onsave={apply}
  onclose={() => (draft = null)}
>
  {#if draft}
    <div class="filter-groups l-stack">
      <FilterGroups hand={draft} onchange={(next) => (draft = next)} />
    </div>
    <div class="sheet-links l-row-between">
      <Button size="small" variant="quiet" disabled={!Object.keys(draft).length} onclick={() => (draft = {})}
        >Zurücksetzen</Button
      >
      {#if sent}<a class="jobdata-link" href={moreFilters}>Orte und mehr Filter in der offenen Jobsuche</a>{/if}
    </div>
  {/if}
</EditSheet>

<style>
  /* The search: a white pill with the ink "Suchen", the chips and the AI's question below. */
  .finder-search {
    gap: var(--space-3);
  }
  .search-box {
    height: 60px;
    padding: 0 var(--space-2) 0 var(--space-5);
    border-radius: var(--radius-pill);
    background: var(--paper);
    box-shadow: var(--shadow-card);
  }
  .search-box:focus-within {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .search-box > :global(svg.lucide) {
    flex: none;
    width: var(--icon);
    height: var(--icon);
    margin: 0;
  }
  .search-box input {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 0 2px; /* room for the caret, else the input clips it at its edge */
    border: 0;
    outline: none;
    background: transparent;
    box-shadow: none;
    font-size: var(--text-body);
  }
  .chips {
    padding: 0 var(--space-1);
  }
  .chips-label {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    margin-right: var(--space-half);
  }
  .set-count {
    min-width: var(--control-tag);
    padding: 0 var(--space-1);
    border-radius: var(--radius-pill);
    background: var(--marker);
    color: var(--on-marker);
    font-size: var(--text-caption);
    line-height: var(--control-tag);
    text-align: center;
  }
  .filter-groups {
    --option-bg: var(--surface);
    gap: var(--space-5);
  }
  .sheet-links {
    flex-wrap: wrap;
  }
  .jobdata-link {
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .save-search,
  .saved-pill {
    gap: var(--space-2);
    min-height: var(--control-compact);
    font-weight: 600;
  }
  .save-search {
    border: 1px dashed var(--hollow-strong);
    color: var(--ink);
  }
  .save-search:hover {
    background: var(--hover);
  }
  .saved-pill {
    background: var(--ink);
    color: var(--paper);
  }
  .ask {
    gap: var(--space-3);
    padding: var(--space-3) var(--space-3) var(--space-3) var(--space-5);
    border-radius: var(--radius-lg);
    background: var(--marker-soft);
    color: var(--on-marker-soft);
  }
  .ask-text {
    flex: 1 1 240px;
    font-size: var(--text-ui);
  }
</style>
