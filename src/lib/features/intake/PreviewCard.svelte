<script lang="ts">
  /* The loaded listing (tab "Link" after "Übernehmen"): title and meta to check, the status it is saved at, an
     optional first note. The listing's text and JSON-LD are saved with the job; "Angaben korrigieren" opens
     "Von Hand" with the fields filled. */
  import { enhance, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { initials } from "../jobs/present.ts";
  import { NOTE_TEXT_MAX } from "../../schemas/notes.ts";
  import type { CaptureStep } from "../../schemas/intake.ts";
  import { jsonField, type CaptureDraft } from "./draft.svelte.ts";

  let {
    draft,
    shortcut,
    save,
    onstep,
  }: { draft: CaptureDraft; shortcut: boolean; save: SubmitFunction; onstep: (step: CaptureStep) => void } = $props();

  const MODES: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "Vor Ort" };
  // The three steps a job is usually saved at (the job page has all of them).
  const STATUSES = [
    { value: "NEW", label: "Gemerkt" },
    { value: "APPLIED", label: "Beworben" },
    { value: "INTERVIEW", label: "Gespräch" },
  ];
  const meta = $derived([draft.company, draft.location, MODES[draft.workMode] ?? ""].filter(Boolean).join(", "));
</script>

<form class="box result paper-card" method="post" action="?/save" use:enhance={save}>
  <input type="hidden" name="url" value={draft.url} />
  <input type="hidden" name="title" value={draft.title} />
  <input type="hidden" name="company" value={draft.company} />
  <input type="hidden" name="location" value={draft.location} />
  <input type="hidden" name="text" value={draft.listing.text} />
  <input type="hidden" name="structured_data" value={jsonField(draft.listing.structuredData)} />
  {#if shortcut}<input type="hidden" name="via" value="shortcut" />{/if}
  <p class="loaded"><HeaderIcon size="sm" name="check" />Anzeige geladen, prüf kurz die Angaben</p>
  <div class="result-head">
    <span class="avatar" aria-hidden="true">{initials(draft)}</span>
    <div class="result-copy">
      <h2 class="result-title">{draft.title || "Stelle ohne Titel"}</h2>
      {#if meta}<p class="result-meta">{meta}</p>{/if}
    </div>
  </div>
  <div class="lbl">
    <span id="capture-status-label">Status</span>
    <div class="segmented-tabs status-choice" role="radiogroup" aria-labelledby="capture-status-label">
      {#each STATUSES as status (status.value)}<label class:checked={draft.status === status.value}
          ><input
            class="sr-only"
            type="radio"
            name="status"
            value={status.value}
            bind:group={draft.status}
            disabled={draft.pending}
          />{status.label}</label
        >{/each}
    </div>
    <FieldErrors messages={draft.errors.status} />
  </div>
  <label class="lbl"
    >Notiz, optional<input
      id="capture-note"
      name="note"
      maxlength={NOTE_TEXT_MAX}
      bind:value={draft.note}
      placeholder="Was willst du dir merken?"
      disabled={draft.pending}
      aria-invalid={Boolean(draft.errors.note)}
    /><FieldErrors messages={draft.errors.note} /></label
  >
  <div class="row-actions l-cluster-center">
    <Button variant="ink" type="submit" disabled={draft.pending}>Bewerbung anlegen</Button><Button
      variant="quiet"
      disabled={draft.pending}
      onclick={() => onstep("form")}>Angaben korrigieren</Button
    >
  </div>
</form>
