<script lang="ts">
  /* Start's head (old routes/(app)/Overview.svelte:224-235): "Donnerstag, 3. Dezember" with the ISO week as a quiet
     pill, a greeting by the server's hour, and on phones a round "+" to add a job (the sidebar has it on desktop). */
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import { formatLongDay } from "#lib/ui/dates.ts";
  import { greeting, isoWeek } from "./list.ts";

  let { today, hour, firstName = "" }: { today: string; hour: number; firstName?: string } = $props();
</script>

<header class="start-head">
  <div class="start-titles">
    <p class="start-date"><span>{formatLongDay(today)}</span><span class="week-pill">KW {isoWeek(today)}</span></p>
    <h1>{greeting(hour, firstName)}</h1>
  </div>
  <a class="add-btn" href="/jobs/new" aria-label="Stelle hinzufügen"><HeaderIcon name="plus" /></a>
</header>

<style>
  .start-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-4);
    margin: var(--space-4) 0 0;
  }
  .start-titles {
    min-width: 0;
  }
  .start-date {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--grey);
    font-size: var(--text-meta);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .week-pill {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--chip);
    color: var(--ink-soft);
    font-size: var(--text-caption);
    letter-spacing: 0;
    text-transform: none;
  }
  h1 {
    margin-top: var(--space-2);
  }
  .add-btn {
    display: none;
  }

  @media (max-width: 760px) {
    .start-head {
      margin-top: 0;
    }
    .add-btn {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: var(--control);
      height: var(--control);
      border-radius: var(--radius-pill);
      background: var(--ink); /* as the sidebar's Stelle hinzufügen: light on dark mode */
      color: var(--paper);
    }
    .add-btn:hover {
      background: var(--fill-hover);
      color: var(--paper);
    }
    .add-btn :global(svg.lucide) {
      width: var(--icon);
      height: var(--icon);
      margin: 0;
    }
  }
</style>
