<script lang="ts">
  /* The open suggestions as a list; a click shows one beside it (on narrow screens in a sheet over it). */
  import type { FinderActions } from "./actions.svelte.ts";
  import type { OpenSuggestion } from "#lib/server/features/finder/queries.ts";
  import Button from "#lib/ui/Button.svelte";
  import { checked, daysAgo, facts, good, initials, postedOn } from "./present.ts";

  let {
    jobs,
    current,
    today,
    order,
    rest,
    saving,
    commuteOf,
    onpick,
    onmore,
  }: {
    jobs: OpenSuggestion[];
    current: number | undefined; // the one shown beside the list
    today: string;
    order: string; // "Beste Passung zuerst"
    rest: number; // the job database's matches not loaded yet
    saving: FinderActions;
    commuteOf: (job: OpenSuggestion) => number | null;
    onpick: (id: number) => void;
    onmore: () => void;
  } = $props();
</script>

<section class="list paper-card" aria-labelledby="list-title">
  <div class="list-head">
    <h2 id="list-title" class="title-small">
      {jobs.length}
      {jobs.length === 1 ? "neuer Vorschlag" : "neue Vorschläge"}
    </h2>
    <span class="text-meta">{order}</span>
  </div>
  <ul class="l-list">
    {#each jobs as job (job.id)}
      {@const commute = commuteOf(job)}
      {@const posted = postedOn(job)}
      <li>
        <button
          type="button"
          class="list-row"
          aria-current={job.id === current ? "true" : undefined}
          onclick={() => onpick(job.id)}
        >
          <span class="tile" aria-hidden="true">{initials(job)}</span>
          <span class="copy"
            ><span class="list-title">{job.title}</span><span class="text-meta"
              >{[job.company, job.location, commute !== null && `${commute} Min. Auto`]
                .filter(Boolean)
                .join(", ")}</span
            >{#if facts(job).length}<span class="tags"
                >{#each facts(job).slice(0, 3) as tag (tag)}<span class="pill pill-grey">{tag}</span>{/each}</span
              >{/if}</span
          ><span class="right"
            >{#if checked(job)}<span class="score pill" class:good={good(job)}
                ><span class="sr-only">Passung</span>
                {job.check?.have.length}/{checked(job)}</span
              >{/if}{#if posted}<span class="age">{daysAgo(posted, today)}</span>{/if}</span
          >
        </button>
      </li>
    {/each}
  </ul>
  <div class="list-foot">
    {#if rest > 0}<Button
        busy={saving.key === "more"}
        disabled={saving.pending && saving.key !== "more"}
        onclick={onmore}>{rest} weitere laden</Button
      >{/if}
    <p class="text-meta">Neue erscheinen hier von selbst.</p>
  </div>
</section>

<style>
  .list {
    padding: var(--space-2);
  }
  .list-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-2);
    padding: var(--space-3) var(--space-4) var(--space-2);
  }
  .list-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    width: 100%;
    padding: 14px var(--space-4);
    border-radius: var(--radius-md);
    color: var(--ink);
    text-align: left;
  }
  .list-row:hover,
  .list-row[aria-current] {
    background: var(--surface);
  }
  .tile {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--control-compact);
    height: var(--control-compact);
    border-radius: var(--radius-tab);
    background: var(--paper);
    box-shadow: inset 0 0 0 1px var(--line);
    font-size: var(--text-caption);
    font-weight: 700;
  }
  .copy {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .copy > .text-meta {
    display: block;
    margin-top: var(--space-half);
  }
  .list-title {
    display: block;
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-top: var(--space-2);
  }
  .tags .pill {
    padding: 3px var(--space-2);
    font-size: var(--text-caption);
  }
  .list-row:is(:hover, [aria-current]) .tags .pill {
    background: var(--paper);
  }
  .right {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--space-1);
  }
  .score {
    gap: 0;
    height: 26px;
    padding: 0 var(--space-2);
    background: var(--chip);
    font-weight: 600;
  }
  .score.good {
    background: var(--marker);
    color: var(--on-marker);
  }
  .age {
    color: var(--grey);
    font-size: var(--text-caption);
  }
  .list-foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-4) var(--space-4) var(--space-3);
  }
</style>
