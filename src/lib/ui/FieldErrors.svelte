<script lang="ts">
  /* A field's messages, right under it. */
  let { messages = [] }: { messages?: readonly string[] } = $props();
</script>

{#each messages as message, index (index)}<p class="errorlist" role="alert">{message}</p>{/each}
