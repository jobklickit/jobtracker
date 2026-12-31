<script lang="ts">
  /* "Wie lief’s?", once the round's appointment is over: a rating 1–5,
     the reflection (saved 600 ms after typing and on leaving the field; later preparations read it), "Dankesmail als
     Aufgabe" (once per round) and "Nächste Runde anlegen". Local state: the typed reflection not yet saved. */
  import { onDestroy, untrack } from "svelte";
  import type { InterviewRound } from "#lib/server/features/interview/queries.ts";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let {
    round,
    writer,
    textMax,
    onaddround,
  }: { round: InterviewRound; writer: InterviewWriter; textMax: number; onaddround: () => void } = $props();

  let reflection = $state(untrack(() => round.reflection));
  let saved = $state(untrack(() => round.reflection));
  let status = $state("");
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Another round, or a reload, shows that round's saved reflection unless the field holds unsaved typing.
  $effect(() => {
    const value = round.reflection;
    untrack(() => {
      if (reflection === saved) reflection = value;
      saved = value;
    });
  });

  async function save() {
    clearTimeout(timer);
    if (reflection === saved) return;
    const submitted = reflection;
    status = "Wird gespeichert …";
    // A saved round changes nothing else on the page; the Erstgespräch not saved yet gets its id from the reload.
    const result = await writer.run(
      "roundSave",
      { round: round.id, reflection: submitted },
      { refresh: round.id === null },
    );
    if (result.ok) saved = submitted;
    status = result.ok ? "Gespeichert" : "Nicht gespeichert. Bitte erneut versuchen.";
  }

  onDestroy(() => clearTimeout(timer));
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (reflection !== saved) event.preventDefault();
  }}
/>
<section class="iw-card paper-card flat" id="iw-rating" aria-labelledby="iw-rating-title">
  <h2 class="title-card" id="iw-rating-title">Wie lief’s?</h2>
  <div class="iw-rate" role="group" aria-label="Bewertung">
    {#each [1, 2, 3, 4, 5] as value (value)}<button
        type="button"
        class:on={(round.rating ?? 0) >= value}
        aria-pressed={round.rating === value}
        aria-label="{value} von 5"
        disabled={writer.pending}
        onclick={() => void writer.run("roundSave", { round: round.id, rating: value })}>{value}</button
      >{/each}
  </div>
  <label class="visually-hidden" for="iw-reflection">Wie lief es?</label><textarea
    id="iw-reflection"
    rows="3"
    maxlength={textMax}
    placeholder="Was wurde gefragt, was lief gut, was willst du nächstes Mal anders machen?"
    bind:value={reflection}
    oninput={() => {
      status = "Wird automatisch gespeichert …";
      clearTimeout(timer);
      timer = setTimeout(() => void save(), 600);
    }}
    onblur={() => void save()}></textarea>
  {#if status}<span class="text-meta" role="status">{status}</span>{/if}
  <div class="l-cluster">
    <Button
      variant="ink"
      size="small"
      disabled={writer.pending || round.thanksAdded}
      onclick={() => void writer.run("thanks", { round: round.id })}
      >{#if round.thanksAdded}<HeaderIcon name="check" />Dankesmail ist eine Aufgabe{:else}<HeaderIcon
          name="plus"
        />Dankesmail als Aufgabe{/if}</Button
    >
    <Button size="small" disabled={writer.pending} onclick={onaddround}>Nächste Runde anlegen</Button>
  </div>
</section>

<style>
  .iw-rate {
    display: flex;
    gap: var(--space-2);
  }
  .iw-rate button {
    width: var(--control);
    height: var(--control);
    border-radius: var(--radius-pill);
    background: var(--chip);
    color: var(--ink);
    font-size: var(--text-ui);
    font-weight: 700;
  }
  .iw-rate button.on {
    background: var(--marker);
    color: var(--on-marker);
  }
  #iw-reflection {
    width: 100%;
    padding: var(--space-4);
    border: 0;
    background: var(--surface);
    resize: vertical;
  }
</style>
