<script lang="ts">
  import PageContent from "#lib/ui/shell/PageContent.svelte";
  /* Start: the greeting, the three cards (StartCards) and every application (StartHeader, JobList). The list stays current on its own: live
     updates re-run the load (`app:overview`) when a listing finishes processing, and so does showing the tab again
     (e.g. after saving a job with the extension). */
  import { onMount } from "svelte";
  import { invalidate } from "$app/navigation";
  import JobList from "#lib/features/overview/JobList.svelte";
  import StartHeader from "#lib/features/overview/StartHeader.svelte";
  import StartCards from "#lib/features/overview/StartCards.svelte";
  import InterestFilter from "#lib/features/profile/InterestFilter.svelte";
  import SkillFilter from "#lib/features/analysis/SkillFilter.svelte";

  let { data } = $props();

  const refresh = () => invalidate("app:overview");

  onMount(() => {
    const shown = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  });
</script>

<svelte:head><title>Start</title></svelte:head>

<PageContent {data} title="Start">
  {#snippet children(content)}
    <div class="wrap">
      <div class="start">
        <StartHeader today={content.today} hour={content.hour} firstName={data.shell.firstName} />
        <StartCards cards={content.cards} today={content.today} hasJobs={content.jobs.length > 0} />
        {#if content.interest}<InterestFilter interest={content.interest} />{/if}
        {#if content.skill}<SkillFilter skill={content.skill} />{/if}
        <JobList jobs={content.jobs} q={content.q} status={content.status} offline={content.offline} />
      </div>
    </div>
  {/snippet}
</PageContent>

<style>
  .start {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  @media (max-width: 760px) {
    .start {
      gap: var(--space-4);
    }
  }
</style>
