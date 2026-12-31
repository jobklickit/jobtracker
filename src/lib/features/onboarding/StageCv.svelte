<script lang="ts">
  /* Step 2: the CV upload ("cv") and, once read, what was recognised with the review form ("review"). The upload is
     a form posting to ?/cv (the page's buttons submit it with their action); reading runs in the background and the
     page follows it through live updates. The review is its own form beside it (forms can't nest). */
  import type { SubmitFunction } from "$app/forms";
  import { enhance } from "$app/forms";
  import type { Snippet } from "svelte";
  import type { OnboardingData } from "#lib/server/features/onboarding/page.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import OnboardingReview from "./OnboardingReview.svelte";

  let {
    data,
    pending,
    file = $bindable(),
    editOpen = $bindable(),
    errors,
    status,
    submit,
    review,
  }: {
    data: OnboardingData;
    pending: boolean;
    file: File | null;
    editOpen: boolean;
    errors: Record<string, string[]>;
    status: Snippet;
    submit: SubmitFunction;
    /** The review form's state and handlers (the page owns them: its "Weiter" submits that form). */
    review: Omit<import("svelte").ComponentProps<typeof OnboardingReview>, "review">;
  } = $props();

  let upload = $state<HTMLInputElement>();
  let dragging = $state(false);
  const read = $derived(data.cv.read);
  const reading = $derived(read?.state === "pending" && read.mode === "draft");
  // "Erkannt" (design): the CV read's degree, latest job and skills, one per line.
  const found = $derived.by(() => {
    const summary = data.review?.summary;
    if (!summary) return [];
    return [
      summary.education[0] || "",
      summary.experience[0] ? `Zuletzt ${summary.experience[0]}` : "",
      summary.skills.length ? `${summary.skills.length} Skills, u. a. ${summary.skills.slice(0, 3).join(", ")}` : "",
    ].filter(Boolean);
  });

  function pick(files: FileList | null | undefined) {
    const next = files?.[0];
    if (!next || !upload) return;
    // Dropped files go into the input, so the form sends them.
    if (upload.files !== files) upload.files = files!;
    file = next;
  }

  function discard() {
    if (upload) upload.value = "";
    file = null;
  }
</script>

<form
  id="onboarding-cv-form"
  class="fields l-stack"
  method="post"
  action="?/cv"
  enctype="multipart/form-data"
  use:enhance={submit}
>
  {@render status()}
  <input
    id="onboarding-cv"
    hidden
    bind:this={upload}
    type="file"
    name="cv"
    accept={data.cv.accept}
    aria-label="Lebenslauf-Datei"
    onchange={(event) => pick(event.currentTarget.files)}
  />
  {#if data.cv.name || file}<div class="file callout l-row">
      <span class="file-type" aria-hidden="true">{(file?.name || data.cv.name).split(".").pop()?.toUpperCase()}</span
      ><span class="file-name"
        >{#if file}<strong>{file.name}</strong><span class="text-meta">Noch nicht hochgeladen</span>{:else}<a
            href={data.cv.url}>{data.cv.name}</a
          ><span class="text-meta">{reading ? "Wird eingelesen …" : data.cv.ready ? "Eingelesen" : "Gespeichert"}</span
          >{/if}</span
      ><Button
        variant="quiet"
        size="small"
        disabled={pending}
        onclick={() => {
          if (file) discard();
          else upload?.click();
        }}>{file ? "Verwerfen" : "Ersetzen"}</Button
      >{#if !file}<button
          type="submit"
          name="action"
          value="delete"
          class="btn-remove"
          aria-label="Lebenslauf löschen"
          title="Löschen"
          disabled={pending}><HeaderIcon name="trash-2" /></button
        >{/if}
    </div>{:else}<button
      type="button"
      class="drop"
      class:dragging
      onclick={() => upload?.click()}
      ondragover={(event) => {
        event.preventDefault();
        dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={(event) => {
        event.preventDefault();
        dragging = false;
        pick(event.dataTransfer?.files);
      }}><strong>Datei hierher ziehen oder auswählen</strong><span class="text-meta">{data.cv.help}</span></button
    >{/if}
  <FieldErrors messages={errors.cv ?? []} />
  {#if reading && !file}<p class="reading text-meta" role="status">
      <span class="spinner" aria-hidden="true"></span>Dein Lebenslauf wird eingelesen. Das dauert meist unter einer
      Minute.
    </p>{:else if read?.state === "failed" && read.mode === "draft" && !file}<StatusMessage
      >{read.message}</StatusMessage
    >{/if}
</form>
{#if data.stage === "review" && data.review}
  {#if found.length}<div class="found callout lime">
      {#if data.cv.name}<AiTag />{/if}
      <strong>Erkannt</strong>
      {#each found as line}<span>{line}</span>{/each}
    </div>{/if}
  <details class="edit" bind:open={editOpen} oninvalidcapture={() => (editOpen = true)}>
    <summary>Angaben bearbeiten<HeaderIcon size="md" name="chevron-down" /></summary>
    <OnboardingReview review={data.review} {...review} />
  </details>
{:else if data.cv.name && !data.cv.ready && !file && !read}<p class="text-meta">
    Dein Lebenslauf ist gespeichert, aber noch nicht eingelesen.
  </p>{/if}
{#if !data.canUseAi}<p class="text-meta" role="status">
    Zum automatischen Einlesen brauchst du KI-Zugang: <a href="/settings#ai-own">eigenen Schlüssel einrichten</a>.
    Hochladen und speichern geht trotzdem.
  </p>{:else if data.stage === "cv"}<p class="text-meta">
    Beim Einlesen geht der Text an deinen eingerichteten KI-Anbieter.
  </p>{/if}

<style>
  /* .fields repeats in StageQuestion: small, and each screen stays self-contained. */
  .fields {
    gap: var(--space-6);
  }
  .fields > :global(.status-message) {
    margin: 0;
  }
  .drop {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-12) var(--space-6);
    border: 2px dashed var(--hollow);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: inherit;
    font: inherit;
    font-size: var(--text-body);
    text-align: center;
    cursor: pointer;
  }
  .drop strong {
    font-weight: 600;
  }
  .drop.dragging,
  .drop:hover {
    background: var(--marker-soft);
  }
  .file {
    padding: var(--space-4);
  }
  .file-type {
    display: grid;
    flex: none;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-item);
    background: var(--fill);
    color: var(--on-fill);
    font-size: var(--text-caption);
    font-weight: 700;
  }
  .file-name {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
    font-weight: 600;
  }
  .file-name a {
    color: var(--ink);
    text-decoration: none;
  }
  .btn-remove {
    display: inline-grid;
    place-items: center;
    width: var(--control);
    height: var(--control);
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--grey);
    cursor: pointer;
  }
  .btn-remove:hover {
    background: var(--hover);
    color: var(--danger);
  }
  .reading {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
  }
  .spinner {
    width: 14px;
    height: 14px;
    flex: none;
    border: 2px solid var(--line);
    border-top-color: var(--ink);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
    }
  }
  .found {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-4);
    font-size: var(--text-small);
    line-height: 1.5;
  }
  .found strong {
    margin-bottom: var(--space-1);
    font-weight: 600;
  }
  .found > :global(.ai-tag) {
    position: absolute;
    top: var(--space-4);
    right: var(--space-4);
  }
  .edit > summary {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--control);
    font-weight: 600;
    list-style: none;
  }
  .edit > summary::-webkit-details-marker {
    display: none;
  }
  .edit > summary :global(svg.lucide) {
    transition: transform 0.2s;
  }
  .edit[open] > summary :global(svg.lucide) {
    transition: transform 0.2s;
    transform: rotate(180deg);
  }
</style>
