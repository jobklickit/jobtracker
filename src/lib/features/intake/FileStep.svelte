<script lang="ts">
  /* Tab "Mehrere aus Datei": one file with many jobs (a link list, a CSV, a JSON
     export, notes, ads as PDF/Word), dropped on the zone or chosen. "Importieren" posts it (`?/file`); when the
     file named jobs, Start opens with the counts, else the tab says nothing was found. A refused file stays chosen.
     Without JavaScript the zone's chosen file still shows "Importieren" (CSS reads the input's validity). */
  import { enhance, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { JOB_FILE_ACCEPT, JOB_FILE_HELP } from "../../schemas/intake.ts";
  import type { CaptureDraft } from "./draft.svelte.ts";

  let { draft, upload }: { draft: CaptureDraft; upload: SubmitFunction } = $props();

  let chosen = $state("");
  // An empty template in the columns the hint names.
  const TEMPLATE = `data:text/csv;charset=utf-8,${encodeURIComponent("Link,Stelle,Firma,Ort,Status\n")}`;
</script>

<form
  class="file-form l-stack"
  method="post"
  action="?/file&step=file"
  enctype="multipart/form-data"
  aria-busy={draft.pending}
  use:enhance={upload}
>
  <label class="drop" class:chosen>
    <span class="drop-icon" aria-hidden="true"><HeaderIcon name="upload" size="xl" /></span>
    <span class="drop-title title-small">{chosen || "Datei hierher ziehen oder auswählen"}</span>
    <span class="hint text-meta">Eine Zeile pro Stelle: Link, Stelle, Firma, Ort, Status. {JOB_FILE_HELP}</span>
    <input
      id="capture-file"
      name="file"
      type="file"
      required
      accept={JOB_FILE_ACCEPT}
      disabled={draft.pending}
      aria-invalid={Boolean(draft.errors.file)}
      onchange={(event) => {
        chosen = event.currentTarget.files?.[0]?.name ?? "";
        draft.importNote = "";
      }}
    />
  </label>
  <a class="template" href={TEMPLATE} download="jobklick-vorlage.csv">Vorlage herunterladen</a>
  <FieldErrors messages={draft.errors.file} />
  {#if draft.importNote}<StatusMessage>{draft.importNote}</StatusMessage>{/if}
  <div class="file-go l-stack">
    <p class="hint text-meta">
      Eine reine Linkliste braucht keine KI. Alles andere liest die KI aus, das dauert bis zu einer Minute.
    </p>
    <div class="row-actions l-cluster-center">
      <Button variant="ink" ai type="submit" disabled={draft.pending}>Importieren</Button>
    </div>
  </div>
</form>

<style>
  .file-form {
    gap: var(--space-4);
  }
  .drop {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    padding: var(--space-12) var(--space-6);
    border: 2px dashed var(--hollow);
    border-radius: var(--radius-lg);
    background: var(--paper);
    text-align: center;
    cursor: pointer;
  }
  .drop:hover,
  .drop.chosen {
    border-color: var(--hollow-strong);
  }
  .drop:focus-within {
    outline: 3px solid var(--ink);
    outline-offset: 2px;
  }
  .drop-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 52px;
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .drop-title {
    overflow-wrap: anywhere;
  }
  /* The input covers the zone, so a file dropped anywhere on it lands in the input. */
  .drop input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .template {
    align-self: center;
    margin-top: calc(-1 * var(--space-2));
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-underline-offset: 3px;
  }
  /* "Importieren" once a file is chosen (old: only then rendered); CSS, so it works without JavaScript too. */
  .file-form:has(#capture-file:invalid) .file-go {
    display: none;
  }
</style>
