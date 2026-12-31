<script lang="ts">
  /* Errors outside the app shell: unknown addresses and a failing shell load. A bare top bar on the tinted page. */
  import { page } from "$app/state";
  import Button from "#lib/ui/Button.svelte";
  import ErrorPage from "#lib/ui/shell/ErrorPage.svelte";
</script>

<header class="error-top">
  <a class="brand" href="/">jobklick.it</a><span class="grow"></span><Button href="/">Zum Start</Button>
</header>
<main><ErrorPage status={page.status} path={page.url.pathname + page.url.search} /></main>
