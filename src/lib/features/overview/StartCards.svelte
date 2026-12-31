<script lang="ts">
  /* Start's three cards (old routes/(app)/Overview.svelte, .top-grid): Als Nächstes across the top, the feed and
     the week below it; equal heights per row. Keyed on the day, so a page left open overnight starts fresh. Data
     comes from Start's load (`startCards`); writes go through one StartActions, one at a time. */
  import type { StartCards } from "#lib/server/features/planner/start.ts";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import DoneFeed from "./DoneFeed.svelte";
  import NextCard from "./NextCard.svelte";
  import { StartActions } from "./start-actions.svelte.ts";
  import WeekCard from "./WeekCard.svelte";

  let { cards, today, hasJobs }: { cards: StartCards; today: string; hasJobs: boolean } = $props();

  const start = new StartActions();
</script>

<div class="top-grid" aria-busy={start.pending}>
  {#key today}
    <NextCard items={cards.next} {today} {hasJobs} {start} />
    <WeekCard weekly={cards.weekly} {start} />
    <DoneFeed feed={cards.feed} {start} />
  {/key}
</div>
{#if start.error}<StatusMessage kind="error">{start.error}</StatusMessage>{/if}

<style>
  .top-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
    grid-template-areas: "next next" "feed week";
    align-items: stretch;
    gap: var(--space-4);
  }
  @media (max-width: 1180px) {
    .top-grid {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      grid-template-areas: "next week" "feed feed";
    }
  }
  @media (max-width: 960px) {
    .top-grid {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas: "next" "feed" "week";
    }
  }
</style>
