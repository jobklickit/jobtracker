<script lang="ts">
  /* Signed-out pages and the legal pages: the public shell (top bar and footer). */
  import { page } from "$app/state";
  import PublicShell from "#lib/ui/shell/PublicShell.svelte";

  let { data, children } = $props();
</script>

<PublicShell site={data.site} url={page.url} route={page.route.id}>{@render children()}</PublicShell>
