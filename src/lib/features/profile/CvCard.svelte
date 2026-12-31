<script lang="ts">
  /* Lebenslauf (old routes/(app)/profile/CvCard.svelte): the stored file, a new upload, delete and the AI's "Neu
     auslesen". The operations are the CV feature's actions on this page (`cvUpload`, `cvDelete`, `cvImport`). */
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { CV_ACCEPT, CV_HELP } from "../../schemas/cv.ts";
  import type { CvRead } from "../../server/db/schema/index.ts";
  import type { ProfileForm } from "./profile-form.svelte.ts";
  import { RunWatch } from "./run-watch.svelte.ts";

  let {
    cv,
    canUseAi,
    form,
  }: { cv: { name: string; updated: string; read: CvRead | null }; canUseAi: boolean; form: ProfileForm } = $props();

  // "Neu auslesen" runs as a task (cv-read.ts): busy until its read of this file ends.
  const reading = new RunWatch(() =>
    cv.read
      ? { status: cv.read.state, message: cv.read.message, at: cv.read.at }
      : { status: "idle", message: "", at: "" },
  );

  let input = $state<HTMLInputElement>();
  const errors = $derived([...(form.errors.cv ?? []), ...(form.errors.__all__ ?? []), reading.error].filter(Boolean));
  /** "2026-12-03" → "03.12." */
  const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;

  async function choose(file: File) {
    if (form.pending) return;
    await form.send("cvUpload", { cv: file });
    // Cleared so picking the same file again still fires change.
    if (input) input.value = "";
  }
</script>

<section class="box l-stack paper-card" id="cv" aria-labelledby="cv-title">
  <div class="box-head l-row-between">
    <h2 class="title-card" id="cv-title">Lebenslauf</h2>
    {#if cv.updated}<span class="text-meta">aktualisiert {day(cv.updated)}</span>{/if}
  </div>
  {#if cv.name}<div class="cv-file l-row">
      <span class="file-icon" aria-hidden="true"><HeaderIcon name="file-text" /></span><a
        href="/profile/cv"
        target="_blank"
        rel="noopener">{cv.name}</a
      ><button
        type="button"
        class="btn-remove"
        aria-label="Lebenslauf löschen"
        title="Löschen"
        disabled={form.pending}
        onclick={() => {
          if (window.confirm("Lebenslauf löschen?")) void form.send("cvDelete");
        }}><HeaderIcon name="trash-2" /></button
      >
    </div>{:else}<p class="text-meta">
      Noch kein Lebenslauf. Daraus lassen sich Erfahrung, Ausbildung und Skills auslesen.
    </p>{/if}
  <input
    id="profile-cv"
    hidden
    bind:this={input}
    type="file"
    accept={CV_ACCEPT}
    aria-label="Lebenslauf-Datei"
    onchange={(event) => {
      const file = event.currentTarget.files?.[0];
      if (file) void choose(file);
    }}
  />
  <div class="cv-actions l-cluster">
    <Button size="small" variant={cv.name ? "soft" : "ink"} disabled={form.pending} onclick={() => input?.click()}
      >{cv.name ? "Neue Version hochladen" : "Lebenslauf hochladen"}</Button
    >{#if cv.name && canUseAi}<Button
        variant="quiet"
        size="small"
        busy={reading.busy}
        disabled={form.pending || reading.busy}
        title="Liest Berufserfahrung, Skills und leere Angaben aus. Deine Einträge bleiben, wie sie sind."
        onclick={() => void reading.start(form, "cvImport")}>Neu auslesen<AiTag /></Button
      >{/if}
  </div>
  {#if !cv.name || !canUseAi}<p class="text-meta">
      {CV_HELP}{#if cv.name && !canUseAi}
        Zum Auslesen unter <a href="/settings#ai-own">Einstellungen</a> ein KI-Modell eintragen.{/if}
    </p>{/if}
  {#each errors as message, index (index)}<StatusMessage kind="error">{message}</StatusMessage>{/each}
</section>

<style>
  .file-icon {
    display: grid;
    flex: none;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-item);
    background: var(--surface);
  }
  .file-icon :global(svg.lucide) {
    width: var(--icon);
    height: var(--icon);
    margin: 0;
  }
  .cv-file a {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: var(--text-ui);
    font-weight: 600;
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cv-file a:hover {
    text-decoration: underline;
  }
  .cv-actions :global(.ai-tag) {
    margin-left: var(--space-1);
  }
</style>
