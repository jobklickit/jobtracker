<script lang="ts">
  /* Start's callout while `?interesse=` filters the list (old routes/(app)/Overview.svelte:277-284): which interest,
     "Filter aufheben" and the way back to the Suchwünsche. */
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { interest }: { interest: string } = $props();
</script>

<div class="interest-filter callout">
  <p>Stellen zu deinem Interesse <strong>{interest}</strong> (Titel oder Anzeigentext nennen es)</p>
  <Button size="small" href="/"><HeaderIcon name="x" />Filter aufheben</Button>
  <a href="/profile?bereich=suche">Zu den Suchwünschen</a>
</div>

<style>
  .interest-filter {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    padding: var(--space-3) var(--space-4);
  }
  .interest-filter p {
    flex: 1 1 260px;
  }
  .interest-filter > a {
    font-size: var(--text-small);
    font-weight: 600;
  }
</style>
