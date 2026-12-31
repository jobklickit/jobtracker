<script lang="ts">
  /* Every signed-in page: the app shell around the page. data-route scopes a route's page CSS, so it doesn't leak
     after client-side navigation. One live-update stream per tab keeps the pages' data current. */
  import { onMount } from "svelte";
  import { navigating, page } from "$app/state";
  import VerifyNotice from "#lib/features/auth/VerifyNotice.svelte";
  import AppShell from "#lib/ui/shell/AppShell.svelte";
  import { startLive } from "#lib/live/client.ts";

  let { data, children } = $props();

  const destination = $derived(navigating.to);
  const pending = $derived(
    destination?.route.id?.startsWith("/(app)") && destination.url.pathname !== page.url.pathname
      ? destination.url.pathname
      : null,
  );

  onMount(() => startLive());
</script>

<AppShell shell={data.shell} url={page.url} navigating={Boolean(destination)} {pending}>
  <main data-route={page.route.id}>
    {#if !data.emailVerified}<VerifyNotice next={page.url.pathname + page.url.search} />{/if}{@render children()}
  </main>
</AppShell>
