<script lang="ts">
  /* The black "Als Nächstes" card, shared by Start (NextCard: the most urgent thing across all jobs) and the job
     page (NextActions: this job's next step). The caller brings the data and the actions: buttons and links with
     class "next-go" (lime, the main step) or "next-later" (outlined), and status messages in `footer`.
     Phones keep it compact: no when-pill and no line under the title. */
  import type { Snippet } from "svelte";

  let {
    title,
    when = "",
    late = false,
    sub = "",
    progress = null,
    heading = $bindable(),
    headingId,
    class: className = "",
    actions,
    footer,
  }: {
    title: string;
    when?: string;
    late?: boolean;
    sub?: string;
    progress?: { done: number; total: number; label: string } | null;
    heading?: HTMLHeadingElement;
    headingId?: string;
    class?: string;
    actions: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<section class="next-card on-fill ink-card {className}" aria-label="Als Nächstes">
  <div class="next-main">
    <p class="next-eyebrow">
      <span class="next-dot" aria-hidden="true"></span><span class="next-label">Als Nächstes</span>
      {#if when}<span class="next-when" class:late>{when}</span>{/if}
    </p>
    <h2 class="next-title title-card" id={headingId} tabindex="-1" bind:this={heading}>
      {title}
    </h2>
    {#if progress}
      <p class="next-sub l-row">
        <span class="next-steps" role="img" aria-label={progress.label}
          >{#each { length: progress.total } as _, i}<span class:done={i < progress.done}></span>{/each}</span
        >{progress.done} von {progress.total} Abschnitten
      </p>
    {:else if sub}<p class="next-sub">{sub}</p>{/if}
  </div>
  <div class="next-acts">{@render actions()}</div>
  {@render footer?.()}
</section>

<style>
  .next-card {
    container: next-card / inline-size;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    align-content: space-between;
    gap: var(--space-4) var(--space-6);
  }
  .next-card > :global(.status-message) {
    flex: 1 1 100%;
  }
  .next-main {
    display: flex;
    flex: 1 1 260px;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }
  .next-eyebrow {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-caption);
    font-weight: 600;
    color: var(--on-fill-soft);
  }
  .next-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-pill);
    background: var(--marker);
  }
  .next-label {
    color: var(--marker);
  }
  .next-when {
    margin-left: var(--space-1);
    padding: var(--space-half) var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--fill-track);
    color: var(--on-fill-meta);
  }
  .next-when.late {
    color: var(--on-fill-danger);
  }
  .next-title {
    overflow-wrap: anywhere;
  }
  .next-sub {
    font-size: var(--text-meta);
    color: var(--on-fill-soft);
  }
  .next-steps {
    display: flex;
    gap: var(--space-1);
  }
  .next-steps span {
    width: 18px;
    height: 4px;
    border-radius: var(--radius-pill);
    background: var(--fill-track);
  }
  .next-steps span.done {
    background: var(--marker);
  }
  .next-acts {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .next-acts:empty {
    display: none;
  }
  .next-acts :global(:is(.next-go, .next-later)) {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--control);
    border-radius: var(--radius-pill);
    font-size: var(--text-small);
    text-decoration: none;
    white-space: nowrap;
  }
  .next-acts :global(.next-go) {
    padding: 0 var(--space-5);
    background: var(--marker);
    color: var(--on-marker);
    font-weight: 600;
  }
  .next-acts :global(.next-go:hover) {
    color: var(--on-marker);
    filter: brightness(1.05);
  }
  .next-acts :global(.next-later) {
    padding: 0 var(--space-4);
    border: 1px solid var(--fill-track);
    color: var(--on-fill);
    font-weight: 500;
  }
  .next-acts :global(.next-later:hover:not(:disabled)) {
    border-color: var(--on-fill-soft);
    color: var(--on-fill);
  }
  .next-acts :global(.next-later:disabled) {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .next-acts :global(:is(.next-go, .next-later):focus-visible) {
    outline: 2px solid var(--marker);
    outline-offset: 2px;
  }
  @container next-card (max-width: 520px) {
    .next-acts {
      flex: 1 1 100%;
      flex-wrap: wrap;
    }
    .next-acts > :global(*) {
      flex: 1 1 auto;
      justify-content: center;
    }
  }
  /* Phones: compact (the user's note: it took a lot of space). */
  @media (max-width: 760px) {
    .next-card {
      gap: var(--space-3);
    }
    .next-when,
    .next-sub {
      display: none;
    }
    .next-acts {
      flex: 1 1 100%;
    }
    .next-acts > :global(.next-go) {
      flex: 1;
      justify-content: center;
    }
  }
</style>
