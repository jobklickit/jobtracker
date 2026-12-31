<script lang="ts">
  /* One row of Start's list (old routes/(app)/Overview.svelte:308-346): a link to the job page with initials, title
     (a heart for a starred job), "Firma, Ort", the status line coloured by urgency over the four-step track, the
     Passung in eighths and a chevron. On phones the status line moves under the place; track and chevron go. */
  import type { OverviewJob } from "#lib/server/features/jobs/overview.ts";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import { eighths, initials, stage, STAGES, statusText, tone } from "./list.ts";

  let { job, closed = false }: { job: OverviewJob; closed?: boolean } = $props();

  const at = $derived(stage(job));
  const fit = $derived(eighths(job));
  const status = $derived(statusText(job));
</script>

<!-- "tap": a hover preload would run the job page load and clear the unread marker. -->
<a class="row" class:closed href="/jobs/{job.id}" data-sveltekit-preload-data="tap">
  <span class="avatar" aria-hidden="true">{initials(job)}</span>
  <span class="row-main">
    <span class="row-title"
      >{#if job.interest}<span class="fav" role="img" aria-label="Favorit"><HeaderIcon name="heart" size="sm" /></span
        >{/if}<span class="title-text">{job.title || job.host || "Stelle ohne Titel"}</span></span
    >
    <span class="row-place text-meta">{[job.company, job.location].filter(Boolean).join(", ")}</span>
    <span class="row-status m-only" data-tone={tone(job)}>{status}</span>
  </span>
  <span class="row-progress d-only">
    <span class="row-status" data-tone={tone(job)}>{status}</span>
    <span class="track" role="img" aria-label={at < 0 ? "Abgeschlossen" : `Status: ${STAGES[at]}`}
      >{#each STAGES as label, i (label)}<span class:done={at >= 0 && i < at} class:current={i === at}
        ></span>{/each}</span
    >
  </span>
  {#if fit !== null}<span class="fit pill pill-grey" class:good={fit >= 5} title="Passung {fit} von 8">{fit}/8</span
    >{:else}<span class="fit-none" aria-hidden="true"></span>{/if}
  <span class="chev d-only" aria-hidden="true"><HeaderIcon name="chevron-right" /></span>
</a>

<style>
  /* Avatar, title over "company, place", status over the four-step track, Passung, chevron. */
  .row {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 190px 56px 18px;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    color: var(--ink);
    text-decoration: none;
    transition: background 0.12s;
  }
  .row:hover {
    background: var(--surface);
    color: var(--ink);
  }
  .row:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: -2px;
  }
  /* Archived rows are muted by colour, not by opacity: 0.7 left the grey texts at 3:1 (WCAG AA needs 4.5:1). Only the
     track still fades; it carries no text. */
  .row.closed,
  .row.closed:hover {
    color: var(--grey);
  }
  .closed .track {
    opacity: 0.7;
  }
  .avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-item);
    background: var(--fill);
    color: var(--on-fill);
    font-size: var(--text-meta);
    font-weight: 700;
  }
  .closed .avatar {
    background: var(--chip);
    color: var(--grey);
  }
  .row-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .row-title {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .title-text,
  .row-place {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title-text {
    min-width: 0;
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .fav {
    display: inline-flex;
    flex: none;
    color: var(--ink);
  }
  .fav :global(svg.lucide) {
    fill: currentColor;
  }
  .row-place {
    margin-top: var(--space-half);
  }
  .row-progress {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .row-status {
    font-size: var(--text-small);
    font-weight: 500;
    color: var(--grey);
  }
  .row-status[data-tone="ink"] {
    color: var(--ink);
    font-weight: 600;
  }
  .row-status[data-tone="warn"] {
    color: var(--warn);
    font-weight: 600;
  }
  .row-status[data-tone="danger"] {
    color: var(--danger);
    font-weight: 600;
  }
  .track {
    display: flex;
    gap: var(--space-1);
  }
  .track span {
    width: 22px;
    height: 4px;
    border-radius: var(--radius-pill);
    background: var(--line);
  }
  .track span.done {
    background: var(--ink);
  }
  .track span.current {
    background: var(--marker-strong);
  }
  .fit {
    justify-self: end;
    height: 28px;
    padding: 0 var(--space-3);
    font-weight: 600;
  }
  .fit.good {
    background: var(--marker);
    color: var(--on-marker);
  }
  .chev {
    display: inline-flex;
    color: var(--hollow-strong);
    transition: transform 0.12s;
  }
  .chev :global(svg.lucide) {
    width: var(--icon);
    height: var(--icon);
    margin: 0;
  }
  .row:hover .chev {
    transform: translateX(2px);
  }
  .m-only {
    display: none;
  }

  @media (max-width: 760px) {
    .d-only {
      display: none;
    }
    .m-only {
      display: block;
    }
    .row {
      grid-template-columns: 40px minmax(0, 1fr) auto;
      gap: var(--space-3);
      padding: var(--space-3) var(--space-2);
    }
    .avatar {
      width: 40px;
      height: 40px;
    }
    .row-main .row-status {
      margin-top: var(--space-1);
      font-size: var(--text-meta);
      font-weight: 600;
    }
    .fit-none {
      display: none;
    }
  }
</style>
