<script lang="ts">
  /* Überblick's "Über <Firma>": two sentences and up to three facts about
     the employer, from the ad (KI). Starts on its own when automatic AI is on (brief.auto), once; a failed attempt is
     stored until a manual retry. The contact person the ad names is offered in Ansprechperson (Contacts' suggestion). The
     card shows only once there is something to show. */
  import { untrack } from "svelte";
  import RetryButton from "../../ui/RetryButton.svelte";
  import AiTag from "../../ui/AiTag.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import type { CompanySection } from "../../server/features/analysis/company.ts";
  import { SummaryRequest } from "./summary-request.svelte.ts";

  let { jobId, company, brief }: { jobId: number; company: string; brief: CompanySection } = $props();

  const request = new SummaryRequest("company", () => jobId);
  $effect(() => {
    const allowed = brief.auto;
    untrack(() => request.auto(allowed));
  });
  const failed = $derived(request.error || brief.error);
</script>

{#if brief.about || request.pending || brief.queued || failed}
  <section class="jcard paper-card flat company" id="firma" aria-labelledby="company-title">
    <div class="card-head">
      <h2 class="title-card" id="company-title">Über {company || "die Firma"}</h2>
      {#if brief.about}<AiTag title="Von der KI aus der Anzeige zusammengefasst" />
      {:else if failed && brief.canGenerate && !request.pending && !brief.queued}
        <RetryButton label="Firmenprofil erneut erstellen" onclick={() => request.start()} />
      {/if}
    </div>
    {#if brief.about}
      <p class="about">{brief.about}</p>
      {#if brief.facts.length}<ul class="facts l-list l-cluster">
          {#each brief.facts as fact, i (i)}<li class="pill pill-grey">{fact}</li>{/each}
        </ul>{/if}
      <p class="text-meta">Zusammengefasst aus der Anzeige. Vor dem Gespräch kurz prüfen.</p>
    {:else if request.pending || brief.queued}
      <p class="text-meta" role="status">Wird zusammengefasst …</p>
    {:else if failed}
      <StatusMessage kind="error">{failed}</StatusMessage>
    {/if}
  </section>
{/if}

<style>
  .company {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .card-head > h2 {
    flex: 1 1 0;
    min-width: 0;
  }
  .about {
    font-size: var(--text-ui);
    color: var(--ink-soft);
  }
  .facts li {
    height: var(--control-compact);
  }
</style>
