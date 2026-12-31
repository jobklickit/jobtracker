<script lang="ts" module>
  /** The changed fields, as the edit action takes them (`job` null: "Keine Bewerbung"). */
  export type NoteChanges = { title?: string; text?: string; pinned?: boolean; job?: number | null };
</script>

<script lang="ts">
  /* Editing a note on the Notizen page: the shared EditSheet with Titel,
     Text, Link, Gehört zu, Tags and Oben anheften; Löschen in the footer. Speichern sends only what changed; Esc, ×
     and Abbrechen discard. The page owns the writes: `save` resolves false when a change wasn't saved. */
  import type { NoteCard, NoteJob } from "#lib/server/features/notes/queries.ts";
  import { NOTE_TEXT_MAX, NOTE_TITLE_MAX } from "../../schemas/notes.ts";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Select from "../../ui/Select.svelte";
  import { applyTags, tagText, type Tagged } from "./tags.ts";

  let {
    note,
    jobs = [],
    busy = false,
    save,
    ondelete,
    onclose,
  }: {
    note: (NoteCard & Tagged) | null;
    /** "Gehört zu": the user's active jobs (the note's own job is added if it isn't one of them). */
    jobs?: NoteJob[];
    busy?: boolean;
    save: (fields: NoteChanges) => Promise<boolean>;
    ondelete: () => void;
    onclose: () => void;
  } = $props();

  let saving = $state(false);
  let error = $state("");
  let title = $state("");
  let text = $state("");
  let link = $state("");
  let job = $state("");
  let tags = $state("");
  let pinned = $state(false);
  let shownId: number | null = null;
  // A copy of the fields each time a note opens (not when the open note arrives fresh from the load).
  $effect.pre(() => {
    const id = note?.id ?? null;
    if (id === shownId) return;
    shownId = id;
    if (!note) return;
    title = note.title;
    text = note.text;
    link = note.link ?? "";
    job = String(note.job?.id ?? "");
    tags = tagText(note.tags);
    pinned = note.pinned;
    error = "";
  });

  const jobLabel = (value: { company: string; title: string }) => value.company || value.title || "Stelle ohne Titel";
  const options = $derived([
    ...(note?.job && !jobs.some((value) => value.id === note.job?.id) ? [note.job] : []),
    ...jobs,
  ]);
  const choices = $derived([
    ...options.map((option) => ({ value: String(option.id), label: jobLabel(option) })),
    { value: "", label: "Keine Bewerbung" },
  ]);
  const dirty = () =>
    !!note &&
    (title !== note.title ||
      text !== note.text ||
      link !== (note.link ?? "") ||
      job !== String(note.job?.id ?? "") ||
      tags !== tagText(note.tags) ||
      pinned !== note.pinned);

  async function submit() {
    if (!note || saving) return;
    let nextTitle = title;
    let nextText = text;
    // A changed link replaces the old one where it's written (removed if emptied).
    if (note.link && link.trim() !== note.link) {
      const swap = (value: string) => value.split(note.link as string).join(link.trim());
      nextTitle = swap(nextTitle).trim();
      nextText = swap(nextText);
    }
    if (tags !== tagText(note.tags))
      ({ title: nextTitle, text: nextText } = applyTags(nextTitle, nextText, note.tags, tags));
    const fields: NoteChanges = {};
    if (nextTitle !== note.title) fields.title = nextTitle;
    if (nextText !== note.text) fields.text = nextText;
    if (pinned !== note.pinned) fields.pinned = pinned;
    if (job !== String(note.job?.id ?? "")) fields.job = job ? Number(job) : null;
    if (!Object.keys(fields).length) return onclose();
    saving = true;
    error = "";
    const ok = await save(fields).finally(() => (saving = false));
    if (ok) onclose();
    else error = "Nicht gespeichert. Bitte erneut versuchen.";
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty() || saving) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>

<EditSheet
  open={!!note}
  heading="Notiz bearbeiten"
  busy={saving || busy}
  {error}
  onsave={() => void submit()}
  {ondelete}
  {onclose}
>
  <label class="sheet-field"
    >Titel<input
      class="sheet-title"
      bind:value={title}
      maxlength={NOTE_TITLE_MAX}
      placeholder="Titel (optional)"
      data-autofocus
    /></label
  >
  <label class="sheet-field">Text<textarea bind:value={text} maxlength={NOTE_TEXT_MAX} rows="6"></textarea></label>
  {#if note?.link}<label class="sheet-field">Link<input type="url" bind:value={link} autocomplete="off" /></label>{/if}
  <label class="sheet-field"
    >Gehört zu<Select value={job} onchange={(event) => (job = event.currentTarget.value)} options={choices} /></label
  >
  <label class="sheet-field">Tags<input bind:value={tags} placeholder="#Messe #Gehalt" autocomplete="off" /></label>
  <label class="sheet-check"><input type="checkbox" bind:checked={pinned} />Oben anheften</label>
</EditSheet>

<style>
  .sheet-title {
    font-weight: 600 !important;
  }
</style>
