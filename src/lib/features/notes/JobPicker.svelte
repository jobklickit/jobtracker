<script lang="ts">
  /* "Zuordnen": one modal dialog for every card, the active jobs filtered by company or
     title. Picking a job calls `onpick`; the page saves and closes it (`open = false`). */
  import type { NoteJob } from "#lib/server/features/notes/queries.ts";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let {
    open,
    jobs,
    current = null,
    busy = false,
    onpick,
    onclose,
  }: {
    open: boolean;
    jobs: NoteJob[];
    /** The job the note is filed under, marked in the list. */
    current?: number | null;
    busy?: boolean;
    onpick: (jobId: number) => void;
    onclose: () => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let query = $state("");
  const options = $derived(
    jobs.filter((job) => `${job.company}\n${job.title}`.toLowerCase().includes(query.trim().toLowerCase())),
  );

  $effect(() => {
    const node = dialog;
    if (!node) return;
    if (open && !node.open) {
      query = "";
      node.showModal?.();
      if (!node.open) node.setAttribute("open", ""); // test DOMs without showModal
    } else if (!open && node.open) node.close();
  });
</script>

<dialog
  bind:this={dialog}
  class="job-chooser"
  aria-labelledby="job-chooser-title"
  onclose={() => {
    if (open) onclose();
  }}
>
  <header class="chooser-head l-row-between">
    <h2 id="job-chooser-title" class="title-card">Zuordnen</h2>
    <Button icon variant="quiet" aria-label="Schließen" onclick={onclose}><HeaderIcon name="x" /></Button>
  </header>
  {#if jobs.length}
    <label class="visually-hidden" for="job-chooser-filter">Stelle suchen</label>
    <input
      id="job-chooser-filter"
      type="search"
      bind:value={query}
      placeholder="Firma oder Stelle suchen"
      autocomplete="off"
    />
    <ul class="chooser-list l-list">
      {#each options as job (job.id)}<li>
          <button
            type="button"
            aria-current={current === job.id ? "true" : undefined}
            disabled={busy}
            onclick={() => onpick(job.id)}
            ><strong>{job.company || job.title || "Stelle ohne Titel"}</strong>{#if job.company && job.title}<span
                class="text-meta">{job.title}</span
              >{/if}</button
          >
        </li>{:else}<li class="chooser-none">Keine Stelle gefunden.</li>{/each}
    </ul>
  {:else}
    <p>Noch keine aktive Bewerbung. Leg zuerst eine Stelle an.</p>
    <Button variant="primary" href="/jobs/new"><HeaderIcon name="plus" />Stelle speichern</Button>
  {/if}
</dialog>

<style>
  .job-chooser {
    width: min(480px, 100vw - 2 * var(--space-4));
    padding: var(--space-6);
    border: var(--border) solid var(--edge);
    border-radius: var(--radius-lg);
    background: var(--paper);
    color: inherit;
    box-shadow: var(--shadow-lg);
  }
  .job-chooser::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  .job-chooser[open] {
    display: grid;
    gap: var(--space-3);
  }
  .chooser-head {
    margin: 0; /* every <header> has a page margin */
  }
  .job-chooser input {
    width: 100%;
  }
  .chooser-list {
    display: grid;
    gap: var(--space-half);
    max-height: min(360px, 50dvh);
    overflow-y: auto;
  }
  .chooser-list button {
    display: flex;
    flex-direction: column;
    gap: var(--space-half);
    width: 100%;
    min-height: var(--control);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    color: var(--ink);
    text-align: left;
  }
  .chooser-list button:hover:not(:disabled),
  .chooser-list button[aria-current="true"] {
    background: var(--marker-soft);
    color: var(--on-marker-soft);
  }
  .chooser-none {
    padding: var(--space-2) var(--space-3);
    color: var(--grey);
  }
</style>
