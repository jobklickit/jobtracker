<script lang="ts">
  /* The Gespräch tab's Spickzettel: the role in one line, the strongest
     evidences from the Passung and the open gaps to address honestly. */
  import AiTag from "../../ui/AiTag.svelte";
  import type { Evidence } from "./evidence.ts";

  let { role, evidences, gaps }: { role: string; evidences: Evidence[]; gaps: string[] } = $props();

  const strongest = $derived(
    evidences
      .map((item) => (item.evidence && item.evidence !== item.name ? `${item.name} („${item.evidence}“)` : item.name))
      .join(", "),
  );
</script>

<section class="iw-card paper-card flat" id="spickzettel" aria-labelledby="iw-brief-title">
  <div class="l-row-between">
    <h2 class="title-card" id="iw-brief-title">Spickzettel</h2>
    <AiTag title="Aus Anzeige und Profil zusammengestellt" />
  </div>
  <ul class="iw-brief">
    <li>Die Rolle: {role}</li>
    <li>
      {#if evidences.length}Deine stärksten Belege: {strongest}.{:else}Deine stärksten Belege: noch keine Anforderung
        mit deinem Profil abgedeckt.{/if}
    </li>
    {#if gaps.length}<li>Offene Lücke: {gaps.join(", ")}. Ehrlich ansprechen und Lernbereitschaft zeigen.</li>{/if}
  </ul>
</section>

<style>
  .iw-brief {
    padding-left: var(--space-5);
    font-size: var(--text-ui);
  }
</style>
