<script lang="ts">
  /* One-off notices on a signed-out page ("Du bist abgemeldet.", "Dieser Einladungslink gilt nicht mehr."): in the
     page, not as a toast, since they are the first thing to see there. */
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { notices }: { notices: readonly { text: string; kind: string }[] } = $props();
</script>

{#each notices as notice, index (index)}
  <p class="notice" class:error={notice.kind === "error"} role="status">
    <HeaderIcon name={notice.kind === "error" ? "circle-alert" : "circle-check"} />{notice.text}
  </p>
{/each}

<style>
  .notice {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    max-width: 480px;
    margin: 0 0 var(--space-4);
    padding: var(--space-3) var(--space-4);
    border: var(--border) solid var(--edge);
    border-radius: var(--radius);
    background: var(--marker-soft);
    font-weight: 700;
  }
  .notice.error {
    background: none;
    border-color: var(--danger);
    color: var(--danger);
  }
</style>
