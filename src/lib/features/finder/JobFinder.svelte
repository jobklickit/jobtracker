<script lang="ts">
  /* Jobs (/entdecken), built like the public job search (jobdata): the search, where the suggestions come from (all,
     the user's searches, each Suchagent), the open suggestions as a list and the picked one beside it (on narrow
     screens in a sheet), Merken or Verwerfen (buttons, ←/→). The AI builds the search from the user's words and
     profile; its filters show as grey chips under "KI Erkannte Filter", the ones set by hand in "Filter" ringed.
     Hand-set filters win over the AI's and stay on every new search and on an agent saved from it
     (features/finder/rules.ts withHand). The public job search sends a search back as ?suche= (all set by hand).
     The page's data (suggestions, agents, the last search) comes from its load, fresh after every write; this
     visit's review (what was decided, the told line, the AI's question) lives here. */
  import { onMount } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { replaceState } from "$app/navigation";
  import type { FinderData, FinderJob, OpenSuggestion } from "#lib/server/features/finder/queries.ts";
  import type { SentSearch } from "#lib/server/features/finder/search.ts";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import StatusMessage from "#lib/ui/StatusMessage.svelte";
  import { toasts } from "#lib/ui/toast.svelte.ts";
  import { FinderActions, type Fields } from "./actions.svelte.ts";
  import ArchiveList from "./ArchiveList.svelte";
  import FinderCard from "./FinderCard.svelte";
  import FinderDone from "./FinderDone.svelte";
  import FinderList from "./FinderList.svelte";
  import FinderSearch from "./FinderSearch.svelte";
  import FinderTold, { type Told } from "./FinderTold.svelte";
  import { asParams, dropHand, queryOf, without, type Query, type SearchFilter } from "./filters.ts";
  import { byFit, checked } from "./present.ts";
  import { GLANCE_GONE } from "#lib/copy/finder.ts";
  import SearchAgents, { sourceOf } from "./SearchAgents.svelte";

  let { finder, returnedSearch = null }: { finder: FinderData; returnedSearch?: string | null } = $props();

  /** The search shown: the one just sent, else the last one kept on the profile (also from before a reload). */
  type Shown = Pick<SentSearch, "reason" | "filters" | "refineUrl" | "refused" | "matches" | "query"> & {
    offset: number | null;
    hand: Query;
    ai: boolean | null;
  };
  const initial = () => finder.lastSearch;
  let sent = $state<Shown | null>(initial());
  let sentWish = $state(initial()?.wish ?? "");
  let wish = $state(initial()?.wish ?? "");
  let hand = $state<Query>(initial()?.hand ?? {});
  let question = $state(""); // the AI's question to the last search, until answered
  let savedSearch = $state(""); // the search last saved as an agent: "Als Agent gespeichert"
  const actions = new FinderActions();

  // The review of this visit: decided jobs leave the queue (Rückgängig brings a discarded one back).
  type Decision = "take" | "dismiss";
  let decisions = $state<Record<number, Decision>>({});
  let active = $state<number | null>(null);
  // Hand-set Passung hides what fits less (the server doesn't store new ones under it either).
  const fits = (job: OpenSuggestion) => {
    const min = Number(hand.min_fit) || 0;
    const total = checked(job);
    return !min || !job.check || !total || job.check.have.length / total >= min / 8;
  };
  const open = $derived(finder.suggestions.filter((job) => !decisions[job.id] && fits(job)));
  // Which of them the list shows: all, those of the user's own searches, or one agent's.
  let source = $state("all");
  const agents = $derived(new Set(finder.watches?.map(sourceOf)));
  const from = (job: OpenSuggestion) => (agents.has(`a${job.agent}`) ? `a${job.agent}` : "own");
  const picked = $derived(source === "own" || agents.has(source) ? source : "all");
  const counts = $derived.by(() => {
    const n: Record<string, number> = { all: open.length };
    for (const job of open) n[from(job)] = (n[from(job)] ?? 0) + 1;
    return n;
  });
  // Right after a search its hits come first, in the job database's order; else the best fit.
  let searched = $state(false);
  const listed = $derived.by(() => {
    const jobs = open.filter((job) => picked === "all" || from(job) === picked);
    return searched ? jobs : jobs.toSorted(byFit);
  });
  const current = $derived(listed.find((job) => job.id === active) ?? listed[0]);

  // Narrow screens have no room beside the list: the picked one opens in a sheet over it.
  const narrow = new MediaQuery("max-width: 1180px", false);
  let sheet = $state<HTMLDialogElement>();
  let sheetOpen = $state(false);
  $effect(() => {
    if (sheet && !sheet.open) sheet.showModal();
  });
  const reviewed = $derived(Object.keys(decisions).length);
  const liked = $derived(Object.values(decisions).filter((d) => d === "take").length);

  // After a decision: "Gemerkt" with the way to it, or "Verworfen" asking why (optional) with Rückgängig.
  let told = $state<Told | null>(null);

  async function act(operation: "take" | "dismiss" | "reason" | "restore", id: number, reason = "") {
    const job: FinderJob | undefined =
      finder.suggestions.find((item) => item.id === id) ?? finder.dismissed.find((item) => item.id === id);
    const name = operation === "reason" ? "reason" : operation;
    const data = await actions.run<{ jobId?: number }>(name, { id, reason }, id);
    if (!data || !job) return;
    // The told line says it; no second message above.
    if (operation !== "restore") actions.notice = "";
    if (operation === "take" || operation === "dismiss") {
      // The told line takes the toasts' place at the foot of the page.
      for (const item of toasts.items) if (!item.action) toasts.fold(item.id);
      decisions = { ...decisions, [id]: operation };
      told = { kind: operation, job, url: data.jobId ? `/jobs/${data.jobId}` : undefined };
      active = null;
      sheetOpen = false;
    } else if (operation === "reason") {
      told = { kind: "reason", job };
    } else {
      const rest = { ...decisions };
      delete rest[id];
      decisions = rest;
      active = id;
      told = null;
    }
  }

  // ← verwirft, → merkt the current job, except while typing or in a dialog.
  function keys(event: KeyboardEvent) {
    if (!current || (narrow.current && !sheetOpen)) return;
    if (actions.pending || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (
      (event.target as Element).closest?.(
        "textarea, input, select, [contenteditable], [role=tab], dialog:not(.job-sheet)",
      )
    )
      return;
    if (event.key === "ArrowLeft") void act("dismiss", current.id);
    else if (event.key === "ArrowRight") void act("take", current.id);
  }

  // The job database's website shows its "back to jobklick.it" button only for an origin it knows.
  let origin = $state("");
  const withReturn = (url: string) =>
    origin ? `${url}${url.includes("?") ? "&" : "?"}jobklick=${encodeURIComponent(origin)}` : url;

  /** A new search (words, changed filters, a refinement): its answer replaces the shown search and this visit. */
  async function search(name: "search" | "refine", fields: Fields) {
    const data = await actions.run<{ search: SentSearch }>(name, fields, name);
    if (!data?.search) return;
    sent = data.search;
    hand = data.search.hand ?? {};
    question = data.search.question ?? "";
    told = null;
    decisions = {};
    active = null;
    searched = true;
    source = "all";
    if (name === "search" && "wish" in fields) sentWish = String(fields.wish ?? "").trim();
  }

  // The search's own filters (not the hand-set ones, nor the radius the commute became), as they'd be sent again.
  const own = $derived.by(() => {
    let query = sent?.query ?? {};
    for (const key of Object.keys(sent?.hand ?? {})) query = without(query, key);
    if (sent?.hand?.commute) query = without(query, "radius_km");
    return query;
  });
  // A changed filter searches again with the same words, no AI: the search's own filters plus the hand-set ones.
  function refilter(query: Query, nextHand: Query) {
    hand = nextHand;
    if (sent) void search("search", { filters: asParams(query), hand: nextHand });
  }
  function drop(filter: SearchFilter) {
    if (filter.hand) refilter(own, dropHand(hand, filter.key));
    else refilter(without(own, filter.key), hand);
  }
  // The AI's question answered "Ja": the AI rebuilds the search with it.
  function answer() {
    const said = `${question} Ja.`;
    question = "";
    void search("refine", { wish: sentWish, refinements: [said], hand });
  }

  // "N weitere laden" once the queue is through: the job database's matches after the position read so far.
  const rest = $derived(sent && sent.offset !== null ? Math.max(0, sent.matches - sent.offset) : 0);
  async function loadMore() {
    if (!sent || sent.offset === null) return;
    told = null;
    const data = await actions.run<{ offset: number; matches: number }>("more", {
      query: sent.query,
      offset: sent.offset,
    });
    if (data && sent) sent = { ...sent, offset: data.offset, matches: data.matches };
  }

  // The driving time of the current job, asked once per visit and job (never blocks the card).
  // The server sends `commuteHome` only once an estimate is possible; an estimate the worker makes arrives with the
  // live update (`job.commute`), one already current in the answer.
  let commutes = $state<Record<number, number | null>>({});
  const commuteOf = (job: OpenSuggestion) => (job.id in commutes ? commutes[job.id]! : job.commute);
  const askedCommute = new Set<number>();
  $effect(() => {
    const job = current;
    if (!finder.commuteHome || !job || job.commuteChecked || askedCommute.has(job.id)) return;
    askedCommute.add(job.id);
    const body = new URLSearchParams({ id: String(job.id) });
    fetch("/entdecken?/commute", {
      method: "POST",
      body,
      headers: { accept: "application/json", "x-sveltekit-action": "true" },
    })
      .then(async (response) => {
        const { deserialize } = await import("$app/forms");
        const result = deserialize(await response.text());
        if (result.type !== "success") return;
        const { commute } = result.data as { commute: { id: number; minutes: number | null; checked: boolean } };
        if (commute.checked) commutes = { ...commutes, [commute.id]: commute.minutes };
      })
      .catch(() => {}); // no estimate: the pill just stays away
  });

  // "Auf einen Blick": the worker summarises; an ad found offline removes the suggestion. A suggestion asked for in
  // this visit that leaves the list without a decision here was that one: say so.
  const glancing = new Set<number>();
  async function glance(id: number) {
    glancing.add(id); // before the answer: a quick worker may remove it while the page reloads
    if (!(await actions.run("glance", { id }, `glance-${id}`))) glancing.delete(id);
  }
  // Not while a write runs: its answer sets the notice line itself.
  $effect(() => {
    if (actions.pending) return;
    const listed = new Set(finder.suggestions.map((job) => job.id));
    for (const id of glancing) {
      if (listed.has(id)) continue;
      glancing.delete(id);
      if (!decisions[id]) actions.notice = GLANCE_GONE;
    }
  });

  let agentsPanel = $state<ReturnType<typeof SearchAgents>>();
  const fromSearch = $derived(
    sent ? { wish: sentWish, url: sent.refineUrl, filters: sent.filters, hand, matches: sent.matches } : null,
  );
  let archiveOpen = $state(false);
  function showDismissed() {
    archiveOpen = true;
    requestAnimationFrame(() => document.querySelector("#verworfen details")?.scrollIntoView({ block: "start" }));
  }

  const finderMessages = $derived(actions.scope === "finder");

  onMount(() => {
    origin = window.location.origin;
    if (returnedSearch === null) return;
    // Drop ?suche= first, so a reload doesn't run the search again. The website's filters are all set by hand.
    const url = new URL(window.location.href);
    url.searchParams.delete("suche");
    replaceState(url.pathname + url.search, {});
    void search("search", { filters: "", hand: queryOf(returnedSearch, true) });
  });
</script>

<PageHeader title="Jobs" />

{#snippet detail(job: OpenSuggestion)}
  <FinderCard
    {job}
    today={finder.today}
    commute={commuteOf(job)}
    commuteHome={finder.commuteHome}
    saving={actions}
    ondecide={(decision) => void act(decision, job.id)}
    onglance={() => void glance(job.id)}
  />
{/snippet}

<div class="job-finder l-stack">
  <FinderSearch
    bind:wish
    bind:hand
    bind:question
    {sent}
    saving={actions}
    canSave={finder.watches !== null}
    saved={!!sent && savedSearch === sent.refineUrl}
    moreFilters={sent ? withReturn(sent.refineUrl) : ""}
    onsearch={() => {
      savedSearch = "";
      void search("search", { wish, hand });
    }}
    ondrop={drop}
    onrefilter={() => refilter(own, hand)}
    onanswer={answer}
    onsave={() => agentsPanel?.createFrom(fromSearch)}
  />

  <SearchAgents
    bind:this={agentsPanel}
    watches={finder.watches}
    bind:source={() => picked, (id) => (source = id)}
    {counts}
    current={fromSearch}
    mail={finder.agentMail}
    pending={actions.key}
    error={actions.scope === "agents" ? actions.error : ""}
    notice={actions.scope === "agents" ? actions.notice : ""}
    send={async (name, fields, key) => {
      told = null;
      const data = await actions.run(name, fields, key, "agents");
      if (data && name === "watch" && sent && fields.search) savedSearch = sent.refineUrl;
      return data;
    }}
  />

  {#if finderMessages && actions.error}<StatusMessage kind="error">{actions.error}</StatusMessage>{/if}
  {#if finderMessages && actions.notice}<StatusMessage kind="success">{actions.notice}</StatusMessage>{/if}

  {#if current}
    {@const job = current}
    <div class="cols">
      <FinderList
        jobs={listed}
        current={narrow.current ? undefined : job.id}
        today={finder.today}
        order={searched ? "Neue Treffer zuerst" : "Beste Passung zuerst"}
        {rest}
        saving={actions}
        {commuteOf}
        onpick={(id) => {
          active = id;
          sheetOpen = narrow.current;
        }}
        onmore={() => void loadMore()}
      />
      {#if !narrow.current}<section class="detail paper-card" aria-label="Ausgewählte Stelle">
          {@render detail(job)}
        </section>{/if}
    </div>
    {#if narrow.current && sheetOpen}
      <!-- A click on the backdrop closes it too; the keyboard has Esc and ×. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <dialog
        class="job-sheet"
        aria-labelledby="card-title"
        bind:this={sheet}
        onclose={() => (sheetOpen = false)}
        onclick={(event) => event.target === sheet && sheet?.close()}
      >
        <div class="job-sheet-body">
          <div class="job-sheet-head">
            <button type="button" class="job-sheet-close" aria-label="Schließen" onclick={() => sheet?.close()}
              ><HeaderIcon size="lg" name="x" /></button
            >
          </div>
          {@render detail(job)}
        </div>
      </dialog>
    {/if}
  {:else if open.length}
    <p class="paper-card none">Von hier gibt es gerade nichts Neues.</p>
  {:else}
    <FinderDone
      {reviewed}
      {liked}
      searching={!!finder.watches?.some((w) => !w.paused)}
      {rest}
      saving={actions}
      onmore={() => void loadMore()}
    />
  {/if}

  {#if finder.dismissedCount}<p class="dismissed-line text-meta">
      <button type="button" class="link" onclick={showDismissed}>Verworfene ansehen ({finder.dismissedCount})</button>
    </p>{/if}

  {#if finder.dismissedCount && archiveOpen}
    <div id="verworfen">
      <ArchiveList
        label="Verworfen"
        open
        count={finder.dismissedCount}
        items={finder.dismissed.map((s) => ({
          id: s.id,
          href: s.url,
          external: true,
          name: s.company || "Firma unbekannt",
          detail: [s.title, s.reason && `Grund: ${s.reason}`].filter(Boolean).join(", "),
        }))}
        actionLabel="Zurückholen"
        action="?/restore"
        busy={actions.pending}
        onaction={(id) => void act("restore", id)}
      >
        <div class="archive-note l-row-between">
          <p class="quiet">
            Verworfene Stellen kommen bei neuen Suchen nicht wieder.{finder.dismissedCount > finder.dismissed.length
              ? ` Hier stehen die letzten ${finder.dismissed.length}.`
              : ""}
          </p>
          <Button
            size="small"
            variant="quiet"
            busy={actions.key === "reset"}
            onclick={() => {
              if (
                window.confirm(
                  `Alle ${finder.dismissedCount} verworfenen Stellen zurücksetzen? Neue Suchen können sie dann wieder finden.`,
                )
              )
                void actions.run("reset");
            }}><HeaderIcon name="refresh-cw" />Alle zurücksetzen</Button
          >
        </div>
      </ArchiveList>
    </div>
  {/if}

  {#if told}
    <FinderTold
      {told}
      saving={actions}
      onreason={(id, reason) => void act("reason", id, reason)}
      onrestore={(id) => void act("restore", id)}
    />
  {/if}
</div>

<svelte:window onkeydown={keys} />

<style>
  .job-finder {
    gap: var(--space-4);
  }
  .quiet {
    color: var(--grey);
    font-size: var(--text-small);
  }

  /* The list and the picked one beside it, which stays in view; below 1180px it opens in a sheet instead. */
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
    align-items: start;
    gap: var(--space-4);
  }
  .detail {
    position: sticky;
    top: var(--space-4);
    max-height: calc(100dvh - 2 * var(--space-4));
    box-sizing: border-box;
    overflow-y: auto;
  }
  .none {
    color: var(--grey);
    text-align: center;
  }
  .job-sheet {
    width: 100%;
    max-width: 640px;
    max-height: 90dvh;
    margin: auto auto 0;
    padding: 0;
    border: 0;
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    background: var(--paper);
    color: var(--ink);
  }
  .job-sheet::backdrop {
    background: rgb(17 17 17 / 0.35);
  }
  .job-sheet-body {
    padding: var(--space-6) var(--space-5) calc(var(--space-6) + env(safe-area-inset-bottom));
  }
  /* × beside the title, and in view while the text scrolls. */
  .job-sheet-head {
    position: sticky;
    top: var(--space-2);
    display: flex;
    justify-content: flex-end;
    height: 0;
  }
  .job-sheet :global(.card-title) {
    padding-right: var(--control);
  }
  .job-sheet-close {
    display: grid;
    place-items: center;
    width: var(--control);
    height: var(--control);
    margin: calc(-1 * var(--space-2)) calc(-1 * var(--space-2)) 0 0;
    border-radius: var(--radius-pill);
    background: var(--paper);
    color: var(--ink);
  }
  .job-sheet-close:hover {
    background: var(--hover);
  }
  @media (max-width: 1180px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
    .detail {
      position: static;
      max-height: none;
    }
  }
  .link {
    align-self: flex-start;
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .dismissed-line {
    margin: 0 var(--space-2);
  }
  .archive-note {
    flex-wrap: wrap;
    padding: 0 var(--space-4) var(--space-2);
  }
  #verworfen {
    scroll-margin-top: var(--space-6);
  }
</style>
