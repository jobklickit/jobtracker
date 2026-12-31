<script lang="ts">
  /* The top row's right side: save state and word count, Speichern, PDF and
     the "⋯" menu. Every menu action closes the menu first. */
  import FileDown from "@lucide/svelte/icons/file-down";
  import NotebookPen from "@lucide/svelte/icons/notebook-pen";
  import type { DocumentsData, JobDocument } from "#lib/server/features/documents/queries.ts";
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { Extras } from "./editor.svelte.ts";

  let {
    data,
    documents,
    current,
    text,
    mail,
    words,
    target,
    dirty,
    autosaving,
    pending,
    onsave,
    ondownload,
    onrename,
    onsavetemplate,
    oncommand,
  }: {
    data: DocumentsData;
    documents: JobDocument[];
    current: JobDocument;
    text: string;
    mail: string;
    words: number;
    target: number;
    dirty: boolean;
    autosaving: boolean;
    pending: boolean;
    onsave: () => void;
    ondownload: (format: "pdf" | "docx") => void;
    onrename: () => void;
    onsavetemplate: () => void;
    oncommand: (op: string, extras?: Extras) => Promise<boolean>;
  } = $props();

  let moreMenu = $state<{ close(restoreFocus?: boolean): void }>();
  const full = $derived(documents.length >= data.limits.documents);
  const templatesFull = $derived(data.savedTemplates.length >= data.limits.templates);

  function act(run: () => unknown) {
    moreMenu?.close();
    void run();
  }
</script>

<span class="doc-status text-meta" class:dirty aria-live="polite"
  >{#if autosaving}Wird gespeichert …{:else if pending}Wird verarbeitet …{:else if dirty}Nicht gespeichert{:else}<HeaderIcon
      size="sm"
      name="check"
    />Gespeichert{/if}, {target ? `${words} von ca. ${target} Wörtern` : `${words} Wörter`}</span
>
<Button
  variant="primary"
  size="small"
  hidden={!dirty && !autosaving}
  disabled={autosaving || pending}
  onclick={() => onsave()}><HeaderIcon name="save" />Speichern</Button
>
{#if current.kind !== "text"}<Button variant="ink" disabled={pending} onclick={() => act(() => ondownload("pdf"))}
    ><FileDown class="lucide" aria-hidden="true" />PDF herunterladen</Button
  >{/if}
<ActionMenu
  class="document-more"
  label="Weitere Dokumentaktionen"
  title="Weitere Dokumentaktionen"
  iconOnly
  triggerClass="icon-btn"
  bind:this={moreMenu}
  ><div class="document-menu">
    {#if current.kind === "letter" && data.canGenerate && text.trim()}<button
        class="document-menu-action"
        type="button"
        disabled={pending || autosaving}
        onclick={() => act(() => oncommand("rewrite"))}
        ><NotebookPen class="lucide icon-md" aria-hidden="true" />Mit KI umschreiben</button
      >{/if}
    <button class="document-menu-action" type="button" onclick={() => act(onrename)}>Umbenennen</button>
    <button
      class="document-menu-action"
      type="button"
      disabled={pending || full}
      title={full ? `Höchstens ${data.limits.documents} Dokumente pro Stelle` : undefined}
      onclick={() => act(() => oncommand("create", { kind: current.kind, copy_of: current.id }))}>Duplizieren</button
    >
    <button
      class="document-menu-action"
      type="button"
      disabled={pending || !text.trim() || templatesFull}
      title={!text.trim()
        ? "Erst Text schreiben"
        : templatesFull
          ? `Höchstens ${data.limits.templates} Vorlagen – lösche zuerst eine unter „+ Dokument“`
          : "Der Text steht dann unter „+ Dokument“ für andere Bewerbungen bereit"}
      onclick={() => act(onsavetemplate)}>Als Vorlage speichern</button
    >
    <button class="document-menu-action" type="button" disabled={pending} onclick={() => act(() => ondownload("docx"))}
      ><FileDown class="lucide icon-md" aria-hidden="true" />Als Word herunterladen</button
    >
    <a
      class="document-menu-action"
      href={mail}
      title="Öffnet dein Mailprogramm. Das PDF hängst du selbst an."
      onclick={() => moreMenu?.close()}>Als E-Mail öffnen</a
    >
    <button
      class="document-menu-action danger"
      type="button"
      disabled={pending}
      onclick={() =>
        act(() => {
          if (window.confirm(`„${current.label}“ löschen? Das lässt sich nicht rückgängig machen.`))
            void oncommand("delete");
        })}>Dokument löschen</button
    >
  </div></ActionMenu
>

<style>
  .doc-status {
    display: inline-flex;
    align-items: center;
    margin-left: auto;
    gap: var(--space-1);
    white-space: nowrap;
  }
  .doc-status.dirty {
    color: var(--ink);
  }
  .document-menu {
    display: grid;
    width: min(280px, calc(100vw - 2 * var(--space-6)));
  }
  .document-menu-action {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: var(--control-small);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-tab);
    color: var(--ink);
    font-size: var(--text-small);
    text-align: left;
    text-decoration: none;
  }
  .document-menu-action:hover:not(:disabled) {
    background: var(--surface);
  }
  .document-menu-action:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .document-menu-action.danger {
    color: var(--danger);
  }
  .document-menu-action :global(svg.lucide) {
    flex: none;
  }
  :global(.document-more > summary.icon-btn) {
    width: var(--control-small);
    height: var(--control-small);
    border: 0;
    border-radius: var(--radius-pill);
  }
  @media (max-width: 760px) {
    .doc-status {
      margin-left: 0;
    }
    :global(.document-more > summary.icon-btn) {
      width: var(--control);
      min-height: var(--control);
    }
  }
</style>
