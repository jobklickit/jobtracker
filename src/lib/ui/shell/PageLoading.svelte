<script lang="ts">
  let { title }: { title: string } = $props();
</script>

<div class="page-loading wrap" role="status">
  <strong>{title} · Seite wird geladen …</strong>
  <div aria-hidden="true">
    {#each [75, 55, 65] as width}
      <div class="placeholder-row"><span style:width={width + "%"}></span><span></span></div>
    {/each}
  </div>
</div>

<style>
  .page-loading {
    max-width: var(--page-width);
    width: 100%;
    padding-top: var(--space-8);
    min-height: 75vh;
  }
  .page-loading + :global(main) {
    display: none;
  }
  .page-loading strong {
    display: block;
    font-size: 1.25rem;
    margin-bottom: var(--space-6);
  }
  .placeholder-row {
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: var(--space-6);
    margin-bottom: var(--space-3);
  }
  .placeholder-row span {
    display: block;
    width: 35%;
    height: 0.8rem;
    border-radius: var(--radius-pill);
    background: var(--line);
  }
  .placeholder-row span + span {
    margin-top: var(--space-3);
    height: 0.6rem;
  }
</style>
