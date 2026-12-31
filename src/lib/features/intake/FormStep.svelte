<script lang="ts">
  /* Tab "Von Hand": title, company, location and an optional link. A listing loaded for this link ("Übernehmen")
     is saved with it. Without a link, title and company are required (server message). */
  import { enhance, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import { COMPANY_MAX, LOCATION_MAX, TITLE_MAX, URL_MAX } from "../../schemas/intake.ts";
  import { jsonField, type CaptureDraft } from "./draft.svelte.ts";

  let { draft, shortcut, save }: { draft: CaptureDraft; shortcut: boolean; save: SubmitFunction } = $props();

  const FIELDS = [
    { name: "title", label: "Stelle", max: TITLE_MAX, hint: "z. B. Data Analyst (m/w/d)" },
    { name: "company", label: "Firma", max: COMPANY_MAX, hint: "" },
    { name: "location", label: "Ort", max: LOCATION_MAX, hint: "" },
  ] as const;
  const withListing = $derived(Boolean(draft.listing.text.trim() || draft.listing.structuredData));
</script>

<form class="box form-grid paper-card" method="post" action="?/save&step=form" use:enhance={save}>
  <input type="hidden" name="status" value={draft.status} />
  <input type="hidden" name="text" value={draft.listing.text} />
  <input type="hidden" name="structured_data" value={jsonField(draft.listing.structuredData)} />
  {#if shortcut}<input type="hidden" name="via" value="shortcut" />{/if}
  {#each FIELDS as field (field.name)}
    <label class="lbl" class:wide={field.name === "title"}
      >{field.label}<input
        id="capture-{field.name}"
        name={field.name}
        maxlength={field.max}
        bind:value={draft[field.name]}
        placeholder={field.hint}
        disabled={draft.pending}
        aria-invalid={Boolean(draft.errors[field.name])}
      /><FieldErrors messages={draft.errors[field.name]} /></label
    >
  {/each}
  <label class="lbl wide"
    >Link, optional<input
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
  {#if withListing}<p class="hint text-meta wide">Der Text der geladenen Anzeige wird mitgespeichert.</p>{/if}
  <div class="row-actions l-cluster-center wide">
    <Button variant="ink" type="submit" disabled={draft.pending}>Bewerbung anlegen</Button><Button
      variant="quiet"
      href="/">Abbrechen</Button
    >
  </div>
</form>
