<script lang="ts">
  /* Tab "Text einfügen": a pasted listing (and its link, optional). The AI reads title, company and requirements
     from it in the background after saving. Posts only status, text and link. */
  import { enhance, type SubmitFunction } from "$app/forms";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import { URL_MAX } from "../../schemas/intake.ts";
  import type { CaptureDraft } from "./draft.svelte.ts";

  let { draft, shortcut, save }: { draft: CaptureDraft; shortcut: boolean; save: SubmitFunction } = $props();
</script>

<form class="box paper-card" method="post" action="?/save&step=text" use:enhance={save}>
  <input type="hidden" name="status" value={draft.status} />
  {#if shortcut}<input type="hidden" name="via" value="shortcut" />{/if}
  <label class="lbl"
    >Anzeigentext<textarea
      id="capture-text"
      name="text"
      rows="10"
      bind:value={draft.pasted}
      placeholder="Kopier den Text der Anzeige hier hinein"
      disabled={draft.pending}
      aria-invalid={Boolean(draft.errors.text)}></textarea><FieldErrors messages={draft.errors.text} /></label
  >
  <p class="hint text-meta">
    Für Seiten mit Anmeldung oder die sich nicht laden lassen. Stelle, Firma, Ort und Anforderungen liest die KI nach
    dem Speichern im Hintergrund aus, wenn sie in deinen Einstellungen an ist. Sonst trägst du sie auf der Stellenseite
    ein.
  </p>
  <label class="lbl"
    >Link zur Anzeige, optional<input
      id="capture-url"
      name="url"
      type="url"
      maxlength={URL_MAX}
      bind:value={draft.url}
      placeholder="https://"
      disabled={draft.pending}
      aria-invalid={Boolean(draft.errors.url)}
    /><FieldErrors messages={draft.errors.url} /></label
  >
  <div class="row-actions l-cluster-center">
    <Button variant="ink" type="submit" disabled={draft.pending || !draft.pasted.trim()}
      >Auslesen und anlegen <AiTag /></Button
    >
  </div>
</form>
