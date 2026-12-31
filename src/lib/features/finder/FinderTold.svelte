<script lang="ts" module>
  import type { FinderJob } from "#lib/server/features/finder/queries.ts";

  // What just happened to a suggestion: kept (with the way to its page), discarded, or discarded with a reason.
  export type Told = { kind: "take" | "dismiss" | "reason"; job: FinderJob; url?: string };
</script>

<script lang="ts">
  /* After a decision, in ink at the foot of the page: "Gemerkt" with the way to the application, or "Verworfen"
     asking why (optional) with Rückgängig. JobFinder sends the reason or the restore. */
  import type { FinderActions } from "./actions.svelte.ts";

  let {
    told,
    saving,
    onreason,
    onrestore,
  }: {
    told: Told;
    saving: FinderActions;
    onreason: (id: number, reason: string) => void;
    onrestore: (id: number) => void;
  } = $props();

  const REASONS = ["Nicht meine Richtung", "Zu weit weg", "Falsches Level"];
</script>

<div class="told l-cluster-center" role="status">
  {#if told.kind === "take"}
    <span class="told-text">Gemerkt. Liegt jetzt in deinen Bewerbungen.</span>
    {#if told.url}<a class="told-link pill" href={told.url}>Zur Bewerbung</a>{/if}
  {:else if told.kind === "reason"}
    <span class="told-text">Danke, davon kommt jetzt weniger.</span>
  {:else}
    {@const job = told.job}
    <span class="told-text">Verworfen. Ähnliches kommt seltener. Was hat nicht gepasst?</span>
    {#each REASONS as reason (reason)}<button
        type="button"
        class="reason"
        disabled={saving.pending}
        onclick={() => onreason(job.id, reason)}>{reason}</button
      >{/each}
    <button type="button" class="told-link pill" disabled={saving.pending} onclick={() => onrestore(job.id)}
      >Rückgängig</button
    >
  {/if}
</div>

<style>
  /* Stays in view while the list scrolls, above the phone's dock. */
  .told {
    position: sticky;
    bottom: calc(var(--dock, 0px) + var(--space-4));
    z-index: 20;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-3) var(--space-3) var(--space-3) var(--space-5);
    border-radius: var(--radius-lg);
    background: var(--fill);
    color: var(--on-fill);
  }
  .told-text {
    flex: 1 1 200px;
    font-size: var(--text-small);
  }
  .reason {
    min-height: var(--control-compact);
    padding: 0 var(--space-3);
    border: 1px solid var(--fill-track);
    border-radius: var(--radius-pill);
    color: var(--on-fill);
    font-size: var(--text-meta);
    font-weight: 500;
  }
  .reason:hover:not(:disabled) {
    background: var(--fill-track);
  }
  .told-link {
    min-height: var(--control-compact);
    padding: 0 var(--space-3);
    color: var(--marker);
    font-weight: 600;
    text-decoration: none;
  }
</style>
