<script lang="ts">
  /* Stelle hinzufügen. The tab lives in the address (`?step=`, absent for Link) as a shallow history entry, so
     back and forward switch tabs without reloading and a reload opens the same tab. */
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Capture from "#lib/features/intake/Capture.svelte";
  import type { CaptureResult } from "#lib/features/intake/draft.svelte.ts";
  import type { CaptureStep } from "#lib/schemas/intake.ts";

  let { data, form } = $props();
  const step = $derived((page.state as { step?: CaptureStep }).step ?? data.step);

  function choose(next: CaptureStep) {
    // After a save without JavaScript the address still names the action (`?/save`); that part goes.
    const query = new URLSearchParams([...page.url.searchParams].filter(([key]) => !key.startsWith("/")));
    if (next === "link") query.delete("step");
    else query.set("step", next);
    void goto(`${page.url.pathname}${query.size ? `?${query}` : ""}`, { shallow: true, state: { step: next } });
  }
</script>

<svelte:head><title>Stelle hinzufügen</title></svelte:head>

<div class="wrap">
  <PageHeader title="Stelle hinzufügen" subtitle="Per Link, als Text, von Hand oder viele auf einmal."
    ><Button variant="paper" href="/entdecken"><HeaderIcon name="search" />Jobs</Button></PageHeader
  >
  <Capture url={data.url} {step} shortcut={data.shortcut} form={form as CaptureResult} onstep={choose} />
</div>
