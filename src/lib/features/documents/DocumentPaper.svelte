<script lang="ts">
  /* The document as a sheet: letterhead, subject and text, the open Aufbau
     parts, and the paragraph bar under it. Subject and text are the editor's state, so the autosave sees every
     keystroke; leaving the text saves at once. */
  import type { DocumentsData, JobDocument } from "#lib/server/features/documents/queries.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { PARAGRAPH_MODES, PARTS } from "../../copy/documents.ts";
  import type { DocumentEditor } from "./editor.svelte.ts";
  import { letterDate, paragraphAt, paragraphs } from "./present.ts";

  let {
    data,
    current,
    editor,
    company,
    location,
    contactLabel,
    textarea = $bindable(),
    titleInput = $bindable(),
  }: {
    data: DocumentsData;
    current: JobDocument;
    editor: DocumentEditor;
    company: string;
    location: string;
    contactLabel: string;
    textarea?: HTMLTextAreaElement;
    titleInput?: HTMLInputElement;
  } = $props();

  // Kürzer / Konkreter / Anderer Ton clicked before the caret was in a paragraph.
  let paraHint = $state(false);
  const blocks = $derived(paragraphs(editor.text));
  const marked = $derived(editor.caret === null ? null : (blocks[editor.caret] ?? null));
  const openParts = $derived(PARTS.filter((part) => !editor.outline.includes(part.key)));
  const busy = $derived(editor.pending || editor.autosaving);
  const sender = $derived(
    [
      data.sender.name || "Dein Name (im Bewerberprofil eintragen)",
      `${data.sender.postalCode} ${data.sender.city}`.trim(),
      data.sender.email,
      data.sender.phone,
    ]
      .filter(Boolean)
      .join(", "),
  );

  function trackCaret() {
    if (!textarea) return;
    editor.caret = paragraphAt(blocks, textarea.selectionStart);
    if (editor.caret !== null) paraHint = false;
  }

  function insertTemplate() {
    const templates = current.kind === "formal" ? data.formalTemplates : data.templates;
    editor.text = templates[editor.language] || templates[""] || "";
    editor.changed();
  }

  function paragraph(mode: string) {
    const index = marked ? editor.caret! : blocks.length === 1 ? 0 : null;
    if (index === null) {
      paraHint = true;
      textarea?.focus();
      return;
    }
    void editor.command("paragraph", { mode, paragraph: index, paragraph_text: blocks[index]!.text });
  }

  // The page grows with the text, as on paper; the textarea never scrolls on its own.
  function grow() {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
  }
  $effect(() => {
    void editor.text;
    void current.id;
    grow();
  });
  // A hidden view measures 0px; regrow once the page is laid out or its width changes.
  $effect(() => {
    if (!textarea || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => grow());
    observer.observe(textarea);
    return () => observer.disconnect();
  });
</script>

<svelte:window onresize={grow} />
<div class="paper-column l-stack">
  <section class="paper" data-font={editor.font} aria-label="Dokument bearbeiten">
    {#if current.kind !== "text"}
      <p class="paper-sender">{sender}</p>
      <div class="paper-recipient">
        <div>{company || "Firma"}</div>
        {#if editor.contact}<div>z. Hd. {contactLabel}</div>{/if}
        {#if location}<div>{location}</div>{/if}
      </div>
      <p class="paper-date">{data.sender.city}{data.sender.city ? ", " : ""}{letterDate(data.today)}</p>
    {/if}
    <div class="paper-subject">
      <label class="visually-hidden" for="document-title">Betreff</label><input
        id="document-title"
        bind:this={titleInput}
        maxlength="200"
        bind:value={editor.title}
        oninput={() => editor.changed()}
        placeholder="Betreff des Dokuments"
      />
    </div>
    <div class="letter-editor-body">
      <label class="visually-hidden" for="document-text">Dokumenttext</label><textarea
        id="document-text"
        bind:this={textarea}
        class="document-text"
        class:empty={!editor.text.trim()}
        bind:value={editor.text}
        maxlength={data.limits.text}
        spellcheck="true"
        lang={editor.language || "de"}
        oninput={() => {
          editor.changed();
          trackCaret();
        }}
        onblur={() => {
          if (editor.dirty && !editor.pending) void editor.flush();
        }}
        onselect={trackCaret}
        onclick={trackCaret}
        onkeyup={trackCaret}
        placeholder="Dein Text …"></textarea>
      {#if current.kind === "letter" && editor.text.trim() && editor.aiReady}{#each openParts as part (part.key)}<div
            class="open-part callout l-cluster-center"
          >
            <span>{part.label}: {part.hint}</span><Button
              variant="ink"
              size="small"
              disabled={busy}
              onclick={() => void editor.command("paragraph", { mode: "part", part: part.key })}
              >„{part.label}“ schreiben <AiTag /></Button
            >
          </div>{/each}{/if}
      {#if !editor.text.trim()}<div class="letter-empty callout l-stack">
          <h2 class="title-card">Noch kein Text</h2>
          <p>
            {#if current.kind === "text"}Schreib deinen Text direkt hier.{:else if current.kind === "formal"}Beginne mit
              einer Vorlage.{:else}Beginne mit einer Vorlage{data.canGenerate
                ? " oder lass dir einen ersten Entwurf schreiben"
                : ""}.{/if}
          </p>
          {#if current.kind !== "text"}<div class="letter-empty-actions l-cluster">
              <Button onclick={insertTemplate}><HeaderIcon name="file-text" />Vorlage einfügen</Button
              >{#if current.kind === "letter" && data.canGenerate}<Button
                  variant="ink"
                  disabled={busy}
                  onclick={() => void editor.command("generate")}>Entwurf schreiben <AiTag /></Button
                >{/if}
            </div>{/if}
        </div>{/if}
    </div>
  </section>
  {#if current.kind === "letter" && editor.aiReady}
    <div class="para-bar on-fill l-cluster-center" role="group" aria-labelledby="para-bar-label">
      <span id="para-bar-label" class="para-label" class:hint={paraHint} role="status"
        >{#if marked}Markierten Absatz {(editor.caret ?? 0) + 1}:{:else if paraHint}Erst den Cursor in einen Absatz
          setzen.{:else}Cursor in einen Absatz setzen, dann:{/if}</span
      >
      <!-- Always clickable: the paragraph under the last caret (or the only one); otherwise a short hint. -->
      {#each PARAGRAPH_MODES as { mode, label } (mode)}<Button
          size="small"
          variant={mode === "shorter" ? "lime" : "default"}
          disabled={busy}
          onclick={() => paragraph(mode)}>{label}</Button
        >{/each}
      <AiTag />
    </div>
  {/if}
</div>

<style>
  .paper-column {
    flex: 999 1 560px;
    gap: var(--space-3);
    min-width: 0;
  }
  /* The letter as a sheet in the app's face (design Editor). The PDF uses the chosen PDF font. The sheet's
     typography (1.7 line height, the sender line) imitates the printed letter and stays its own. */
  .paper {
    display: flex;
    flex-direction: column;
    min-height: 640px;
    padding: var(--space-16);
    border-radius: var(--radius-lg);
    background: var(--paper);
    box-shadow:
      0 1px 2px rgb(12 13 11 / 0.04),
      0 16px 40px rgb(12 13 11 / 0.05);
    color: var(--ink-soft);
    font-size: var(--text-ui);
    line-height: 1.7;
  }
  .paper-sender {
    color: var(--grey);
    font-size: var(--text-meta);
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .paper-recipient {
    margin: var(--space-6) 0 0;
    overflow-wrap: anywhere;
  }
  .paper-date {
    margin: var(--space-3) 0 0;
    text-align: right;
  }
  .paper-subject {
    min-width: 0;
    margin: var(--space-4) 0 var(--space-3);
  }
  .paper-subject input {
    width: 100%;
    height: auto;
    min-height: 30px;
    margin: 0;
    padding: 0 2px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 700;
    line-height: 1.6;
  }
  .paper-subject input:focus {
    box-shadow: none;
  }
  .paper-subject input:focus-visible {
    outline: 1px dashed var(--hollow);
    outline-offset: 6px;
  }
  .letter-editor-body {
    position: relative;
    flex: 1;
  }
  .document-text {
    display: block;
    width: 100%;
    min-height: 380px;
    margin: 0;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    color: inherit;
    font: inherit;
    line-height: 1.7;
    resize: none;
  }
  .document-text:focus {
    outline: none;
    box-shadow: none;
  }
  .document-text.empty::placeholder {
    color: transparent;
  }
  .letter-empty {
    position: absolute;
    inset: var(--space-4) var(--space-4) auto;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-4);
    text-align: left;
    pointer-events: none;
  }
  .letter-empty p {
    max-width: 34ch;
    color: var(--grey);
    font-size: var(--text-small);
    line-height: 1.5;
  }
  .letter-empty-actions {
    pointer-events: auto;
  }
  /* Parts of the Aufbau not in the letter yet, as rows on the paper with their own write button. */
  .open-part {
    gap: var(--space-3);
    margin-top: var(--space-3);
    padding: var(--space-2) var(--space-3);
  }
  .open-part > span {
    flex: 1 1 200px;
    color: var(--grey);
    font-size: var(--text-small);
  }
  /* "Markierten Absatz": an ink bar under the paper, acting on the paragraph the cursor is in. */
  .para-bar {
    padding: var(--space-3) var(--space-3) var(--space-3) var(--space-5);
    border-radius: var(--radius-lg);
    background: var(--fill);
    color: var(--on-fill);
    font-size: var(--text-small);
  }
  .para-label {
    flex: 1 1 160px;
  }
  .para-bar :global(.btn:not(.btn-lime)) {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--fill-track);
    color: var(--on-fill);
  }
  .para-label.hint {
    font-weight: 600;
  }
  @media (max-width: 760px) {
    .paper {
      min-height: 0;
      padding: var(--space-6) var(--space-5);
    }
    .letter-empty {
      inset: var(--space-2) 0 auto;
      padding: var(--space-3);
    }
    .letter-empty-actions {
      flex-direction: column;
    }
  }
</style>
