<script lang="ts" module>
  import type { Watch } from "#lib/server/features/finder/queries.ts";
  import type { WatchNotify as Notify } from "#lib/server/features/finder/rules.ts";
  import type { Query, SearchFilter } from "./filters.ts";

  export type { Notify, Watch };
  /** An agent's chip; the app's record stays the same when the job agent's copy goes (paused) or is saved anew. */
  export const sourceOf = (watch: Pick<Watch, "agent" | "id">) =>
    watch.agent !== null ? `a${watch.agent}` : `w${watch.id}`;
  // The finder's search an agent starts from ("Als Agent speichern").
  export interface AgentSearch {
    wish: string;
    url: string; // the job database's website with the search
    filters: SearchFilter[]; // the server's rows
    hand: Query;
    matches?: number;
  }
</script>

<script lang="ts">
  /* Where the suggestions come from, as chips over the list: all, the user's own searches, or one search agent; the
     chosen agent can be changed, paused or resumed. One sheet adds or changes an agent. A new one starts from the
     finder's search: its words, its filters and the filters set by hand, which the sheet shows ringed and can change
     (the server keeps them over the AI's and checks the agent's hits against them).
     Without a search the server builds one from the words. The job agent has no update, so "Fertig" saves it anew
     (replace_watch). Melden ab Passung and Benachrichtigen live in the app (SearchAgent). */
  import { formatDate, formatDateTime } from "#lib/ui/dates.ts";
  import EditSheet from "#lib/ui/EditSheet.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import Select from "#lib/ui/Select.svelte";
  import StatusMessage from "#lib/ui/StatusMessage.svelte";
  import FilterChips from "./FilterChips.svelte";
  import FilterGroups from "./FilterGroups.svelte";
  import { chipsOf, dropHand, queryOf, without } from "./filters.ts";

  let {
    watches,
    source = $bindable("all"),
    counts,
    current = null,
    mail = false,
    pending,
    error = "",
    notice = "",
    send,
  }: {
    watches: Watch[] | null; // null: the job agent isn't configured or can't be reached
    source?: string; // the chip chosen: "all", "own" or an agent's sourceOf()
    counts: Record<string, number>; // open suggestions per chip
    current?: AgentSearch | null; // the finder's search: "+ Agent" starts from it
    mail?: boolean; // e-mail is set up: "Benachrichtigen" is offered
    pending: string | number | null;
    error?: string;
    notice?: string;
    send: (action: string, fields: Record<string, unknown>, key: string) => Promise<unknown>;
  } = $props();

  interface Draft {
    watch: Watch | null; // null: a new one
    name: string;
    brief: string;
    base: string; // the search it starts from ("" for a new one without: built from the words)
    rows: SearchFilter[]; // its filters as the server described them
    search: Query; // its own (not hand-set) filters, as they will be saved
    hand: Query;
    minFit: number;
    notify: Notify;
    matches?: number;
  }
  const NOTIFY: [Notify, string][] = [
    ["instant", "Sofort bei sehr guter Passung, sonst täglich"],
    ["daily", "Täglich um 8 Uhr"],
    ["weekly", "Wöchentlich am Montag"],
    ["app", "Nur in der App"],
  ];
  const FITS = [0, 4, 5, 6];
  function toUrl(base: string, query: Query) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query))
      for (const item of Array.isArray(value) ? value : [value]) params.append(name, String(item));
    return `${base.split("?")[0]}?${params}`;
  }
  // A search's own filters: the hand-set params and the commute's radius are the hand's.
  function ownOf(url: string, hand: Query) {
    let query = queryOf(url);
    for (const key of Object.keys(hand)) query = without(query, key);
    if (hand.commute) delete query.radius_km;
    return query;
  }

  let draft = $state<Draft | null>(null);
  const chips = $derived(draft ? chipsOf(draft.rows, draft.hand, false) : []);

  /** "Als Agent speichern" and "+ Agent": a new agent from the finder's search, or from nothing. */
  export function createFrom(search: AgentSearch | null) {
    const { min_fit, ...hand } = search?.hand ?? {};
    draft = {
      watch: null,
      name: (search?.wish ?? "").slice(0, 200),
      brief: search?.wish ?? "",
      base: search?.url ?? "",
      rows: search?.filters ?? [],
      search: search ? ownOf(search.url, search.hand) : {},
      hand,
      minFit: Number(min_fit) || 4,
      notify: mail ? "instant" : "app",
      matches: search?.matches,
    };
  }
  function edit(watch: Watch) {
    draft = {
      watch,
      name: watch.name,
      brief: watch.brief,
      base: watch.url,
      rows: watch.filters,
      search: ownOf(watch.url, watch.hand),
      hand: { ...watch.hand },
      minFit: watch.minFit,
      notify: watch.notify,
    };
  }
  function drop(filter: SearchFilter) {
    if (!draft) return;
    if (filter.hand) draft.hand = dropHand(draft.hand, filter.key);
    else {
      draft.search = without(draft.search, filter.key);
      draft.rows = draft.rows.filter((row) => row.key !== filter.key);
    }
  }
  async function save() {
    if (!draft) return;
    const { watch } = draft;
    const fields = {
      id: watch?.id ?? null,
      agent: watch?.agent ?? null,
      name: draft.name,
      wish: draft.brief,
      search: draft.base && Object.keys(draft.search).length ? toUrl(draft.base, draft.search) : "",
      hand: draft.hand,
      min_fit: draft.minFit,
      notify: draft.notify,
      // A weekly mail searches weekly; otherwise daily (an agent only in the app keeps its rhythm).
      every_hours: draft.notify === "weekly" ? 168 : draft.notify === "app" && watch ? watch.everyHours : 24,
    };
    if (await send(watch ? "editWatch" : "watch", fields, "watch")) draft = null;
  }
  async function remove() {
    const watch = draft?.watch;
    if (!watch || !window.confirm(`Suchagent „${watch.name}“ löschen?`)) return;
    if (await send("unwatch", { id: watch.id, agent: watch.agent }, "unwatch")) draft = null;
  }
  // The agent service can't pause: pausing deletes its copy and keeps the search in the app until resumed.
  function flip(watch: Watch) {
    void send(
      watch.paused ? "resumeWatch" : "pauseWatch",
      { id: watch.id, agent: watch.agent },
      `pause-${sourceOf(watch)}`,
    );
  }
  const chosen = $derived(watches?.find((watch) => sourceOf(watch) === source));
  // Whose fault it was and what happens next: the agent tries again on its schedule, whatever went wrong.
  function failure({ lastRun, everyHours, refused }: Watch) {
    const ran = lastRun ? new Date(lastRun) : null;
    const run = ran ? `Die Suche am ${formatDateTime(ran)}` : "Die letzte Suche";
    if (refused)
      return `${run} hat nicht geklappt: Die Jobsuche nimmt die Filter nicht an. Bitte bearbeite den Agenten und nimm einen Filter weg.`;
    const next = ran ? new Date(ran.getTime() + everyHours * 3_600_000) : null;
    const when = next && next.getTime() > Date.now() ? `am ${formatDateTime(next)}` : "in Kürze";
    return `${run} hat wegen einer Störung bei uns nicht geklappt. Der Agent versucht es ${when} von selbst noch einmal.`;
  }
  // "Neu" on an agent: what it found that you haven't looked at yet.
  function status(watch: Watch) {
    if (watch.paused) return "Pausiert";
    if (watch.failed) return failure(watch);
    const last = watch.lastRun ? `zuletzt ${formatDateTime(new Date(watch.lastRun))}` : "";
    if (watch.open)
      return `${watch.open} ${watch.open === 1 ? "neue Stelle" : "neue Stellen"} für dich${last ? `, ${last}` : ""}`;
    return last ? `Nichts Neues, ${last}` : "Noch nicht gelaufen";
  }
</script>

{#snippet chip(id: string, label: string, agent = false)}<button
    type="button"
    class="source pill"
    aria-pressed={source === id}
    onclick={() => (source = id)}
    >{#if agent}<HeaderIcon size="sm" name="bell" />{/if}<span class="source-name">{label}</span><span
      class="source-count">{counts[id] ?? 0}</span
    ></button
  >{/snippet}

<section class="agents l-stack" aria-label="Woher die Vorschläge kommen">
  {#if watches === null}<p class="note text-meta">
      Suchagenten sind gerade nicht erreichbar. Was sie schon gefunden haben, bleibt in deinen Vorschlägen.
    </p>{:else}<div class="sources l-cluster-center">
      {#if watches.length}
        {@render chip("all", "Alle")}
        {@render chip("own", "Aus deiner Suche")}
        {#each watches as watch (sourceOf(watch))}{@render chip(sourceOf(watch), watch.name, true)}{/each}
      {/if}
      <button type="button" class="add pill" aria-label="Neuen Suchagenten anlegen" onclick={() => createFrom(current)}
        ><HeaderIcon size="xs" name="plus" />Agent</button
      >
      {#if chosen}
        {@const watch = chosen}
        <button type="button" class="link" onclick={() => edit(watch)}>Agent bearbeiten</button>
        <button
          type="button"
          class="link"
          disabled={pending !== null}
          aria-busy={pending === `pause-${sourceOf(watch)}` || undefined}
          onclick={() => flip(watch)}>{watch.paused ? "Fortsetzen" : "Pausieren"}</button
        >
      {/if}
    </div>
    {#if chosen}<p class="note text-meta" class:failed={chosen.failed}>{status(chosen)}</p>{/if}{/if}
  {#if notice}<StatusMessage kind="success">{notice}</StatusMessage>{/if}
  {#if error && !draft}<StatusMessage kind="error">{error}</StatusMessage>{/if}
</section>

<EditSheet
  open={draft !== null}
  heading={draft?.watch ? "Suchagent bearbeiten" : "Neuer Suchagent"}
  busy={pending === "watch" || pending === "unwatch"}
  error={draft ? error : ""}
  canSave={!!draft && (!!draft.base || !!draft.brief.trim())}
  saveLabel={draft?.watch ? "Fertig" : "Agent starten"}
  ondelete={draft?.watch ? () => void remove() : undefined}
  onsave={() => void save()}
  onclose={() => (draft = null)}
>
  {#if draft}
    <label class="sheet-field"
      >Name<input bind:value={draft.name} maxlength="200" placeholder="z. B. Data Science Stuttgart" /></label
    >
    <label class="sheet-field"
      >Was soll er suchen?<textarea bind:value={draft.brief} rows="3" maxlength="1000"></textarea><span
        class="sheet-hint">In deinen Worten. Die KI sucht danach, deine Filter unten gelten immer.</span
      ></label
    >
    <div class="sheet-group">
      <span class="sheet-legend">Filter</span>
      <div class="chips-row l-cluster-center">
        <FilterChips filters={chips} ondrop={drop} />
        {#if !chips.length}<span class="sheet-hint">Keine Filter. Der Agent sucht nur nach deinem Text.</span>{/if}
      </div>
      <div class="filter-box callout l-stack">
        <FilterGroups hand={draft.hand} fit={false} onchange={(hand) => draft && (draft.hand = hand)} />
      </div>
      <p class="sheet-hint">Grau: von der KI erkannt. Mit Rahmen: von dir gesetzt.</p>
    </div>
    <div class="sheet-group" role="group" aria-labelledby="fit-label">
      <span class="sheet-legend" id="fit-label">Melden ab Passung</span>
      <div class="fit-options l-cluster-center">
        {#each FITS as fit (fit)}<button
            type="button"
            aria-pressed={draft.minFit === fit}
            onclick={() => draft && (draft.minFit = fit)}>{fit ? `ab ${fit}/8` : "Alle"}</button
          >{/each}
      </div>
    </div>
    {#if mail}<label class="sheet-field"
        >Benachrichtigen<Select
          value={draft.notify}
          options={NOTIFY.map(([value, label]) => ({ value, label }))}
          onchange={(event) => draft && (draft.notify = event.currentTarget.value as Notify)}
        /></label
      >{/if}
    {#if draft.watch}<p class="sheet-info callout text-meta">
        {draft.watch.since ? `Läuft seit ${formatDate(new Date(draft.watch.since))}. ` : ""}{draft.watch.found}
        {draft.watch.found === 1 ? "Stelle" : "Stellen"} gefunden, {draft.watch.kept} davon gemerkt.
      </p>{:else if draft.matches !== undefined}<p class="sheet-info new callout text-meta">
        Vorschau: aktuell {draft.matches} passende {draft.matches === 1 ? "Stelle" : "Stellen"}.
      </p>{/if}
  {/if}
</EditSheet>

<style>
  .agents {
    gap: var(--space-2);
  }
  .source,
  .add {
    gap: var(--space-2);
    min-height: var(--control-compact);
    color: var(--ink);
    font-weight: 600;
  }
  .source {
    max-width: 100%;
    background: var(--paper);
  }
  .source:hover {
    background: var(--hover);
  }
  .source[aria-pressed="true"] {
    background: var(--fill);
    color: var(--on-fill);
  }
  .source-name {
    overflow: hidden;
    max-width: 240px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .source-count {
    color: var(--grey);
    font-weight: 500;
  }
  .source[aria-pressed="true"] .source-count {
    color: var(--on-fill-soft);
  }
  .add {
    border: 1px dashed var(--hollow-strong);
  }
  .add:hover {
    background: var(--hover);
  }
  .link {
    min-height: var(--control-compact);
    padding: 0 var(--space-1);
    color: var(--ink);
    font-size: var(--text-meta);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .note {
    padding: 0 var(--space-1);
  }
  .note.failed {
    color: var(--danger);
  }

  .filter-box {
    gap: var(--space-3);
    padding: var(--space-4);
  }
  .fit-options button {
    min-height: var(--control-small);
    padding: 0 var(--space-4);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .fit-options button[aria-pressed="true"] {
    background: var(--ink);
    color: var(--paper);
  }
  .sheet-info {
    padding: var(--space-4);
  }
  .sheet-info.new {
    background: var(--marker-soft);
    color: var(--on-marker-soft);
  }
</style>
