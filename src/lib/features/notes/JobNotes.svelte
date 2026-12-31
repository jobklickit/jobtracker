<script lang="ts">
  /* The job page's Notizen card: the notes, pinned
     first, then a new note in one line ("Hinzufügen", or Ctrl/Cmd+Enter). A note's text (click, Enter, Space) or
     ⋯ Bearbeiten opens the edit sheet: the text and "Oben anheften", saved with Speichern. ⋯ also pins/unpins and
     deletes.

     Data: `notes` comes from the job page's load (`jobNotes(ctx, jobId)`); every write posts to the actions of
     /jobs/<id>/notes and then the page's load runs again, so the list arrives fresh as props. Local state is only
     what isn't saved: the new note's draft and its retry key, and the open sheet. Without JavaScript the add row and
     the menu's Anheften/Löschen are plain form posts that come back to /jobs/<id>#notizen. */
  import type { JobNote } from "#lib/server/features/notes/queries.ts";
  import { EMPTY_NOTE, NOTE_TEXT_MAX } from "../../schemas/notes.ts";
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import RetryButton from "../../ui/RetryButton.svelte";
  import Button from "../../ui/Button.svelte";
  import Card from "../../ui/Card.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { formatDateTime } from "../../ui/dates.ts";
  import { toast } from "../../ui/toast.svelte.ts";
  import { berlinDay, relativeDay } from "./dates.ts";
  import { postAction, problem } from "./submit.ts";

  let {
    jobId,
    notes,
    context = "",
  }: {
    jobId: number;
    /** The job's notes as `jobNotes` returns them (pinned first, then newest). */
    notes: JobNote[];
    /** The sheet's context line, e.g. "Firma, Stellentitel". */
    context?: string;
  } = $props();

  const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
  const NOT_DELETED = "Nicht gelöscht. Bitte erneut versuchen.";
  const action = (name: "add" | "edit" | "delete") => `/jobs/${jobId}/notes?/${name}`;
  const today = berlinDay(new Date());

  // The new note: its draft and the key a retry sends again, so a lost answer never adds it twice.
  let draft = $state("");
  let key = $state(crypto.randomUUID());
  let adding = $state(false);
  let addError = $state("");
  let field = $state<HTMLTextAreaElement>();

  // A write to a saved note (pin, sheet, delete): which note, and the error that belongs to no sheet.
  let busy = $state<number | null>(null);
  let error = $state("");

  // The edit sheet: the open note's id and a copy of its fields taken when it opens, saved with Speichern.
  let sheet = $state<number | null>(null);
  let sheetText = $state("");
  let sheetPinned = $state(false);
  let sheetError = $state("");
  const sheetNote = $derived(sheet === null ? undefined : notes.find((note) => note.id === sheet));
  const sheetDirty = $derived(
    sheet !== null && (!sheetNote || sheetNote.text !== sheetText || sheetNote.pinned !== sheetPinned),
  );

  function openSheet(note: JobNote) {
    sheet = note.id;
    sheetText = note.text;
    sheetPinned = note.pinned;
    sheetError = "";
  }

  async function add() {
    if (adding || !draft.trim()) return;
    adding = true;
    addError = "";
    const result = await postAction(action("add"), { text: draft, key });
    adding = false;
    if (result.type !== "success") {
      addError = problem(result, NOT_SAVED);
      return;
    }
    draft = "";
    key = crypto.randomUUID();
    field?.focus({ preventScroll: true });
  }

  /** Saves changes to a note; a failure shows in the sheet when that note is open there. */
  async function update(id: number, fields: { text?: string; pinned?: boolean }): Promise<boolean> {
    if (busy !== null) return false;
    busy = id;
    error = sheetError = "";
    const result = await postAction(action("edit"), { id, ...fields });
    busy = null;
    if (result.type === "success") {
      toast("Gespeichert");
      return true;
    }
    if (sheet === id) sheetError = problem(result, NOT_SAVED);
    else error = problem(result, NOT_SAVED);
    return false;
  }

  async function saveSheet() {
    if (sheet === null) return;
    const [id, text, pinned] = [sheet, sheetText, sheetPinned];
    if (!text.trim()) {
      sheetError = EMPTY_NOTE;
      return;
    }
    const fields = {
      ...(sheetNote?.text !== text ? { text } : {}),
      ...(sheetNote?.pinned !== pinned ? { pinned } : {}),
    };
    if (!Object.keys(fields).length || (await update(id, fields))) sheet = null;
  }

  async function remove(id: number) {
    if (busy !== null || !window.confirm("Diese Notiz löschen?")) return;
    busy = id;
    error = sheetError = "";
    const result = await postAction(action("delete"), { id });
    busy = null;
    if (result.type === "success") {
      if (sheet === id) sheet = null;
      toast("Notiz gelöscht");
    } else if (sheet === id) sheetError = problem(result, NOT_DELETED);
    else error = problem(result, NOT_DELETED);
  }

  /** The menu row's own form: no page navigation; the menu closes. */
  function handled(event: SubmitEvent, run: () => Promise<unknown>) {
    event.preventDefault();
    (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
    void run();
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (draft.trim() || sheetDirty || adding || busy !== null) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>

<Card title="Notizen" id="notizen" class="job-notes">
  {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
  <ul class="personal-note-list l-list">
    {#each notes as note (note.id)}
      <li id="personal-note-{note.id}">
        <div class="personal-note-head">
          <div class="personal-note-body">
            <div
              class="personal-note-text"
              role="button"
              tabindex="0"
              aria-label="Notiz bearbeiten: {note.text.slice(0, 80)}"
              onclick={() => openSheet(note)}
              onkeydown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  openSheet(note);
                }
              }}
            >
              {note.text}
            </div>
            <p class="personal-note-meta">
              <time datetime={note.createdAt.toISOString()} title={formatDateTime(note.createdAt)}
                >{relativeDay(note.createdAt, today)}{note.isInterview ? ", Gespräch" : ""}</time
              >{#if note.pinned}<span class="personal-note-pin">Angeheftet</span>{/if}
            </p>
          </div>
          <ActionMenu label="Aktionen Notiz" iconOnly icon="ellipsis" triggerClass="note-more">
            <button
              type="button"
              class="menu-item"
              onclick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                openSheet(note);
              }}>Bearbeiten</button
            >
            <form
              method="post"
              action={action("edit")}
              onsubmit={(event) => handled(event, () => update(note.id, { pinned: !note.pinned }))}
            >
              <input type="hidden" name="id" value={note.id} />
              <input type="hidden" name="pinned" value={String(!note.pinned)} />
              <button type="submit" class="menu-item" disabled={busy !== null}
                >{note.pinned ? "Lösen" : "Anheften"}</button
              >
            </form>
            <form method="post" action={action("delete")} onsubmit={(event) => handled(event, () => remove(note.id))}>
              <input type="hidden" name="id" value={note.id} />
              <button type="submit" class="menu-item danger" disabled={busy !== null}>Löschen</button>
            </form>
          </ActionMenu>
        </div>
      </li>
    {/each}
  </ul>

  <form
    class="note-add"
    method="post"
    action={action("add")}
    aria-busy={adding}
    onsubmit={(event) => {
      event.preventDefault();
      void add();
    }}
  >
    <input type="hidden" name="key" value={key} />
    <label class="visually-hidden" for="note-add-{jobId}">Neue Notiz</label>
    <textarea
      bind:this={field}
      bind:value={draft}
      id="note-add-{jobId}"
      name="text"
      rows="1"
      maxlength={NOTE_TEXT_MAX}
      placeholder="Neue Notiz …"
      readonly={adding}
      aria-invalid={Boolean(addError)}
      oninput={() => (addError = "")}
      onkeydown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void add();
        }
      }}></textarea>
    {#if addError}
      <RetryButton type="submit" label="Notiz erneut speichern" disabled={!draft.trim()} busy={adding} />
    {:else}
      <Button size="small" type="submit" disabled={!draft.trim()} busy={adding}>Hinzufügen</Button>
    {/if}
    {#if addError}<StatusMessage kind="error">{addError}</StatusMessage>{/if}
  </form>
</Card>

<EditSheet
  open={sheet !== null}
  heading="Notiz bearbeiten"
  {context}
  busy={busy !== null && busy === sheet}
  error={sheetError}
  onsave={() => void saveSheet()}
  ondelete={() => sheet !== null && void remove(sheet)}
  onclose={() => (sheet = null)}
>
  <label class="sheet-field"
    >Notiz<textarea rows="7" maxlength={NOTE_TEXT_MAX} bind:value={sheetText} aria-describedby="personal-note-tags-hint"
    ></textarea></label
  >
  <p class="sheet-hint" id="personal-note-tags-hint">Mit #Wort vergibst du Tags.</p>
  <label class="sheet-check"><input type="checkbox" bind:checked={sheetPinned} />Oben anheften</label>
</EditSheet>

<style>
  .personal-note-list {
    display: grid;
  }
  .personal-note-list:empty {
    display: none;
  }
  .personal-note-list > li {
    min-width: 0;
    padding: var(--space-3) 0;
  }
  .personal-note-list > li + li {
    border-top: 1px solid var(--line-soft);
  }
  .personal-note-list > li:first-child {
    padding-top: 0;
  }
  .personal-note-head {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }
  .personal-note-body {
    flex: 1;
    min-width: 0;
  }
  .personal-note-text {
    color: var(--ink);
    font-size: var(--text-small);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .personal-note-text:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .personal-note-text:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
  .personal-note-pin {
    margin-left: var(--space-2);
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--chip);
    font-weight: 600;
  }
  .personal-note-meta {
    margin-top: var(--space-half);
    font-size: var(--text-caption);
    color: var(--grey);
  }
  /* The ⋯ trigger. */
  .personal-note-head :global(.note-more) {
    display: grid;
    place-items: center;
    width: var(--control-compact);
    height: var(--control-compact);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--paper);
    color: var(--ink);
    cursor: pointer;
    list-style: none;
  }
  .personal-note-head :global(.note-more::-webkit-details-marker) {
    display: none;
  }
  .personal-note-head :global(.note-more:hover),
  .personal-note-head :global([open] > .note-more) {
    border-color: var(--edge);
  }
  .personal-note-head :global(.note-more svg.lucide) {
    width: var(--icon-md);
    height: var(--icon-md);
    margin: 0;
  }
  .personal-note-head form {
    display: contents;
  }
  .note-add {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--space-2);
    max-width: 820px;
  }
  .note-add textarea {
    flex: 1 1 0;
    width: 100%;
    min-width: 0;
    min-height: var(--control-small);
    resize: vertical;
    background: transparent;
    font-size: var(--text-small);
  }
  .note-add > :global(.status-message) {
    flex: 1 1 100%;
  }
</style>
