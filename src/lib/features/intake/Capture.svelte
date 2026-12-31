<script lang="ts">
  /* Stelle hinzufügen (old routes/(app)/jobs/new/Capture.svelte): four ways in, one tab each (`?step=` keeps the
     tab: link, text, form = von Hand, file = Mehrere aus Datei), the extension and the address-bar tip beside them. One draft for all tabs;
     each tab's form posts only its own fields, so a draft in another tab never ends up in the saved job. Saving
     leads to the job page (the server flashes "Bewerbung angelegt"); "Übernehmen" loads the listing to check. */
  import { untrack } from "svelte";
  import { applyAction, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import SegmentedTabs from "../../ui/SegmentedTabs.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { EXTENSION_URL } from "../../copy/links.ts";
  import type { CaptureStep } from "../../schemas/intake.ts";
  import {
    CaptureDraft,
    FALLBACK,
    NOTHING_FOUND,
    PREVIEW_FALLBACK,
    type CaptureResult,
    type FieldErrors,
    type Preview,
  } from "./draft.svelte.ts";
  import FileStep from "./FileStep.svelte";
  import FormStep from "./FormStep.svelte";
  import LinkStep from "./LinkStep.svelte";
  import TextStep from "./TextStep.svelte";
  import "./capture.css";

  let {
    url,
    step,
    shortcut,
    form,
    onstep,
  }: {
    /** `?url=` */
    url: string;
    step: CaptureStep;
    /** Came through the address-bar shortcut: a link-only save is recorded as such. */
    shortcut: boolean;
    /** The page's last action result (without JavaScript the page renders it). */
    form: CaptureResult;
    onstep: (step: CaptureStep) => void;
  } = $props();

  const TABS: { key: CaptureStep; label: string }[] = [
    { key: "link", label: "Link" },
    { key: "text", label: "Text einfügen" },
    { key: "form", label: "Von Hand" },
    { key: "file", label: "Mehrere aus Datei" },
  ];

  // A new `?url=` (or a server answer without JavaScript) starts a new draft; a tab change keeps it.
  const draft = $derived(
    new CaptureDraft(
      url,
      untrack(() => step),
      form,
    ),
  );

  function choose(next: CaptureStep) {
    draft.clearErrors();
    onstep(next);
  }

  const save: SubmitFunction = ({ cancel }) => {
    if (!draft.start("Bewerbung wird gespeichert …")) {
      cancel();
      return;
    }
    return async ({ result }) => {
      // On success the job page opens; the form stays busy until then.
      if (result.type === "redirect") return applyAction(result);
      draft.pending = false;
      if (result.type === "failure") draft.errors = (result.data?.errors as FieldErrors | undefined) ?? {};
      else draft.error = FALLBACK;
    };
  };

  // The file stays chosen after a refusal: the form is not reset (no `update`).
  const upload: SubmitFunction = ({ cancel }) => {
    if (!draft.start("Datei wird ausgewertet …")) {
      cancel();
      return;
    }
    draft.importNote = "";
    return async ({ result }) => {
      // Found jobs: Start opens with the counts; the form stays busy until then.
      if (result.type === "redirect") return applyAction(result);
      draft.pending = false;
      if (result.type === "success") draft.importNote = NOTHING_FOUND;
      else if (result.type === "failure") draft.errors = (result.data?.errors as FieldErrors | undefined) ?? {};
      else draft.error = FALLBACK;
    };
  };

  const preview: SubmitFunction = ({ cancel }) => {
    if (draft.pending) {
      cancel();
      return;
    }
    // Übernehmen stays active; an empty field is answered here instead of a greyed-out button.
    if (!draft.url.trim()) {
      cancel();
      draft.errors = { url: ["Füge zuerst den Link zur Anzeige ein."] };
      document.getElementById("capture-url")?.focus();
      return;
    }
    draft.start("Anzeige wird geladen …");
    draft.forgetPreview();
    return async ({ result }) => {
      draft.pending = false;
      if (result.type === "success") {
        const answer = result.data as { url: string; preview: Preview };
        draft.applyPreview(answer.url, answer.preview);
      } else {
        const errors = result.type === "failure" ? (result.data?.errors as FieldErrors | undefined) : undefined;
        draft.previewFailure = errors?.url?.join(" ") || PREVIEW_FALLBACK;
      }
    };
  };
</script>

<div class="capture">
  <SegmentedTabs
    items={TABS}
    current={step}
    label="Art der Erfassung"
    idPrefix="art"
    onchange={(key) => choose(key as CaptureStep)}
  />

  <div class="columns">
    <div
      class="panel l-stack"
      role="tabpanel"
      id="art-{step}"
      aria-labelledby="art-tab-{step}"
      aria-busy={draft.pending}
    >
      {#if draft.error}<StatusMessage kind="error">{draft.error}</StatusMessage>{/if}
      {#if draft.pending}<p class="helptext" role="status">{draft.busy}</p>{/if}
      {#each draft.errors.__all__ ?? [] as message, index (index)}<StatusMessage kind="error">{message}</StatusMessage
        >{/each}

      {#if step === "link"}
        <LinkStep {draft} {shortcut} {save} {preview} onstep={choose} />
      {:else if step === "text"}
        <TextStep {draft} {shortcut} {save} />
      {:else if step === "form"}
        <FormStep {draft} {shortcut} {save} />
      {:else}
        <FileStep {draft} {upload} />
      {/if}
    </div>

    <aside class="side l-stack">
      <section class="box on-fill extension ink-card">
        <span class="eyebrow">Am schnellsten</span>
        <h2 class="title-card">Rechtsklick auf die Anzeige</h2>
        <p>Mit der Browser-Erweiterung speicherst du von jeder Stellenseite, auch StepStone und Indeed.</p>
        <Button variant="lime" href={EXTENSION_URL} target="_blank" rel="noopener"
          ><HeaderIcon name="puzzle" />Erweiterung installieren</Button
        >
      </section>
      <section class="box paper-card">
        <h2 class="title-small">Tipp</h2>
        <p class="hint text-meta">
          Setz <strong>app.jobklick.it/</strong> vor einen Link in der Adresszeile. Dann öffnet sich diese Seite direkt mit
          dem Link.
        </p>
      </section>
    </aside>
  </div>
</div>
