<script lang="ts">
  /* The Details card's "Passung" row: how many of the ad's required points the
     profile covers ("2 von 8 Anforderungen"); a click opens Überblick at "Passt die Stelle zu dir?" (`onopen`, the
     page's). Shows nothing until requirements are known. */
  import type { FitVerdict } from "#lib/server/features/analysis/rules.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { fit, onopen }: { fit: FitVerdict | null; onopen: () => void } = $props();

  const explain = $derived(
    fit
      ? `${fit.have.length} der ${fit.total} geforderten Punkte der Anzeige sind in deinem Profil belegt` +
          (fit.partial.length ? `, ${fit.partial.length} weitere teilweise` : "") +
          ". Wünschenswertes zählt nicht mit."
      : "",
  );
</script>

{#if fit}<div class="detail-row">
    <span class="detail-label">Passung</span>
    <button type="button" class="fit-link" title={explain} onclick={onopen}
      >{fit.have.length} von {fit.total} Anforderungen<HeaderIcon name="chevron-right" size="sm" /></button
    >
  </div>
  <p class="fit-hint">Geforderte Punkte der Anzeige, die dein Profil belegt</p>{/if}

<style>
  .detail-label {
    color: var(--grey);
  }
  .fit-link {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .fit-link:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .fit-link :global(svg.lucide) {
    color: var(--hollow-strong);
  }
  /* What "x von y" means, under the row (the user asked). */
  .fit-hint {
    margin: -6px 0 0;
    padding-bottom: var(--space-3);
    font-size: var(--text-caption);
    line-height: 1.4;
    color: var(--grey);
  }
</style>
