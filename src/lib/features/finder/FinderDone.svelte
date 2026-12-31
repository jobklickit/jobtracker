<script lang="ts">
  /* In place of the list when it is through (or empty): what was kept, what the agents do meanwhile, and
     "N weitere laden" while jobdata has more matches. */
  import type { FinderActions } from "./actions.svelte.ts";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";

  let {
    reviewed,
    liked,
    searching,
    rest,
    saving,
    onmore,
  }: {
    reviewed: number; // decided on this visit
    liked: number; // of them kept
    searching: boolean; // a search agent is running
    rest: number; // the job database's matches not loaded yet
    saving: FinderActions;
    onmore: () => void;
  } = $props();
</script>

<section class="card all-seen paper-card l-stack">
  <span class="done-mark" aria-hidden="true"><HeaderIcon name="check" size="xl" /></span>
  <h2>{reviewed ? "Alles gesehen" : "Gerade keine Vorschläge"}</h2>
  <p>
    {#if reviewed}{liked}
      {liked === 1 ? "Stelle" : "Stellen"} gemerkt.{" "}{/if}{searching
      ? "Deine Suchagenten suchen weiter. Neue Vorschläge erscheinen hier von selbst."
      : "Beschreib oben, was du suchst, oder leg einen Suchagenten an, der für dich weitersucht."}
  </p>
  <div class="done-actions l-cluster">
    {#if reviewed}<Button variant="ink" href="/">Zu deinen Bewerbungen</Button>{/if}
    {#if rest > 0}<Button
        busy={saving.key === "more"}
        disabled={saving.pending && saving.key !== "more"}
        onclick={onmore}>{rest} weitere laden</Button
      >{/if}
  </div>
</section>

<style>
  .all-seen {
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-12) var(--space-6);
    text-align: center;
  }
  .all-seen p {
    max-width: 380px;
    color: var(--grey);
    font-size: var(--text-ui);
    line-height: 1.5;
  }
  .done-mark {
    display: inline-grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: var(--radius-pill);
    background: var(--marker);
    color: var(--on-marker);
  }
  .done-actions {
    justify-content: center;
    margin-top: var(--space-2);
  }
</style>
