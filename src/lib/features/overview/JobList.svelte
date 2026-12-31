<script lang="ts">
  /* Start's "Bewerbungen" (old routes/(app)/Overview.svelte:251-367, design "Start"): every application in four
     groups, each in its own order unless "Sortieren" picks Passung, Fortschritt or Firma A–Z: Braucht dich (most
     urgent first, the server's order), Wartet auf Antwort (longest wait first), Gemerkt (best Passung first) and
     Archiv (newest first, folded). The status tabs (Alle, Gemerkt, Beworben, Gespräch, Angebot, Archiv) narrow it to
     one flat list. Search and tabs run here and keep `?q=` and `?status=` current; the sort choice and folded groups
     are remembered in this browser. */
  import { onMount, untrack } from "svelte";
  import { replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import type { OverviewJob } from "#lib/server/features/jobs/overview.ts";
  import Button from "#lib/ui/Button.svelte";
  import Card from "#lib/ui/Card.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import SegmentedTabs from "#lib/ui/SegmentedTabs.svelte";
  import Select from "#lib/ui/Select.svelte";
  import JobRow from "./JobRow.svelte";
  import {
    groupOf,
    GROUPS,
    groupRows,
    isSort,
    isStatusFilter,
    ROWS_SHOWN,
    SORTS,
    STATUS_FILTERS,
    statusOf,
    statusRows,
    type GroupId,
    type SortId,
    type StatusId,
  } from "./list.ts";

  let {
    jobs,
    q: initialQ = "",
    status: initialStatus = "alle",
    offline = false,
  }: {
    jobs: readonly OverviewJob[];
    /** `?q=`: the search to start with. */
    q?: string;
    /** `?status=`: the status tab to start with; an unknown value shows Alle. */
    status?: string;
    /** `?offline=1`: Archiv starts open and the remembered folding is ignored. */
    offline?: boolean;
  } = $props();

  const SORT_KEY = "start-sort";
  const FOLDED_KEY = "start-folded-groups";

  let q = $state(untrack(() => initialQ));
  let sort = $state<SortId>("empfohlen");
  let status = $state<StatusId>(untrack(() => (isStatusFilter(initialStatus) ? initialStatus : "alle")));
  let folded = $state<GroupId[]>(untrack(() => (offline ? [] : ["archiv"])));
  let expanded = $state<string[]>([]); // "Alle N anzeigen": group ids, `status:<tab>` for a tab's list

  const needle = $derived(q.trim());
  const tabs = $derived(
    STATUS_FILTERS.map((filter) => ({
      key: filter.id,
      label: filter.label,
      count: filter.id === "alle" ? jobs.length : jobs.filter((job) => statusOf(job) === filter.id).length,
    })),
  );
  const statusLabel = $derived(STATUS_FILTERS.find((filter) => filter.id === status)?.label ?? "");
  /** One status tab's rows (null on Alle), its count and how many "Alle N anzeigen" still hides. */
  const flat = $derived.by(() => {
    if (status === "alle") return null;
    const hits = statusRows(jobs, status, needle, sort);
    const rows = needle || expanded.includes(`status:${status}`) ? hits : hits.slice(0, ROWS_SHOWN);
    return { count: hits.length, rows, more: hits.length - rows.length };
  });
  const sortHint = $derived(SORTS.find((choice) => choice.id === sort)?.hint ?? "");
  const groups = $derived(
    GROUPS.map((group) => {
      const hits = groupRows(jobs, group.id, needle, sort);
      const rows = needle || expanded.includes(group.id) ? hits : hits.slice(0, ROWS_SHOWN);
      return {
        ...group,
        hint: sortHint || group.hint,
        count: hits.length,
        rows,
        open: needle ? true : !folded.includes(group.id),
        more: hits.length - rows.length,
      };
    }).filter((group) => group.count),
  );
  const shown = $derived(flat ? flat.count : groups.reduce((sum, group) => sum + group.count, 0));

  function remember(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* not remembered */
    }
  }

  function sortBy(value: string) {
    if (!isSort(value)) return;
    sort = value;
    remember(SORT_KEY, sort);
  }

  function fold(id: GroupId) {
    folded = folded.includes(id) ? folded.filter((group) => group !== id) : [...folded, id];
    remember(FOLDED_KEY, JSON.stringify(folded));
  }

  /** Keeps `?q=` and `?status=` current without a navigation. */
  function keepUrl() {
    const url = new URL(window.location.href);
    if (q.trim()) url.searchParams.set("q", q.trim());
    else url.searchParams.delete("q");
    if (status !== "alle") url.searchParams.set("status", status);
    else url.searchParams.delete("status");
    replaceState(url, page.state);
  }

  function pick(key: string) {
    if (!isStatusFilter(key) || key === status) return;
    status = key;
    keepUrl();
  }

  onMount(() => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(FOLDED_KEY) || "null");
      if (Array.isArray(stored) && !offline) folded = GROUPS.map((g) => g.id).filter((id) => stored.includes(id));
    } catch {
      /* private mode or a broken value: the default stays */
    }
    try {
      const stored = window.localStorage.getItem(SORT_KEY);
      if (isSort(stored)) sort = stored;
    } catch {
      /* the default stays */
    }
  });
</script>

<Card title="Bewerbungen" class="start-list">
  {#snippet pills()}<span class="list-count">{shown}</span>{/snippet}
  {#snippet actions()}
    <label class="search-field">
      <HeaderIcon name="search" />
      <input
        type="search"
        name="q"
        bind:value={q}
        oninput={keepUrl}
        placeholder="Firma, Stelle oder Ort"
        aria-label="Bewerbungen durchsuchen"
        autocomplete="off"
      />
    </label>
  {/snippet}

  {#if jobs.length}
    <div class="list-tools">
      <SegmentedTabs
        items={tabs}
        current={status}
        label="Nach Status filtern"
        idPrefix="start-status"
        onchange={pick}
      />
      <label class="list-sort l-row"
        ><span class="text-meta">Sortieren</span><Select
          name="sort"
          value={sort}
          options={SORTS.map((choice) => ({ value: choice.id, label: choice.label }))}
          onchange={(event) => sortBy(event.currentTarget.value)}
        /></label
      >
    </div>
  {/if}

  <div
    class="groups"
    id="start-status-{status}"
    role={jobs.length ? "tabpanel" : undefined}
    aria-labelledby={jobs.length ? `start-status-tab-${status}` : undefined}
  >
    {#if flat}
      <div class="rows" data-status={status}>
        {#each flat.rows as job (job.id)}<JobRow {job} closed={groupOf(job) === "archiv"} />{/each}
        {#if flat.more > 0}<button
            type="button"
            class="group-more"
            onclick={() => (expanded = [...expanded, `status:${status}`])}>Alle {flat.count} anzeigen</button
          >{/if}
      </div>
      {#if !flat.count}<p class="list-empty">
          {needle ? `Keine Bewerbung passt zu „${needle}“.` : `Noch keine Bewerbung im Status ${statusLabel}.`}
        </p>{/if}
    {:else}
      {#each groups as group (group.id)}
        <section class="group" data-group={group.id} aria-label={group.label}>
          <h3>
            <button type="button" class="group-toggle l-row" aria-expanded={group.open} onclick={() => fold(group.id)}
              ><span class="group-label">{group.label}</span><span class="group-count">{group.count}</span><span
                class="group-hint text-meta">{group.hint}</span
              ><span class="spacer"></span><HeaderIcon name="chevron-down" size="md" /></button
            >
          </h3>
          {#if group.open}
            <div class="rows">
              {#each group.rows as job (job.id)}<JobRow {job} closed={group.id === "archiv"} />{/each}
              {#if group.more > 0}<button
                  type="button"
                  class="group-more"
                  onclick={() => (expanded = [...expanded, group.id])}>Alle {group.count} anzeigen</button
                >{/if}
            </div>
          {/if}
        </section>
      {/each}
      {#if needle && !groups.length}<p class="list-empty">Keine Bewerbung passt zu „{needle}“.</p>{/if}
    {/if}
    {#if !jobs.length}<div class="list-empty">
        <p>
          Noch nichts gespeichert. Mach auf einer Stellenanzeige einen Rechtsklick und wähle <b>Job speichern</b>, oder
          leg eine Bewerbung von Hand an.
        </p>
        <Button variant="primary" href="/jobs/new"><HeaderIcon name="plus" />Stelle hinzufügen</Button>
      </div>{/if}
  </div>
</Card>

<style>
  /* The card's head: title and count on the left, the search on the right; below it the status tabs and Sortieren.
     Card's own head rule gives the title the room; here the count takes it. */
  :global(.start-list.card-box) {
    gap: var(--space-2);
    padding: var(--space-6) var(--space-4) var(--space-4);
  }
  :global(.start-list.card-box .card-head) {
    padding: 0 var(--space-2);
  }
  :global(.start-list.card-box .card-head > h2) {
    flex: none;
  }
  :global(.start-list.card-box .card-actions) {
    flex: 0 1 auto;
    flex-wrap: nowrap;
    gap: var(--space-4);
  }
  .list-count {
    flex: 1;
    color: var(--grey);
    font-size: var(--text-small);
  }
  .list-tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    margin: var(--space-1) var(--space-2) var(--space-2);
  }
  .list-sort {
    flex: none;
    gap: var(--space-2);
    margin-left: auto;
  }
  .list-sort :global(select) {
    background-color: var(--surface);
  }
  .search-field {
    flex: 0 1 320px;
    background: var(--surface);
  }
  .groups {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .group {
    margin-top: var(--space-2);
  }
  .group-toggle {
    width: 100%;
    height: var(--control);
    padding: 0 var(--space-3);
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-size: var(--text-small);
    text-align: left;
  }
  .group-toggle:hover {
    background: var(--surface);
  }
  .group-label {
    font-weight: 600;
  }
  .group-count {
    color: var(--grey);
  }
  .group-hint {
    margin-left: var(--space-2);
  }
  .spacer {
    flex: 1;
  }
  .group-toggle :global(svg.lucide) {
    color: var(--grey);
    transition: transform 0.15s;
  }
  .group-toggle[aria-expanded="true"] :global(svg.lucide) {
    transform: rotate(180deg);
  }
  .rows {
    display: flex;
    flex-direction: column;
  }
  .group-more {
    align-self: flex-start;
    height: var(--control-small);
    margin: var(--space-half) 0 0 var(--space-16);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .list-empty {
    margin: var(--space-2) var(--space-3);
    color: var(--grey);
    font-size: var(--text-ui);
  }
  .list-empty p {
    margin-bottom: var(--space-3);
  }

  @media (max-width: 760px) {
    :global(.start-list.card-box) {
      padding: var(--space-5) var(--space-3) var(--space-3);
    }
    :global(.start-list.card-box .card-actions) {
      flex: 1 1 100%;
      flex-wrap: wrap;
    }
    .search-field {
      flex: 1 1 100%;
    }
    .group-hint {
      display: none;
    }
  }
</style>
