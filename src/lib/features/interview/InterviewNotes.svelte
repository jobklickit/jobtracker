<script lang="ts">
  /* "Notizen zum Gespräch": the job's notes written in this tab, newest
     first; a row opens the sheet "Notiz" (Speichern, Löschen), the add row adds one. They are the job's notes, so
     editing and deleting go to the Notizen card's actions and they show under Aufgaben & Notizen too. */
  import type { JobNote } from "#lib/server/features/notes/queries.ts";
  import { EMPTY_NOTE, NOTE_TEXT_MAX } from "../../schemas/notes.ts";
  import EditSheet from "../../ui/EditSheet.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { formatDateTime } from "../../ui/dates.ts";
  import { berlinDay, relativeDay } from "../notes/dates.ts";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let { notes, context, writer }: { notes: JobNote[]; context: string; writer: InterviewWriter } = $props();

  const today = berlinDay(new Date());
  const shown = $derived(
    notes
      .filter((note) => note.isInterview && note.text.trim())
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id),
  );

  let draft = $state("");
  let key = $state(crypto.randomUUID());
  let sheet = $state<{ id: number; text: string } | null>(null);
  let sheetError = $state("");
  let saving = $state(false);

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const submitted = draft;
    if (!submitted.trim() || writer.pending) return;
    const result = await writer.run("note", { text: submitted, key });
    if (!result.ok) return;
    key = crypto.randomUUID();
    if (draft === submitted) draft = "";
  }

  async function save() {
    if (!sheet) return;
    if (!sheet.text.trim()) {
      sheetError = EMPTY_NOTE;
      return;
    }
    saving = true;
    const result = await writer.run("notes-edit", { id: sheet.id, text: sheet.text }, { quiet: true });
    saving = false;
    if (result.ok) sheet = null;
    else sheetError = result.error;
  }

  async function remove() {
    if (!sheet || !window.confirm("Diese Notiz löschen?")) return;
    saving = true;
    const result = await writer.run("notes-delete", { id: sheet.id }, { quiet: true });
    saving = false;
    if (result.ok) sheet = null;
    else sheetError = result.error;
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (draft.trim()) event.preventDefault();
  }}
/>
<section class="iw-card iw-list paper-card flat" id="iw-notes" aria-labelledby="iw-notes-title">
  <h2 class="title-card" id="iw-notes-title">Notizen zum Gespräch</h2>
  <p class="text-meta">Wie es dir ging, offene Punkte, To-dos. Erscheint auch unter Aufgaben &amp; Notizen.</p>
  <div class="iw-rows">
    {#each shown as note (note.id)}<button
        type="button"
        class="iw-note"
        aria-label="Notiz bearbeiten: {note.text.slice(0, 80)}"
        onclick={() => {
          sheet = { id: note.id, text: note.text };
          sheetError = "";
        }}
        ><span class="iw-note-text">{note.text}</span><time
          class="text-meta"
          datetime={note.createdAt.toISOString()}
          title={formatDateTime(note.createdAt)}>{relativeDay(note.createdAt, today)}</time
        ></button
      >{/each}
    <form class="iw-add" method="post" action={writer.url("note")} onsubmit={add}>
      <input type="hidden" name="key" value={key} />
      <span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span><input
        id="iw-note-new"
        name="text"
        aria-label="Notiz zum Gespräch"
        bind:value={draft}
        maxlength={NOTE_TEXT_MAX}
        placeholder="Notiz hinzufügen"
        autocomplete="off"
      />
    </form>
  </div>
</section>

<EditSheet
  open={sheet !== null}
  heading="Notiz"
  canSave={Boolean(sheet?.text.trim())}
  {context}
  busy={saving}
  error={sheetError}
  onsave={() => void save()}
  ondelete={() => void remove()}
  onclose={() => (sheet = null)}
>
  {#if sheet}<label class="sheet-field"
      >Notiz<textarea rows="5" maxlength={NOTE_TEXT_MAX} bind:value={sheet.text}></textarea></label
    >{/if}
</EditSheet>

<style>
  .iw-note {
    display: flex;
    flex-direction: column;
    gap: var(--space-half);
    width: 100%;
    padding: var(--space-3) 0;
    border-top: 1px solid var(--line-soft);
    color: var(--ink);
    text-align: left;
  }
  .iw-note-text {
    font-size: var(--text-ui);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
