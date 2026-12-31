<script lang="ts">
  /* The job page's "Als Nächstes": the job's next open step (earliest
     due, as in Aufgaben) with its call to action and "Erledigt"; without one, a started cover letter to finish;
     otherwise nothing. The look is NextStepCard, shared with Start.

     Data: `next` and `today` come from the job page's load (`jobPlanner`). "Erledigt" posts to /jobs/<id>/tasks
     ?/step and the page's load runs again; local state is only the pending save and its error. Without JavaScript
     "Erledigt" is a plain form post that comes back to the page. */
  import { tick } from "svelte";
  import type { NextActions } from "#lib/server/features/planner/rules.ts";
  import type { NextInterview } from "../interview/rounds.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import NextStepCard from "../../ui/NextStepCard.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { postAction, problem } from "../notes/submit.ts";
  import { cta, whenPill } from "./present.ts";

  let {
    jobId,
    next,
    today,
    interview = null,
    ondate,
  }: {
    jobId: number;
    next: NextActions;
    today: string;
    /** At the Gespräch step: the latest round (interview/rounds.ts nextInterview), shown before any task. */
    interview?: NextInterview | null;
    /** "Termin eintragen": opens the Gespräch tab's Termin sheet. */
    ondate?: () => void;
  } = $props();

  const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
  let pending = $state(false);
  let error = $state("");
  let heading = $state<HTMLHeadingElement>();

  const documentUrl = $derived(
    `/jobs/${jobId}${next.documentId === null ? "" : `?doc=${next.documentId}`}#kommunikation`,
  );

  async function done(event: SubmitEvent, id: number) {
    event.preventDefault();
    if (pending) return;
    const button = event.submitter;
    pending = true;
    error = "";
    const result = await postAction(`/jobs/${jobId}/tasks?/step`, { id, completed: true });
    pending = false;
    if (result.type !== "success") {
      error = problem(result, NOT_SAVED);
      return;
    }
    const notice = result.data?.notice;
    if (typeof notice === "string" && notice) toast(notice);
    // The next step replaced the button: keep the keyboard on the card.
    await tick();
    if (button && !button.isConnected) heading?.focus({ preventScroll: true });
  }
</script>

{#snippet status()}
  {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
{/snippet}

<!-- At the Gespräch step the card is about the interview (enter the appointment, prepare, attend, look back),
     before any task. -->
{#if interview}
  {@const talk = interview}
  <NextStepCard title={talk.title} when={talk.when} sub={talk.sub} headingId="next-title" bind:heading footer={status}>
    {#snippet actions()}
      {#if talk.phase === "none"}<button type="button" class="next-go" onclick={() => ondate?.()}
          >Termin eintragen<HeaderIcon size="md" name="arrow-right" /></button
        ><a class="next-later" href="#gespraech">Später</a>
      {:else if talk.phase === "before"}<a class="next-go" href="#interview"
          >Weiter vorbereiten<HeaderIcon size="md" name="arrow-right" /></a
        >
      {:else if talk.phase === "today"}{#if talk.link}<a class="next-go" href={talk.link} target="_blank" rel="noopener"
            >Beitreten<HeaderIcon size="md" name="arrow-right" /></a
          >{:else if talk.route}<a class="next-go" href={talk.route} target="_blank" rel="noopener"
            >Route öffnen<HeaderIcon size="md" name="arrow-right" /></a
          >{/if}<a class={talk.link || talk.route ? "next-later" : "next-go"} href="#spickzettel">Spickzettel öffnen</a>
      {:else}<a class="next-go" href="#iw-rating">Kurz festhalten<HeaderIcon size="md" name="arrow-right" /></a>{/if}
    {/snippet}
  </NextStepCard>
{:else if next.next}
  {@const step = next.next}
  {@const action = cta(step, jobId)}
  <NextStepCard
    title={step.title}
    when={whenPill(step, today)}
    late={step.dueDate !== null && step.dueDate < today}
    headingId="next-title"
    bind:heading
    footer={status}
  >
    {#snippet actions()}
      {#if action}<a class="next-go" href={action.href}>{action.label}<HeaderIcon size="md" name="arrow-right" /></a
        >{/if}
      <form
        class="next-form"
        method="post"
        action="/jobs/{jobId}/tasks?/step"
        onsubmit={(event) => void done(event, step.id)}
      >
        <input type="hidden" name="id" value={step.id} />
        <input type="hidden" name="completed" value="true" />
        <button type="submit" class="next-later" disabled={pending} aria-busy={pending || undefined}>Erledigt</button>
      </form>
    {/snippet}
  </NextStepCard>
{:else if next.letter}
  {@const letter = next.letter}
  <NextStepCard
    title="{letter.title || 'Motivationsschreiben'} fertigstellen"
    progress={{
      done: letter.done,
      total: letter.total,
      label: `${letter.done} von ${letter.total} Abschnitten abgehakt`,
    }}
    headingId="next-title"
    bind:heading
    footer={status}
  >
    {#snippet actions()}
      <a class="next-go" href={documentUrl}>Weiterschreiben<HeaderIcon size="md" name="arrow-right" /></a>
    {/snippet}
  </NextStepCard>
{:else}{@render status()}{/if}

<style>
  .next-form {
    display: contents;
  }
</style>
