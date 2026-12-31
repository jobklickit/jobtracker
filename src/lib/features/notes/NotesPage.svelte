<script lang="ts">
  /* The Notizen page (old routes/(app)/notizen/Notes.svelte): jot something down (a thought, a link, a contact), find
     it again (Angeheftet, Mit Bewerbung, Ohne Zuordnung, Links, or by search) and file it under a job now or later.
     Pinned notes come first, then the newest. A card's title opens the edit sheet, "+ Zuordnen" the job picker.

     Data: the page's load (`notesPage`); every write posts to the page's actions and the load runs again, so the
     cards arrive fresh as props. Local state: the filter, the search, the open sheet or picker, the note being
     saved. */
  import type { NoteCard as Note, NoteJob } from "#lib/server/features/notes/queries.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import PageHeader from "../../ui/PageHeader.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import JobPicker from "./JobPicker.svelte";
  import NoteCard from "./NoteCard.svelte";
  import NoteComposer from "./NoteComposer.svelte";
  import NoteSheet, { type NoteChanges } from "./NoteSheet.svelte";
  import { postAction, problem } from "./submit.ts";
  import { tagged, type Tagged } from "./tags.ts";

  type Filter = "all" | "pinned" | "job" | "free" | "link";
  type Shown = Note & Tagged;

  let {
    notes,
    jobs,
    today,
    form = null,
  }: {
    notes: Note[];
    jobs: NoteJob[];
    today: string;
    /** The last action's answer after a plain form post (no JavaScript). */
    form?: { errors?: Record<string, string[]> } | null;
  } = $props();

  const FILTERS: { key: Filter; label: string }[] = [
    { key: "all", label: "Alle" },
    { key: "pinned", label: "Angeheftet" },
    { key: "job", label: "Mit Bewerbung" },
    { key: "free", label: "Ohne Zuordnung" },
    { key: "link", label: "Links" },
  ];

  let filter = $state<Filter>("all");
  let query = $state("");
  let error = $state(""); // the page's error line: the composer's and the cards' failed saves
  let busy = $state<number | null>(null); // the note being saved
  let editing = $state<number | null>(null);
  let picking = $state<number | null>(null);

  const shown = $derived(notes.map(tagged));
  const byId = (id: number | null) => shown.find((note) => note.id === id) ?? null;
  const matches = (note: { pinned: boolean; job: unknown; link?: string | null }, key: Filter) =>
    key === "all" ||
    (key === "pinned" ? note.pinned : key === "job" ? !!note.job : key === "free" ? !note.job : !!note.link);
  const counts = $derived(
    Object.fromEntries(FILTERS.map(({ key }) => [key, shown.filter((note) => matches(note, key)).length])) as Record<
      Filter,
      number
    >,
  );
  const visible = $derived.by(() => {
    const words = query.trim().toLowerCase().replace(/^#/, "");
    return shown
      .filter((note) => matches(note, filter))
      .filter(
        (note) =>
          !words ||
          [note.title, note.text, note.job?.company ?? "", note.job?.title ?? "", ...note.tags]
            .join("\n")
            .toLowerCase()
            .includes(words),
      );
  });
  const serverError = $derived(
    Object.values(form?.errors ?? {})
      .flat()
      .join(" "),
  );

  /** Saves changes to a note; true when saved. */
  async function save(note: Shown, fields: NoteChanges): Promise<boolean> {
    busy = note.id;
    error = "";
    const result = await postAction("/notizen?/edit", { id: note.id, ...fields });
    busy = null;
    if (result.type === "success") return true;
    error = problem(result, "Nicht gespeichert. Bitte erneut versuchen.");
    return false;
  }

  async function remove(note: Shown) {
    if (!window.confirm("Diese Notiz löschen?")) return;
    busy = note.id;
    error = "";
    const result = await postAction("/notizen?/delete", { id: note.id });
    busy = null;
    if (result.type !== "success") {
      error = problem(result, "Nicht gelöscht. Bitte erneut versuchen.");
      return;
    }
    editing = null;
    toast("Notiz gelöscht.");
  }

  async function assign(jobId: number) {
    const note = byId(picking);
    if (!note || !(await save(note, { job: jobId }))) return;
    picking = null;
    toast("Notiz zugeordnet.");
  }
</script>

<div class="notes">
  <PageHeader title="Notizen" subtitle="Schnell festhalten, später der richtigen Bewerbung zuordnen." />

  <NoteComposer
    autofocus={!notes.length}
    {serverError}
    onerror={(message) => (error = message)}
    onadded={(note) => {
      // A new note is never pinned or filed; show it even when the filter would hide it.
      if (!matches({ ...note, link: tagged(note).link }, filter)) filter = "all";
    }}
  />

  {#if error || serverError}<StatusMessage kind="error">{error || serverError}</StatusMessage>{/if}

  {#if notes.length}
    <div class="tools l-cluster-center">
      <div class="segmented-tabs filters" role="group" aria-label="Notizen filtern">
        {#each FILTERS as option (option.key)}<button
            type="button"
            aria-pressed={filter === option.key}
            onclick={() => (filter = option.key)}>{option.label} <span class="num">{counts[option.key]}</span></button
          >{/each}
      </div>
      <label class="search-field">
        <HeaderIcon name="search" />
        <input
          type="search"
          bind:value={query}
          aria-label="Notizen durchsuchen"
          placeholder="Notizen durchsuchen"
          autocomplete="off"
        />
      </label>
    </div>

    {#if visible.length}
      <div class="note-grid">
        {#each visible as note (note.id)}<NoteCard
            {note}
            {today}
            busy={busy === note.id}
            onpin={() => void save(note, { pinned: !note.pinned })}
            onedit={() => (editing = note.id)}
            onassign={() => (picking = note.id)}
          />{/each}
      </div>
    {:else}
      <p class="notes-empty text-meta">Hier ist noch nichts.</p>
    {/if}
  {:else}
    <p class="notes-empty text-meta">Noch keine Notizen. Schreib oben einfach los.</p>
  {/if}
</div>

<NoteSheet
  note={byId(editing)}
  {jobs}
  busy={editing !== null && busy === editing}
  save={(fields) => {
    const note = byId(editing);
    return note ? save(note, fields) : Promise.resolve(false);
  }}
  ondelete={() => {
    const note = byId(editing);
    if (note) void remove(note);
  }}
  onclose={() => (editing = null)}
/>

<JobPicker
  open={picking !== null}
  {jobs}
  current={byId(picking)?.job?.id ?? null}
  busy={busy !== null}
  onpick={(jobId) => void assign(jobId)}
  onclose={() => (picking = null)}
/>

<style>
  .notes {
    container: notes / inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .notes :global(.page-header) {
    margin-bottom: 0;
  }
  .filters {
    flex: 0 1 auto;
  }
  .num {
    font-weight: 500;
    color: var(--grey);
  }
  .search-field {
    flex: 1 1 220px;
    max-width: 320px;
    margin-left: auto;
  }
  /* Two columns, newest first reads left to right; one on phones. */
  .note-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
    gap: var(--space-4);
  }
  @container notes (max-width: 620px) {
    /* All five filters stay visible: the pills wrap inside the track instead of scrolling out of sight. */
    .filters {
      flex-wrap: wrap;
    }
    .search-field {
      flex: 1 1 100%;
      max-width: none;
      margin-left: 0;
    }
    .note-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .notes-empty {
    padding: var(--space-6);
    text-align: center;
  }
</style>
