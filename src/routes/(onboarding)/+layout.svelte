<script lang="ts">
  /* The setup has no navigation: the tinted page (.onboarding-page in shell.css), the toasts, the progress bar and the
     footer. One live-update stream: a CV being read in the background reports here. */
  import { onMount, untrack } from "svelte";
  import { navigating, page } from "$app/state";
  import { startLive } from "#lib/live/client.ts";
  import { feedbackUrl } from "#lib/copy/links.ts";
  import ProgressBar from "#lib/ui/shell/ProgressBar.svelte";
  import SiteFooter from "#lib/ui/shell/SiteFooter.svelte";
  import ToastHost from "#lib/ui/shell/ToastHost.svelte";
  import { toasts } from "#lib/ui/toast.svelte.ts";

  let { data, children } = $props();

  $effect(() => {
    const flash = data.flash;
    untrack(() => toasts.flash(flash));
  });
  onMount(() => startLive());
</script>

<div class="onboarding-page">
  <main data-route={page.route.id}>{@render children()}</main>
  <SiteFooter helpUrl={data.helpUrl} feedback={feedbackUrl(page.url)} />
  <ToastHost />
  <ProgressBar navigating={Boolean(navigating.to)} />
</div>
