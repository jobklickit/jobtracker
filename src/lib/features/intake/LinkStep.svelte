<script lang="ts">
  /* Tab "Link": "Übernehmen" loads the listing to check (`?/preview`), "Nur Link speichern" saves the link alone and
     the listing is fetched in the background. A loaded listing shows as a card to save with a status and a note;
     when it cannot be read, the card offers the other two ways in. */
  import { enhance, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { EXTENSION_URL } from "../../copy/links.ts";
  import { URL_MAX, type CaptureStep } from "../../schemas/intake.ts";
  import type { CaptureDraft } from "./draft.svelte.ts";
  import PreviewCard from "./PreviewCard.svelte";

  let {
    draft,
    shortcut,
    save,
    preview,
    onstep,
  }: {
    draft: CaptureDraft;
    shortcut: boolean;
    save: SubmitFunction;
    preview: SubmitFunction;
    onstep: (step: CaptureStep) => void;
  } = $props();

  // One form, two buttons: Übernehmen previews, "Nur Link speichern" (formaction) saves.
  const submit: SubmitFunction = (input) => (input.action.search.startsWith("?/save") ? save(input) : preview(input));
</script>

<form class="box paper-card" method="post" action="?/preview" use:enhance={submit}>
  <label class="lbl" for="capture-url">Link zur Anzeige</label>
  <div class="link-row">
    <input
      id="capture-url"
      name="url"
      type="url"
      maxlength={URL_MAX}
      bind:value={draft.url}
      placeholder="https://"
      disabled={draft.pending}
      aria-invalid={Boolean(draft.errors.url)}
    />
    <Button variant="ink" type="submit" disabled={draft.pending}>Übernehmen</Button>
  </div>
  <FieldErrors messages={draft.errors.url} />
  <input type="hidden" name="status" value={draft.status} />
  {#if shortcut}<input type="hidden" name="via" value="shortcut" />{/if}
  <p class="hint text-meta">
    „Übernehmen“ lädt die Anzeige zum Prüfen. Mit
    <button class="inline-link" type="submit" formaction="?/save" disabled={draft.pending || !draft.url.trim()}
      >Nur Link speichern</button
    >
    ist die Stelle sofort angelegt, die Anzeige laden wir dann im Hintergrund. StepStone und Indeed blockieren das. Von dort
    speicherst du mit der
    <a href={EXTENSION_URL} target="_blank" rel="noopener">Browser-Erweiterung</a>.
  </p>
</form>

{#if draft.previewFailure}
  <div class="box notice paper-card" role="alert">
    <p>
      <strong>Die Anzeige konnte nicht ausgelesen werden.</strong>
      {draft.previewFailure}
    </p>
    <div class="row-actions l-cluster-center">
      <Button variant="soft" onclick={() => onstep("text")}><HeaderIcon name="file-text" />Text einfügen</Button><Button
        variant="soft"
        onclick={() => onstep("form")}><HeaderIcon name="pencil" />Von Hand eintragen</Button
      >
    </div>
  </div>
{/if}

{#if draft.loaded}<PreviewCard {draft} {shortcut} {save} {onstep} />{/if}
