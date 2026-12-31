<script lang="ts">
  /* The documents as tabs plus "Lebenslauf", and "+ Dokument" to create one.
     Shared by the letter editor and the Lebenslauf tab. A create closes the menu once it is done. */
  import NotebookPen from "@lucide/svelte/icons/notebook-pen";
  import CircleQuestionMark from "@lucide/svelte/icons/circle-question-mark";
  import type { DocumentsData, JobDocument } from "#lib/server/features/documents/queries.ts";
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { KIND_HINTS, KIND_LABELS, STARTER_HINTS } from "../../copy/documents.ts";
  import type { Extras } from "./editor.svelte.ts";

  let {
    data,
    documents,
    selected,
    cvOpen,
    pending,
    onchoose,
    onopencv,
    oncommand,
  }: {
    data: DocumentsData;
    documents: JobDocument[];
    selected: number | null;
    cvOpen: boolean;
    pending: boolean;
    onchoose: (id: number) => void;
    onopencv: () => void;
    oncommand: (op: string, extras?: Extras) => Promise<boolean>;
  } = $props();

  let addMenu = $state<{ close(restoreFocus?: boolean): void }>();
  const full = $derived(documents.length >= data.limits.documents);

  async function create(extras: Extras) {
    if (await oncommand("create", extras)) addMenu?.close();
  }
</script>

<div class="doc-tabs-row l-cluster-center">
  <nav class="doc-tabs l-cluster" aria-label="Dokumente">
    {#each documents as document (document.id)}<button
        class="doc-tab document-tab"
        type="button"
        aria-current={!cvOpen && document.id === selected ? "page" : undefined}
        title={document.label === KIND_LABELS[document.kind]
          ? undefined
          : `${KIND_LABELS[document.kind]}: ${document.label}`}
        disabled={pending}
        onclick={() => onchoose(document.id)}>{document.label}</button
      >{/each}
    <button
      class="doc-tab cv-tab"
      type="button"
      aria-current={cvOpen ? "page" : undefined}
      disabled={pending}
      onclick={() => onopencv()}>Lebenslauf</button
    >
  </nav>
  <ActionMenu label="Dokument" icon="plus" align="start" triggerClass="doc-tab doc-add" bind:this={addMenu}
    ><div class="doc-menu">
      <p class="doc-menu-title">Was möchtest du schreiben?</p>
      {#each ["letter", "formal", "text"] as kind (kind)}<button
          type="button"
          disabled={pending || full}
          title={KIND_HINTS[kind]}
          onclick={() => void create({ kind })}
          >{#if kind === "letter"}<NotebookPen class="lucide" aria-hidden="true" />{:else}<HeaderIcon
              name={kind === "formal" ? "file-text" : "mail"}
            />{/if}<span class="doc-menu-copy" data-hint={KIND_HINTS[kind]}>{KIND_LABELS[kind]}</span></button
        >{/each}
      {#if data.savedTemplates.length}<p class="doc-menu-title">Aus Vorlage</p>
        {#each data.savedTemplates as template (template.id)}<div class="doc-menu-template">
            <button
              type="button"
              disabled={pending || full}
              onclick={() => void create({ kind: template.kind, template: template.id })}
              ><HeaderIcon name="file-text" /><span class="doc-menu-copy" data-hint={template.preview}
                >{template.name}</span
              ></button
            ><button
              type="button"
              class="doc-menu-remove"
              aria-label="Vorlage „{template.name}“ löschen"
              title="Vorlage löschen"
              disabled={pending}
              onclick={() => {
                if (window.confirm(`Vorlage „${template.name}“ löschen?`))
                  void oncommand("deleteTemplate", { template: template.id });
              }}><HeaderIcon name="x" /></button
            >
          </div>{/each}{/if}
      {#if data.starters.length}<p class="doc-menu-title">Oder mit Vorlage</p>{/if}
      {#each data.starters as starter (starter.key)}<button
          type="button"
          disabled={pending || full}
          title={STARTER_HINTS[starter.key] || undefined}
          onclick={() => void create({ kind: "text", starter: starter.key })}
          >{#if starter.key === "followup"}<HeaderIcon
              name="clock"
            />{:else if starter.key === "question"}<CircleQuestionMark
              class="lucide"
              aria-hidden="true"
            />{:else}<HeaderIcon name="mail" />{/if}<span
            class="doc-menu-copy"
            data-hint={STARTER_HINTS[starter.key] || ""}>{starter.subject}</span
          ></button
        >{/each}
    </div></ActionMenu
  >
</div>

<style>
  /* Documents as a segmented track (design Editor): the current one a paper pill, "+ Dokument" grey at the end. */
  .doc-tabs-row {
    gap: var(--space-1);
    max-width: 100%;
    min-width: 0;
    padding: var(--space-1);
    border-radius: var(--radius-pill);
    background: var(--hover);
  }
  .doc-tabs {
    gap: var(--space-1);
    min-width: 0;
  }
  .doc-tabs-row :global(.doc-tab) {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    max-width: 280px;
    min-height: var(--control-compact);
    padding: 0 var(--space-4);
    overflow: hidden;
    border-radius: var(--radius-pill);
    color: var(--ink-soft);
    font-size: var(--text-small);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
    list-style: none;
  }
  .doc-tabs-row :global(.doc-tab::-webkit-details-marker) {
    display: none;
  }
  .doc-tabs-row :global(.doc-tab:hover) {
    background: var(--chip);
  }
  .doc-tabs-row :global(.doc-tab[aria-current]) {
    color: var(--ink);
    background: var(--paper);
    box-shadow: 0 1px 3px rgb(12 13 11 / 0.1);
  }
  .doc-tabs-row :global(.doc-tab:disabled) {
    cursor: wait;
  }
  .doc-tabs-row :global(.doc-add) {
    color: var(--grey);
    cursor: pointer;
  }
  .doc-tabs-row :global(.doc-add svg.lucide) {
    width: var(--icon-md);
    height: var(--icon-md);
    margin: 0;
  }

  /* "Dokument" menu: a choice of kind, then the saved templates and the starters. */
  .doc-menu {
    display: grid;
    gap: var(--space-half);
    width: min(300px, calc(100vw - 2 * var(--space-6)));
  }
  .doc-menu-title {
    margin: var(--space-2) var(--space-3) var(--space-1);
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  .doc-menu button {
    display: flex;
    align-items: start;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-tab);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-align: left;
  }
  .doc-menu button:hover:not(:disabled) {
    background: var(--surface);
  }
  .doc-menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .doc-menu button :global(svg.lucide) {
    flex: none;
    width: var(--icon);
    height: var(--icon);
    margin: var(--space-half) 0 0;
    color: var(--ink);
  }
  /* The description is generated content so the button's accessible name stays the title. */
  .doc-menu-copy[data-hint]:not([data-hint=""])::after {
    content: attr(data-hint);
    display: block;
    color: var(--grey);
    font-size: var(--text-meta);
    font-weight: 400;
  }
  .doc-menu-template {
    display: flex;
    align-items: flex-start;
    gap: var(--space-1);
  }
  .doc-menu-template > button:first-child {
    flex: 1;
    min-width: 0;
  }
  .doc-menu-template .doc-menu-copy {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* Two lines of the saved text are enough to recognise it. */
  .doc-menu-template .doc-menu-copy::after {
    max-height: calc(2 * 1.4em);
    overflow: hidden;
    line-height: 1.4;
  }
  .doc-menu .doc-menu-remove {
    flex: none;
    align-items: center;
    justify-content: center;
    width: var(--control-small);
    height: var(--control-small);
    padding: 0;
    color: var(--grey);
    font-weight: 400;
  }
  .doc-menu .doc-menu-remove:hover:not(:disabled) {
    color: var(--danger);
  }

  @media (max-width: 760px) {
    .doc-tabs-row :global(.doc-tab) {
      min-height: var(--control);
    }
    /* The panel hangs from the whole row, so it fits wherever "+ Dokument" wraps to. */
    .doc-tabs-row {
      position: relative;
      border-radius: var(--radius-lg);
    }
    .doc-tabs-row :global(.action-menu) {
      position: static;
    }
    .doc-tabs-row :global(.action-menu > .action-menu-panel) {
      inset-inline-start: 0;
      inset-inline-end: auto;
    }
  }
</style>
