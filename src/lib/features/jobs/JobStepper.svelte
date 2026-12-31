<script lang="ts">
  /* Where the application stands: Gemerkt → Beworben → Gespräch → Angebot,
     each with the day it was reached. A step sets that status; on the right one action moves on, "Absage erhalten"
     closes, an offer is accepted or declined, a closed job or an accepted offer can be undone. The right column keeps
     its width, so the steps don't move when its buttons change. Every button is a form posting to the page. */
  import { enhance } from "$app/forms";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { STEP_LABELS } from "../../copy/job-page.ts";
  import type { JobPage } from "../../server/features/jobs/page.ts";
  import type { JobForm } from "./job-form.svelte.ts";
  import { formatDayMonthLong } from "./present.ts";

  let { job, form }: { job: JobPage; form: JobForm } = $props();

  const accepted = $derived(!job.closed && Boolean(job.offerAcceptedDate));
  const last = $derived(job.progress.length - 1);
  const next = $derived(job.progress[job.reached + 1]);

  function sub(index: number, date: string | null): string {
    if (index > job.reached) return "noch offen";
    const current = index === job.reached && !job.closed;
    if (!date) return current ? "aktuell" : "erreicht";
    return `${current ? "seit" : "am"} ${formatDayMonthLong(date)}`;
  }
</script>

<div class="stepper paper-card flat" class:closed={job.closed} aria-busy={form.pending}>
  <ol class="steps l-list" aria-label="Bewerbungsstatus">
    {#each job.progress as choice, index (choice.status)}
      {@const current = !job.closed && index === job.reached}
      {@const inert = form.pending || job.closed || current}
      <li
        class:done={index < job.reached || (job.closed && index === job.reached)}
        class:current
        aria-current={current ? "step" : undefined}
      >
        <!-- Each step sets that status; the current one, and every step while closed, does nothing. -->
        <form method="post" action="?/status" use:enhance={form.submit}>
          <input type="hidden" name="status" value={choice.status} />
          <button
            type="submit"
            class="step"
            aria-disabled={inert}
            title={job.closed || current ? undefined : `Auf „${STEP_LABELS[index]}“ setzen`}
            onclick={(event) => {
              if (inert) event.preventDefault();
            }}
          >
            <span class="bar" aria-hidden="true"></span>
            <span class="label">{STEP_LABELS[index]}</span>
            <span class="sub">{sub(index, choice.date)}</span>
          </button>
        </form>
      </li>
    {/each}
  </ol>
  <div class="acts">
    {#if job.closed}
      <span class="pill closed-pill"
        >{job.withdrawn ? "Zurückgezogen" : "Absage"}{job.closedDate
          ? ` am ${formatDayMonthLong(job.closedDate)}`
          : ""}</span
      >
      <form method="post" action="?/reopen" use:enhance={form.submit}>
        <button type="submit" class="quiet strong" disabled={form.pending}>Rückgängig</button>
      </form>
    {:else if accepted}
      <span class="pill accepted-pill"><HeaderIcon name="check" size="xs" />Angebot angenommen</span>
      <form method="post" action="?/unacceptOffer" use:enhance={form.submit}>
        <button type="submit" class="quiet strong" disabled={form.pending}>Rückgängig</button>
      </form>
    {:else if job.reached >= last}
      <form method="post" action="?/acceptOffer" use:enhance={form.submit}>
        <button type="submit" class="main primary" disabled={form.pending}>Angebot annehmen</button>
      </form>
      <form method="post" action="?/withdraw" use:enhance={form.submit}>
        <button type="submit" class="quiet" disabled={form.pending}>Ablehnen</button>
      </form>
    {:else if next}
      <form method="post" action="?/status" use:enhance={form.submit}>
        <input type="hidden" name="status" value={next.status} />
        <button type="submit" class="main" disabled={form.pending}
          >Als „{STEP_LABELS[job.reached + 1]}“ markieren</button
        >
      </form>
      <form method="post" action="?/status" use:enhance={form.submit}>
        <input type="hidden" name="status" value="REJECTED" />
        <button type="submit" class="quiet" disabled={form.pending}>Absage erhalten</button>
      </form>
    {/if}
  </div>
  {#if form.rest()}<StatusMessage kind="error">{form.rest()}</StatusMessage>{/if}
</div>

<style>
  .stepper {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-4) var(--space-6);
    padding: var(--space-4) var(--space-6);
  }
  .steps {
    flex: 1 1 480px;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--space-2);
  }
  li,
  li form {
    display: flex;
    flex: 1;
    min-width: 0;
  }
  .acts form {
    display: contents;
  }
  .step {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    color: var(--ink);
    text-align: left;
  }
  .step[aria-disabled="true"] {
    cursor: default;
  }
  .step:hover:not([aria-disabled="true"]) .bar {
    box-shadow: 0 0 0 2px var(--ink);
  }
  .step:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 4px;
    border-radius: var(--radius-sm);
  }
  .bar {
    display: block;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--line-soft);
    transition: box-shadow 0.12s;
  }
  .done .bar {
    background: var(--ink);
  }
  .current .bar {
    background: var(--marker-strong);
  }
  .closed .done .bar {
    background: var(--hollow);
  }
  .label {
    font-size: var(--text-small);
    font-weight: 500;
    color: var(--grey);
    overflow-wrap: anywhere;
  }
  .done .label,
  .current .label {
    color: var(--ink);
  }
  .closed .label {
    color: var(--grey);
  }
  .current .label {
    font-weight: 700;
  }
  .sub {
    margin-top: -6px;
    font-size: var(--text-caption);
    color: var(--grey);
  }
  /* Fixed width: the steps keep their place whichever buttons show. */
  .acts {
    flex: none;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: var(--space-1);
    width: 340px;
  }
  .acts button {
    height: var(--control);
    padding: 0 var(--space-3);
    border-radius: var(--radius-pill);
    color: var(--grey);
    font-size: var(--text-small);
    font-weight: 500;
    white-space: nowrap;
  }
  .acts .main {
    padding: 0 var(--space-5);
    border: 1px solid var(--field-edge);
    background: var(--paper);
    color: var(--ink);
    font-weight: 600;
  }
  .acts .main:hover:not(:disabled) {
    border-color: var(--edge);
  }
  .acts .primary {
    border-color: transparent;
    background: var(--fill);
    color: var(--on-fill);
  }
  .acts .primary:hover:not(:disabled) {
    background: var(--fill-hover);
    color: var(--on-fill);
  }
  .acts .quiet:hover:not(:disabled) {
    color: var(--ink);
  }
  .acts .strong {
    color: var(--ink);
    font-weight: 600;
  }
  .acts button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
  .acts button:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .pill {
    gap: var(--space-2);
    height: var(--control-compact);
    padding: 0 var(--space-3);
    font-weight: 600;
    white-space: nowrap;
  }
  .closed-pill {
    background: var(--chip);
    color: var(--ink-soft);
  }
  .accepted-pill {
    background: var(--marker);
    color: var(--on-marker);
  }
  .accepted-pill :global(svg.lucide) {
    stroke-width: 3;
  }
  .stepper > :global(.status-message) {
    flex: 1 1 100%;
    margin: 0;
  }
  /* Phones (Mobil_Bewerbung): labels without dates (the Details card keeps "Gemerkt am"), the actions under the
     steps, starting at the left. */
  @media (max-width: 760px) {
    .stepper {
      padding: var(--space-4);
    }
    .steps {
      gap: var(--space-1);
    }
    .sub {
      display: none;
    }
    .label {
      font-size: var(--text-caption);
    }
    .acts {
      width: auto;
      flex: 1 1 100%;
      flex-wrap: wrap;
      justify-content: flex-start;
    }
    .step {
      padding-block: var(--space-1); /* a taller tap area around the thin bar */
    }
  }
</style>
