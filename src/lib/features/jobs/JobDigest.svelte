<script lang="ts">
  /* "Das Wichtigste": the role in 2-3 sentences, as bullets, above the ad.
     The page starts it on its own when automatic AI is on (digest.auto), once. A failed attempt can be retried manually. Without a description there is nothing to summarise and nothing shows. */
  import { untrack } from "svelte";
  import RetryButton from "../../ui/RetryButton.svelte";
  import AiTag from "../../ui/AiTag.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import type { DigestSection } from "../../server/features/analysis/digest.ts";
  import { SummaryRequest } from "./summary-request.svelte.ts";

  let { jobId, digest, archived = false }: { jobId: number; digest: DigestSection; archived?: boolean } = $props();

  const request = new SummaryRequest("digest", () => jobId);
  $effect(() => {
    const allowed = digest.auto;
    untrack(() => request.auto(allowed));
  });
  // "Du entwickelst … Dabei …": one bullet per sentence.
  const sentences = $derived(digest.role ? digest.role.split(/(?<=[.!?])\s+(?=\p{Lu})/u) : []);
</script>

{#if digest.hasDescription}
  <div class="card-head">
    <h2 class="title-card" id="glance-title">Das Wichtigste</h2>
    {#if digest.role}<AiTag title="Zusammenfassung von der KI" />
    {:else if (request.error || digest.error) && digest.canGenerate && !request.pending && !digest.queued}
      <RetryButton label="Zusammenfassung erneut erstellen" onclick={() => request.start()} />
    {/if}
  </div>
  {#if digest.role}
    <ul class="glance-text">
      {#each sentences as sentence, i (i)}<li>{sentence}</li>{/each}
    </ul>
  {/if}
  <div class="notes">
    {#if !digest.role}
      {#if request.pending || digest.queued}
        <p class="section-description" role="status">Wird zusammengefasst …</p>
      {:else if request.error || digest.error}
        <StatusMessage kind="error">{request.error || digest.error}</StatusMessage>
      {:else if archived}
        <p class="section-description">Archivierte Bewerbungen werden nicht zusammengefasst.</p>
      {:else if digest.canGenerate}
        <p class="section-description">
          Die KI fasst die Anzeige zusammen, wenn die automatische Auswertung unter <a href="/settings">Einstellungen</a
          > eingeschaltet ist.
        </p>
      {:else}
        <p class="section-description">
          Für eine Zusammenfassung unter <a href="/settings">Einstellungen</a> einen eigenen API-Key eintragen.
        </p>
      {/if}
      {#if digest.state === "stale"}<p class="section-description">
          Die gespeicherte Zusammenfassung ist veraltet.
        </p>{/if}
    {/if}
    {#if request.notice}<StatusMessage kind="success">{request.notice}</StatusMessage>{/if}
  </div>
{/if}

<style>
  .card-head > h2 {
    flex: 1 1 0;
    min-width: 0;
  }
  .glance-text {
    margin-top: var(--space-3);
    padding-left: var(--space-5);
    font-size: var(--text-ui);
  }
  .notes:not(:empty) {
    display: grid;
    gap: var(--space-3);
    margin-top: var(--space-3);
  }
  .notes > :global(*) {
    margin: 0;
  }
</style>
