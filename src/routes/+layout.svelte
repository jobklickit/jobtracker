<script lang="ts">
  // The global stylesheet (src/lib/ui/styles/index.css: tokens, fonts, base, components, page frame) for every page.
  import "#lib/ui/styles/index.css";

  let { children } = $props();
</script>

{@render children()}
