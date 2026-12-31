<script lang="ts">
  /* Start's "Als Nächstes": the one most urgent thing. "Auf morgen" moves
     a task to tomorrow (the job's reschedule); a draft or a job to start is put off in this browser until tomorrow
     (localStorage `start-later`), and the next candidate shows. The look is NextStepCard, shared with the job page. */
  import { onMount } from "svelte";
  import type { NextItem } from "#lib/server/features/planner/rules.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import NextStepCard from "../../ui/NextStepCard.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { nextView, tomorrow } from "./cards.ts";
  import type { StartActions } from "./start-actions.svelte.ts";

  let { items, today, hasJobs, start }: { items: NextItem[]; today: string; hasJobs: boolean; start: StartActions } =
    $props();

  const LATER_KEY = "start-later"; // {item key: the day it was put off}
  let later = $state<Record<string, string>>({});
  onMount(() => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(LATER_KEY) || "{}");
      // Only today's: tomorrow the item is back.
      if (stored && typeof stored === "object")
        later = Object.fromEntries(Object.entries(stored).filter(([, day]) => day === today));
    } catch {
      /* private mode or a broken value: nothing put off */
    }
  });

  const item = $derived(items.find((candidate) => candidate.kind === "task" || later[candidate.key] !== today));
  const view = $derived(item ? nextView(item, today) : null);

  async function putOff(event: SubmitEvent) {
    event.preventDefault();
    if (!item || start.pending) return;
    if (item.kind !== "task") {
      later = { ...later, [item.key]: today };
      try {
        window.localStorage.setItem(LATER_KEY, JSON.stringify(later));
      } catch {
        /* only for this visit */
      }
      return;
    }
    const result = await start.run(
      `/jobs/${item.jobId}/tasks?/reschedule`,
      { id: item.taskId, due_date: tomorrow(today) },
      "Auf morgen verschoben.",
    );
    if (!result.ok) toast(result.message || "Nicht verschoben. Bitte erneut versuchen.", "error");
  }
</script>

{#if item && view}
  <NextStepCard
    class="start-next"
    title={view.title}
    when={view.when}
    late={view.late}
    sub={view.sub}
    progress={view.progress}
  >
    {#snippet actions()}
      <a class="next-go" href={view.href}>{view.action}<HeaderIcon size="md" name="arrow-right" /></a>
      <form
        class="next-form"
        method="post"
        action={item.kind === "task" ? `/jobs/${item.jobId}/tasks?/reschedule&from=start` : undefined}
        onsubmit={putOff}
      >
        {#if item.kind === "task"}<input type="hidden" name="id" value={item.taskId} /><input
            type="hidden"
            name="due_date"
            value={tomorrow(today)}
          />{/if}
        <button type="submit" class="next-later" disabled={start.pending}>Auf morgen</button>
      </form>
    {/snippet}
  </NextStepCard>
{:else}
  <NextStepCard
    class="start-next"
    title={hasJobs ? "Gerade ist nichts dringend" : "Speichere deine erste Stelle"}
    sub={hasJobs ? "Neue Stellen findest du unter Jobs." : "Dann geht es hier mit dem nächsten Schritt weiter."}
  >
    {#snippet actions()}
      <a class="next-go" href={hasJobs ? "/entdecken" : "/jobs/new"}
        >{hasJobs ? "Jobs ansehen" : "Stelle hinzufügen"}<HeaderIcon size="md" name="arrow-right" /></a
      >
    {/snippet}
  </NextStepCard>
{/if}

<style>
  :global(.start-next) {
    grid-area: next;
  }
  .next-form {
    display: contents;
  }
</style>
