<script lang="ts">
  /* Errors inside the app (a job that doesn't exist, a failing page load): the shell stays. */
  import { page } from "$app/state";
  import ErrorPage from "#lib/ui/shell/ErrorPage.svelte";
</script>

<ErrorPage status={page.status} path={page.url.pathname + page.url.search} />
