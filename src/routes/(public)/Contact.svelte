<script lang="ts">
  // The provider's address (PRIVACY_CONTACT), one line per line; inside the page's <p>.
  let { text }: { text: string } = $props();
</script>

{#if text}{#each text.split("\n") as line, i (i)}{#if i}<br />{/if}{line}{/each}{:else}<strong
    >Noch nicht eingetragen (PRIVACY_CONTACT).</strong
  >{/if}
