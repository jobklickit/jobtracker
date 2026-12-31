<script lang="ts">
  import { textChanges } from "./text-changes.ts";
  let { before, after }: { before: string; after: string } = $props();
  const changes = $derived(textChanges(before, after));
</script>

<div class="text-changes">
  {#if changes.removed.length}
    <strong>Entfernt</strong>
    {#each changes.removed as line}<p><del>{line}</del></p>{/each}
  {/if}
  {#if changes.added.length}
    <strong>Hinzugefügt</strong>
    {#each changes.added as line}<p><ins>{line}</ins></p>{/each}
  {/if}
  {#if changes.reordered}
    <p>Die Reihenfolge der Absätze hat sich geändert.</p>
  {:else if !changes.removed.length && !changes.added.length}
    <p>Keine Textänderungen.</p>
  {/if}
</div>

<style>
  .text-changes {
    max-height: 24rem;
    overflow: auto;
    overflow-wrap: anywhere;
    padding: var(--space-3);
    font-size: var(--text-ui);
  }
  p {
    margin: var(--space-2) 0;
  }
  del {
    color: var(--warn);
  }
  ins {
    text-decoration: none;
    font-weight: 600;
  }
</style>
