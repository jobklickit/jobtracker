<script lang="ts">
  /* The edit panel ("sheet"): every edit of an existing thing opens here (tasks, notes, contacts, interview items,
     search agents, job details, the ad text, profile records, the weekly goal); quick-add rows and whole-page forms
     stay inline. A native modal <dialog>, a drawer on the right
     on desktop and a bottom sheet on phones. Header (context line, heading, ×), the fields (the `children` snippet,
     laid out with .sheet-field / .sheet-group / .sheet-hint / .sheet-check), footer Löschen · Abbrechen · Speichern.
     The parent owns the data: `open` shows it, `onsave` runs on Speichern (or Enter in a field), `ondelete` on
     Löschen; Esc, the backdrop, × and Abbrechen call `onclose` (discarding). While `busy`, it can't be closed.
     Start's review sheets name their confirm (`saveLabel`) and put a tag (the KI pill) above the heading (`badge`). */
  import { tick, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import HeaderIcon from "./HeaderIcon.svelte";
  import StatusMessage from "./StatusMessage.svelte";

  let {
    open,
    heading,
    id,
    context = "",
    busy = false,
    error = "",
    canSave = true,
    saveLabel = "Speichern",
    badge,
    onsave,
    ondelete,
    onclose,
    children,
  }: {
    open: boolean;
    heading: string;
    id?: string; // the form's id, e.g. for tests and links
    context?: string;
    busy?: boolean;
    error?: string;
    canSave?: boolean;
    saveLabel?: string;
    badge?: Snippet;
    onsave: () => void;
    ondelete?: () => void;
    onclose: () => void;
    children: Snippet;
  } = $props();

  const uid = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let body = $state<HTMLDivElement>();
  let pressedBackdrop = false;

  $effect(() => {
    const node = dialog;
    if (!node) return;
    if (open && !node.open) {
      node.showModal?.();
      if (!node.open) node.setAttribute("open", ""); // test DOMs without showModal
      // showModal focuses the first control (×); the first field is where editing starts.
      void tick().then(() =>
        body
          ?.querySelector<HTMLElement>(
            "[data-autofocus], input:not(:disabled), textarea:not(:disabled), select:not(:disabled)",
          )
          ?.focus(),
      );
    } else if (!open && node.open) node.close();
  });

  function dismiss() {
    if (!busy) onclose();
  }
</script>

<dialog
  bind:this={dialog}
  class="edit-sheet"
  aria-labelledby="{uid}-title"
  oncancel={(event) => {
    event.preventDefault(); // Esc: the parent decides (open stays its state)
    dismiss();
  }}
  onclose={() => {
    if (open) dismiss();
  }}
  onpointerdown={(event) => (pressedBackdrop = event.target === dialog)}
  onclick={(event) => {
    // Only a click that started and ended on the backdrop: a drag out of a text field keeps the draft.
    if (pressedBackdrop && event.target === dialog) dismiss();
    pressedBackdrop = false;
  }}
>
  {#if open}<form
      {id}
      class="sheet-frame"
      aria-busy={busy}
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        if (!busy && canSave) onsave();
      }}
    >
      <header class="sheet-head l-row">
        <span class="sheet-grip" aria-hidden="true"></span>
        <div class="sheet-titles">
          {#if badge}{@render badge()}{/if}
          {#if context}<p class="sheet-context">{context}</p>{/if}
          <h2 id="{uid}-title">{heading}</h2>
        </div>
        <button type="button" class="sheet-close" aria-label="Schließen" disabled={busy} onclick={dismiss}
          ><HeaderIcon size="lg" name="x" /></button
        >
      </header>
      <div class="sheet-body" bind:this={body}>
        {@render children()}
        {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
      </div>
      <footer class="sheet-foot l-row">
        {#if ondelete}<button type="button" class="sheet-delete" disabled={busy} onclick={ondelete}>Löschen</button
          >{/if}
        <span class="sheet-spacer"></span>
        <Button disabled={busy} onclick={dismiss}>Abbrechen</Button>
        <Button variant="primary" type="submit" {busy} disabled={!canSave}>{saveLabel}</Button>
      </footer>
    </form>{/if}
</dialog>

<style>
  /* Desktop: a 440px drawer on the right, full height. */
  .edit-sheet {
    position: fixed;
    inset: 0 0 0 auto;
    width: 440px;
    max-width: 100%;
    height: 100dvh;
    max-height: 100dvh;
    margin: 0;
    padding: 0;
    border: 0;
    background: var(--paper);
    color: var(--ink);
    box-shadow: -12px 0 40px rgb(0 0 0 / 0.15);
    overflow: hidden;
  }
  .edit-sheet[open] {
    display: flex;
  }
  .edit-sheet::backdrop {
    background: rgb(17 17 17 / 0.35);
  }
  .sheet-frame {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    margin: 0;
  }
  .sheet-head {
    margin: 0; /* app.css gives every <header> a page margin */
    padding: var(--space-5);
    border-bottom: 1px solid var(--line-soft);
  }
  .sheet-grip {
    display: none;
    position: absolute;
    top: var(--space-2);
    left: 50%;
    width: 40px;
    height: 5px;
    border-radius: var(--radius-pill);
    background: var(--hollow);
    transform: translateX(-50%);
  }
  .sheet-titles {
    flex: 1;
    min-width: 0;
  }
  .sheet-context {
    overflow: hidden;
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sheet-titles h2 {
    margin-top: var(--space-half);
  }
  .sheet-close {
    display: grid;
    flex: none;
    place-items: center;
    width: var(--control-small);
    height: var(--control-small);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
    color: var(--ink);
  }
  .sheet-close:hover:not(:disabled) {
    border-color: var(--edge);
  }
  .sheet-close:focus-visible,
  .sheet-delete:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .sheet-body {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-5);
    min-height: 0;
    padding: var(--space-5);
    overflow-y: auto;
  }
  .sheet-foot {
    padding: var(--space-4) var(--space-5);
    border-top: 1px solid var(--line-soft);
    background: var(--paper);
  }
  .sheet-spacer {
    flex: 1;
  }
  .sheet-delete {
    min-height: var(--control);
    padding: 0 var(--space-1);
    color: var(--danger);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .sheet-delete:hover:not(:disabled) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .sheet-delete:disabled {
    opacity: 0.5;
  }

  /* The fields, rendered by the parent's snippet. A visible label above each field (not the floating .field). */
  .edit-sheet :global(.sheet-field) {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    margin: 0;
    color: var(--grey);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .edit-sheet :global(.sheet-field :is(input, textarea, select)) {
    width: 100%;
    color: var(--ink);
    font-weight: 400;
  }
  .edit-sheet :global(.sheet-field textarea) {
    resize: vertical;
    line-height: 1.5;
  }
  .edit-sheet :global(.sheet-group) {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .edit-sheet :global(.sheet-legend) {
    padding: 0;
    color: var(--grey);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .edit-sheet :global(.sheet-hint) {
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 400;
  }
  .edit-sheet :global(.sheet-check) {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 400;
  }

  /* Phones: a bottom sheet with a grip, as tall as its content (at most 90% of the screen). */
  @media (max-width: 760px) {
    .edit-sheet {
      inset: auto 0 0 0;
      width: 100%;
      height: auto;
      max-height: 90dvh;
      border-radius: var(--radius-lg) var(--radius-lg) 0 0;
      box-shadow: 0 -12px 40px rgb(0 0 0 / 0.15);
    }
    .sheet-grip {
      display: block;
    }
    .sheet-head {
      padding-top: var(--space-6);
    }
    .sheet-foot {
      padding-bottom: max(var(--space-4), env(safe-area-inset-bottom));
    }
  }
</style>
