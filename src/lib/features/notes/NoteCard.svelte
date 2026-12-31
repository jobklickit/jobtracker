<script lang="ts">
  /* One card on the Notizen page: date and the pin toggle, title (or the
     first line), body, link, then the job it's filed under (or "+ Zuordnen") and its #tags as chips. The title opens
     the edit sheet (`onedit`). The pin toggle is a form of its own, so it also works without JavaScript; the page
     owns the writes (`onpin`). */
  import type { NoteCard } from "#lib/server/features/notes/queries.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { relativeDay } from "./dates.ts";
  import { untag, type Tagged } from "./tags.ts";

  let {
    note,
    today,
    busy = false,
    onpin,
    onedit,
    onassign,
  }: {
    note: NoteCard & Tagged;
    today: string;
    busy?: boolean;
    onpin: () => void;
    onedit: () => void;
    onassign: () => void;
  } = $props();

  // The #tags show as chips in the foot, so the text shows without them (display only: editing shows the stored
  // text).
  const shownTitle = $derived(untag(note.title, note.tags));
  const lines = $derived(untag(note.text, note.tags).trim().split("\n"));
  // Without a title the first line is the title; a note that is only its link shows just the link line.
  const first = $derived((lines[0] ?? "").trim());
  const heading = $derived(shownTitle || (first === note.link ? "" : first));
  // A line that is only the link shows as the link line below instead.
  const body = $derived(
    (shownTitle ? lines : lines.slice(1))
      .filter((line) => line.trim() !== note.link)
      .join("\n")
      .trim(),
  );
  const linkLabel = $derived(note.link ? note.link.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") : "");
  const company = $derived(note.job ? note.job.company || note.job.title || "Stelle ohne Titel" : "");
  const pinLabel = $derived(note.pinned ? "Nicht mehr anheften" : "Oben anheften");
</script>

<article class="note-card paper-card" class:pinned={note.pinned} aria-label={heading || linkLabel || "Notiz"}>
  <div class="note-head l-row">
    <time class="note-date text-meta" datetime={note.createdAt.toISOString()}>{relativeDay(note.createdAt, today)}</time
    >
    <form
      method="post"
      action="/notizen?/edit"
      onsubmit={(event) => {
        event.preventDefault();
        onpin();
      }}
    >
      <input type="hidden" name="id" value={note.id} />
      <input type="hidden" name="pinned" value={String(!note.pinned)} />
      <button
        type="submit"
        class="note-pin"
        aria-pressed={note.pinned}
        aria-label={pinLabel}
        title={pinLabel}
        disabled={busy}><HeaderIcon name="pin" size="md" /></button
      >
    </form>
  </div>

  <h2 class="note-title title-card">
    <button type="button" class="note-title-button" disabled={busy} onclick={onedit}
      >{heading || (linkLabel ? "Link" : "Notiz")}</button
    >
  </h2>
  {#if body}<p class="note-body">{body}</p>{/if}
  {#if note.link}<a class="note-link" href={note.link} target="_blank" rel="noopener"
      ><span>{linkLabel}</span><HeaderIcon name="arrow-up-right" size="sm" /></a
    >{/if}

  <div class="note-foot l-cluster-center">
    {#if note.job}<a class="note-job pill pill-grey" href="/jobs/{note.job.id}" data-sveltekit-preload-data="tap"
        >{company}</a
      >
    {:else}<button type="button" class="note-assign pill" disabled={busy} onclick={onassign}
        ><HeaderIcon size="xs" name="plus" />Zuordnen</button
      >{/if}
    {#each note.tags as tag (tag)}<span class="note-tag pill pill-grey">#{tag}</span>{/each}
  </div>
</article>

<style>
  .note-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--card-padding);
  }
  .note-date {
    flex: 1;
    white-space: nowrap;
  }
  .note-pin {
    display: grid;
    flex: none;
    place-items: center;
    width: var(--control-compact);
    height: var(--control-compact);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
  }
  .note-pin:hover:not(:disabled) {
    background: var(--chip);
  }
  .note-pin[aria-pressed="true"] {
    background: var(--marker);
    color: var(--on-marker);
  }
  .note-pin[aria-pressed="true"] :global(svg.lucide) {
    fill: currentColor;
  }
  .note-pin:focus-visible,
  .note-title-button:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .note-title {
    overflow-wrap: anywhere;
  }
  .note-title-button {
    border-radius: var(--radius-sm);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .note-title-button:hover:not(:disabled) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .note-body {
    color: var(--ink-soft);
    font-size: var(--text-ui);
    line-height: 1.5;
    white-space: pre-line;
    overflow-wrap: anywhere;
  }
  .note-link {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-underline-offset: 3px;
  }
  .note-link span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note-foot {
    margin-top: var(--space-1);
  }
  .note-foot:empty {
    display: none;
  }
  .note-job,
  .note-assign,
  .note-tag {
    gap: var(--space-2);
    max-width: 100%;
    height: var(--control-compact);
    white-space: nowrap;
  }
  .note-job {
    overflow: hidden;
    text-decoration: none;
    text-overflow: ellipsis;
  }
  .note-assign {
    border: 1.5px dashed var(--hollow-strong);
    color: var(--ink-soft);
  }
  .note-assign:hover:not(:disabled) {
    border-style: solid;
    color: var(--ink);
  }
  @media (pointer: coarse) {
    .note-pin {
      width: var(--control-small);
      height: var(--control-small);
    }
  }
</style>
