<script lang="ts">
  /* The Notizen page's composer (old routes/(app)/notizen/Notes.svelte): a two-line field, the tip beside Speichern,
     and, when the draft holds a link, the offer to save it as an application instead (the new-job page, prefilled).
     Ctrl/Cmd+Enter saves, Enter alone is a new line. A failed save keeps the text and its retry key. Without
     JavaScript it is a plain form post to the page's `add` action. */
  import type { NoteCard } from "#lib/server/features/notes/queries.ts";
  import { onMount } from "svelte";
  import { NOTE_TEXT_MAX } from "../../schemas/notes.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { postAction, problem } from "./submit.ts";
  import { firstLink } from "./tags.ts";

  let {
    autofocus = false,
    serverError = "",
    onadded,
    onerror,
  }: {
    /** Focus the field on arrival (no notes yet). */
    autofocus?: boolean;
    /** The add action's message after a plain form post (no JavaScript). */
    serverError?: string;
    onadded: (note: NoteCard) => void;
    /** A failed save's message for the page's error line ("" clears it). */
    onerror: (message: string) => void;
  } = $props();

  let draft = $state("");
  let key = $state(crypto.randomUUID());
  let saving = $state(false);
  let empty = $state(false); // saved with nothing written (Ctrl/Cmd+Enter)
  let field = $state<HTMLTextAreaElement>();
  // A link in the draft might be a job ad.
  const link = $derived(firstLink(draft) ?? "");

  async function create(event?: SubmitEvent) {
    event?.preventDefault();
    if (saving) return;
    if (!draft.trim()) {
      onerror("Schreib zuerst etwas in die Notiz.");
      empty = true;
      field?.focus();
      return;
    }
    empty = false;
    onerror("");
    saving = true;
    const result = await postAction("/notizen?/add", { text: draft.trim(), key });
    saving = false;
    if (result.type !== "success") {
      onerror(problem(result, "Nicht gespeichert. Bitte erneut versuchen."));
      return;
    }
    draft = "";
    key = crypto.randomUUID();
    toast("Notiz gespeichert.");
    onadded((result.data as { note: NoteCard }).note);
  }

  onMount(() => {
    if (autofocus) field?.focus();
  });
</script>

<form class="capture paper-card" method="post" action="/notizen?/add" onsubmit={create}>
  <input type="hidden" name="key" value={key} />
  <label class="visually-hidden" for="neue-notiz">Neue Notiz</label>
  <textarea
    id="neue-notiz"
    name="text"
    bind:this={field}
    bind:value={draft}
    rows="2"
    maxlength={NOTE_TEXT_MAX}
    placeholder="Was willst du festhalten? Ein Gedanke, ein Kontakt, ein Link …"
    disabled={saving}
    aria-invalid={empty || Boolean(serverError) || undefined}
    oninput={() => {
      if (!empty) return;
      empty = false;
      onerror("");
    }}
    onkeydown={(event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void create();
      }
    }}></textarea>
  <div class="capture-row l-row">
    <p class="capture-tip text-meta">
      Link einer Stellenanzeige? jobklick bietet an, sie als Bewerbung anzulegen. Mit #Wort vergibst du Tags.
    </p>
    <Button type="submit" variant="ink" busy={saving} disabled={!draft.trim()}>Speichern</Button>
  </div>
  {#if link}
    <div class="link-offer callout lime l-cluster-center" role="group" aria-label="Link als Bewerbung anlegen">
      <AiTag title="Die KI liest die Anzeige aus, wenn du sie als Bewerbung anlegst" />
      <span class="link-offer-text">Das sieht nach einer Stellenanzeige aus.</span>
      <Button variant="ink" size="small" href="/jobs/new?url={encodeURIComponent(link)}">Als Bewerbung anlegen</Button>
    </div>
  {/if}
</form>

<style>
  /* The capture card: a two-line field, the tip beside Speichern (stacked on phones). */
  .capture {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--card-padding);
  }
  .capture textarea {
    width: 100%;
    min-height: 0;
    padding: var(--space-4);
    border: 0;
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-body);
    line-height: 1.5;
    resize: vertical;
  }
  .capture textarea:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 0;
  }
  .capture textarea[aria-invalid="true"] {
    outline: 2px solid var(--danger);
  }
  .capture-tip {
    flex: 1;
  }
  .link-offer {
    font-size: var(--text-small);
  }
  .link-offer-text {
    flex: 1;
    min-width: 12em;
  }
  @container notes (max-width: 620px) {
    .capture-row {
      flex-direction: column;
      align-items: stretch;
    }
  }
</style>
