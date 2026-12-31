<script lang="ts" module>
  export type Kind = "experience" | "education";
  interface Spec {
    name: string;
    label: string;
    type?: "text" | "email" | "tel" | "url" | "month" | "textarea";
    help?: string;
    maxlength?: number;
    required?: boolean;
    rows?: number;
    wide?: boolean;
    autocomplete?: HTMLInputElement["autocomplete"];
  }
  // The labels and help texts of the review.
  const NAME: Spec[] = [
    { name: "first_name", label: "Vorname", maxlength: 150, autocomplete: "given-name" },
    { name: "last_name", label: "Nachname", maxlength: 150, autocomplete: "family-name" },
  ];
  const CONTACT: Spec[] = [
    {
      name: "email",
      label: "E-Mail für Bewerbungen",
      type: "email",
      help: "Darf sich von deiner Login-E-Mail unterscheiden.",
      maxlength: 254,
    },
    { name: "phone", label: "Telefon", type: "tel", maxlength: 50, autocomplete: "tel" },
    {
      name: "website",
      label: "Website",
      help: "LinkedIn, Portfolio oder GitHub.",
      maxlength: 200,
      wide: true,
    },
    {
      name: "street",
      label: "Straße und Hausnummer",
      help: "Für Karte, Entfernungen und Pendelzeiten sowie deine Bewerbungsunterlagen und -formulare.",
      maxlength: 200,
      wide: true,
    },
    { name: "postal_code", label: "PLZ", maxlength: 20 },
    { name: "city", label: "Ort", maxlength: 100 },
    { name: "country", label: "Land", maxlength: 100, wide: true },
  ];
  const PREFERENCES: Spec[] = [
    { name: "skills", label: "Skills und Sprachen", type: "textarea", rows: 3, maxlength: 16_200 },
    { name: "wanted_job_types", label: "Stellenarten", type: "textarea", rows: 2, maxlength: 8100 },
    { name: "wanted_fields", label: "Gewünschte Rollen und Bereiche", type: "textarea", rows: 3, maxlength: 8100 },
    {
      name: "excluded_keywords",
      label: "Ausgeschlossene Begriffe in Stellentiteln",
      type: "textarea",
      rows: 2,
      maxlength: 8100,
    },
    {
      name: "search_notes",
      label: "Orte, Pendelweg, Arbeitsmodell und Prioritäten",
      type: "textarea",
      rows: 5,
      maxlength: 2000,
    },
  ];
  const ENTRIES: Record<Kind, Spec[]> = {
    experience: [
      { name: "title", label: "Position", required: true, maxlength: 200 },
      { name: "company", label: "Firma", required: true, maxlength: 200 },
      { name: "start", label: "Von", type: "month", required: true },
      { name: "end", label: "Bis", type: "month", help: "Leer lassen, wenn du noch dort bist." },
      { name: "location", label: "Ort", maxlength: 200, wide: true },
      { name: "description", label: "Aufgaben", type: "textarea", rows: 4, maxlength: 2000 },
    ],
    education: [
      { name: "degree", label: "Abschluss", maxlength: 200 },
      { name: "institution", label: "Schule oder Hochschule", required: true, maxlength: 200 },
      { name: "start", label: "Von", type: "month" },
      { name: "end", label: "Bis", type: "month", help: "Abschluss; leer lassen, wenn du noch dabei bist." },
      { name: "location", label: "Ort", maxlength: 200, wide: true },
      { name: "description", label: "Schwerpunkt, Note", type: "textarea", rows: 3, maxlength: 2000 },
    ],
  };
  const MAX_ROWS = 100;
  const LABELS: Record<Kind, string> = { experience: "Berufserfahrung", education: "Ausbildung" };
  /** "2024-03" as "03/2024". */
  export const period = (value: string) => {
    const match = /^(\d{4})-(\d{2})/.exec(value);
    return match ? `${match[2]}/${match[1]}` : value;
  };
</script>

<script lang="ts">
  /* The review of the CV draft: names, contact, skills and wishes,
     and the entries, as one form posting to ?/review with the old formset names (experience-0-title, …). Only saving
     applies anything. "Profil speichern" stays on the page (save_inline); the page's "Weiter" submits it with
     action=continue. */
  import type { SubmitFunction } from "$app/forms";
  import { enhance } from "$app/forms";
  import { untrack } from "svelte";
  import type { ReviewData, ReviewEntry } from "#lib/server/features/onboarding/page.ts";
  import Button from "../../ui/Button.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";

  let {
    review,
    errors,
    pending,
    dirty,
    submit,
    changed,
  }: {
    review: ReviewData;
    errors: Record<string, string[]>;
    pending: boolean;
    /** Typed into since the last save: new data from the server doesn't replace the inputs then. */
    dirty: boolean;
    submit: SubmitFunction;
    changed: () => void;
  } = $props();

  interface Row {
    key: string;
    saved: boolean;
    deleted: boolean;
    values: ReviewEntry;
  }
  const rowsOf = (entries: ReviewEntry[]): Row[] =>
    entries.map((values, index) => ({ key: `saved-${index}`, saved: true, deleted: false, values: { ...values } }));

  let name = $state(untrack(() => ({ ...review.name })));
  let contact = $state<Record<string, string>>(untrack(() => ({ ...review.contact })));
  let preferences = $state<Record<string, string>>(untrack(() => ({ ...review.preferences })));
  let rows = $state<Record<Kind, Row[]>>(
    untrack(() => ({ experience: rowsOf(review.experience), education: rowsOf(review.education) })),
  );
  let initialCounts = $state(
    untrack(() => ({ experience: review.experience.length, education: review.education.length })),
  );
  // New data (a save, the CV read, another tab): taken over unless the user is typing.
  let canonical = untrack(() => JSON.stringify(review));
  $effect(() => {
    const next = JSON.stringify(review);
    if (next === canonical || untrack(() => dirty || pending)) return;
    canonical = next;
    untrack(() => {
      name = { ...review.name };
      contact = { ...review.contact };
      preferences = { ...review.preferences };
      rows = { experience: rowsOf(review.experience), education: rowsOf(review.education) };
      initialCounts = { experience: review.experience.length, education: review.education.length };
    });
  });

  const has = (prefix: string) => Object.keys(errors).some((key) => key.startsWith(`${prefix}-`));
  const general = $derived(errors.__all__ ?? []);

  function add(kind: Kind) {
    const blank = Object.fromEntries(ENTRIES[kind].map((spec) => [spec.name, ""]));
    rows[kind] = [
      ...rows[kind],
      { key: crypto.randomUUID(), saved: false, deleted: false, values: { entry_id: "", source_key: "", ...blank } },
    ];
    changed();
  }
</script>

{#snippet field(prefix: string, spec: Spec, values: Record<string, string>)}
  {@const id = `review-${prefix}-${spec.name}`}
  {@const key = `${prefix}-${spec.name}`}
  <Field {id} label={spec.label} help={spec.help} errors={errors[key]} class={spec.wide ? "wide" : ""}>
    {#if spec.type === "textarea"}<textarea
        {id}
        name={key}
        rows={spec.rows}
        maxlength={spec.maxlength}
        placeholder=" "
        bind:value={values[spec.name]}
        aria-invalid={Boolean(errors[key])}></textarea>{:else}<input
        {id}
        name={key}
        type={spec.type ?? "text"}
        maxlength={spec.maxlength}
        required={spec.required}
        autocomplete={spec.autocomplete}
        placeholder={spec.type === "month" ? "JJJJ-MM" : " "}
        bind:value={values[spec.name]}
        aria-invalid={Boolean(errors[key])}
      />{/if}
  </Field>
{/snippet}

<form
  class="review-form"
  id="onboarding-profile-form"
  method="post"
  action="?/review"
  aria-describedby="onboarding-profile-note"
  aria-busy={pending}
  use:enhance={submit}
  oninput={changed}
>
  <p class="helptext" id="onboarding-profile-note">
    Erkannte Angaben sind Vorschläge. Erst beim Speichern werden sie in dein Profil übernommen.
  </p>
  {#each general as message}<StatusMessage kind="error">{message}</StatusMessage>{/each}
  <input type="hidden" name="preferences-version" value={review.version} />
  <fieldset class="review-body" disabled={pending}>
    <legend class="sr-only">Profil</legend>
    <section aria-label="Name">
      <div class="review-grid">
        {#each NAME as spec (spec.name)}{@render field("name", spec, name)}{/each}
      </div>
    </section>
    <details class="review-profile-section" open={has("contact")}>
      <summary
        ><HeaderIcon name="contact-round" /><span>Kontakt und Wohnort</span><HeaderIcon
          name="chevron-down"
          class="review-chevron"
        /></summary
      >
      <div class="review-profile-section-content">
        <div class="review-grid">
          {#each CONTACT as spec (spec.name)}{@render field("contact", spec, contact)}{/each}
        </div>
      </div>
    </details>
    <details class="review-profile-section" open={has("preferences")}>
      <summary
        ><HeaderIcon name="sliders-horizontal" /><span>Skills und Suchwünsche</span><HeaderIcon
          name="chevron-down"
          class="review-chevron"
        /></summary
      >
      <div class="review-profile-section-content">
        <p class="helptext">
          Ein Begriff pro Zeile. Skills beschreiben, was du mitbringst. Rollen und Bereiche beschreiben, was du suchst.
        </p>
        <div class="review-grid review-grid--single">
          {#each PREFERENCES as spec (spec.name)}{@render field("preferences", spec, preferences)}{/each}
        </div>
      </div>
    </details>
    {#each ["experience", "education"] as const as kind (kind)}
      <section class="review-profile-entries" aria-labelledby="review-{kind}-title">
        <h3 class="title-small" id="review-{kind}-title">{LABELS[kind]}</h3>
        <input type="hidden" name="{kind}-TOTAL_FORMS" value={rows[kind].length} />
        <input type="hidden" name="{kind}-INITIAL_FORMS" value={initialCounts[kind]} />
        {#each rows[kind] as row, index (row.key)}
          {@const prefix = `${kind}-${index}`}
          {@const title = row.values.title || row.values.degree || LABELS[kind]}
          {@const organization = row.values.company || row.values.institution}
          <details class="review-entry" class:removed={row.deleted} open={!row.saved || has(prefix)}>
            <summary>
              <span class="review-entry-summary"
                ><strong>{title}</strong>{#if organization}<span>{organization}</span
                  >{/if}{#if row.values.start || row.values.end}<span class="review-entry-period"
                    >{period(row.values.start ?? "") || "Offen"} – {period(row.values.end ?? "") || "heute"}</span
                  >{/if}</span
              >
              <span class="review-entry-edit"
                ><HeaderIcon size="sm" name="pencil" /><span>Bearbeiten</span><HeaderIcon
                  size="sm"
                  name="chevron-down"
                  class="review-chevron"
                /></span
              >
            </summary>
            <div class="review-entry-fields">
              <input type="hidden" name="{prefix}-entry_id" value={row.values.entry_id} />
              <input type="hidden" name="{prefix}-source_key" value={row.values.source_key} />
              <div class="review-grid" hidden={row.deleted}>
                {#each ENTRIES[kind] as spec (spec.name)}{@render field(prefix, spec, row.values)}{/each}
              </div>
              <label class="review-entry-delete"
                ><input type="checkbox" name="{prefix}-DELETE" bind:checked={row.deleted} />Eintrag entfernen</label
              >
            </div>
          </details>
        {/each}
        <Button size="small" disabled={pending || rows[kind].length >= MAX_ROWS} onclick={() => add(kind)}
          ><HeaderIcon name="plus" />{LABELS[kind]} hinzufügen</Button
        >
      </section>
    {/each}
  </fieldset>
  <div class="review-profile-save">
    <Button type="submit" variant="primary" name="action" value="save_inline" busy={pending}
      ><HeaderIcon name="save" />Profil speichern</Button
    >
  </div>
  <details class="snapshot">
    <summary>Aktueller gespeicherter Stand</summary>
    <p>{review.summary.name}</p>
    <p>{review.summary.skills.join(", ")}</p>
    <ul>
      {#each review.summary.experience as value}<li>{value}</li>{/each}{#each review.summary.education as value}<li>
          {value}
        </li>{/each}
    </ul>
  </details>
</form>

<style>
  /* Ported from the old OnboardingReview (onboarding-review.css). */
  .review-form {
    display: grid;
    gap: var(--space-6);
    min-width: 0;
  }
  .review-form > :global(.status-message) {
    margin: 0;
  }
  .review-form > .helptext {
    font-size: var(--text-meta);
  }
  .review-body {
    display: grid;
    gap: var(--space-6);
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .review-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
  }
  .review-grid--single {
    grid-template-columns: minmax(0, 1fr);
  }
  .review-grid[hidden] {
    display: none;
  }
  .review-grid :global(.field) {
    margin-bottom: 0;
  }
  .review-grid :global(.field.wide),
  .review-grid :global(.field:has(textarea)) {
    grid-column: 1 / -1;
  }
  .review-grid :global(textarea) {
    min-height: 88px;
  }
  .review-profile-section {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
  }
  .review-profile-section > summary {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-4);
    list-style: none;
    font-weight: 600;
  }
  .review-profile-section > summary::-webkit-details-marker,
  .review-entry > summary::-webkit-details-marker {
    display: none;
  }
  .review-profile-section > summary :global(svg.lucide) {
    width: var(--icon);
    height: var(--icon);
    margin: 0;
  }
  .review-profile-section > summary > :global(.review-chevron) {
    margin-left: auto;
  }
  .review-profile-section[open] > summary,
  .review-entry[open] > summary {
    border-bottom: 1px solid var(--line);
  }
  .review-profile-section[open] > summary > :global(.review-chevron),
  .review-entry[open] :global(.review-chevron) {
    transform: rotate(180deg);
  }
  .review-profile-section-content {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-4);
  }
  .review-profile-section-content > .helptext {
    font-size: var(--text-caption);
  }
  .review-profile-entries {
    display: grid;
    gap: var(--space-2);
    min-width: 0;
  }
  .review-profile-entries > :global(.btn) {
    justify-self: start;
  }
  .review-entry {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
    overflow: clip;
    min-width: 0;
  }
  .review-entry > summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-4);
    list-style: none;
  }
  .review-entry > summary:hover {
    background: var(--surface);
  }
  .review-entry > summary:focus-visible {
    outline-offset: -3px;
  }
  .review-entry-summary {
    display: grid;
    gap: var(--space-half);
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: var(--text-small);
    line-height: 1.4;
  }
  .review-entry-summary strong {
    font-size: var(--text-body);
  }
  .review-entry.removed .review-entry-summary strong {
    text-decoration: line-through;
    color: var(--grey);
  }
  .review-entry-period {
    color: var(--grey);
    font-size: var(--text-caption);
  }
  .review-entry-edit {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
    color: var(--grey);
    font-size: var(--text-caption);
  }
  .review-entry-fields {
    display: grid;
    gap: var(--space-4);
    padding: var(--space-4);
  }
  .review-entry-delete {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--danger);
    font-size: var(--text-meta);
    cursor: pointer;
  }
  .review-entry-delete input {
    flex-shrink: 0;
    margin: 0;
    accent-color: var(--danger);
  }
  /* The save button stays reachable at the bottom while scrolling through the entries. */
  .review-profile-save {
    position: sticky;
    bottom: calc(-1 * var(--space-6));
    z-index: 1;
    display: grid;
    padding-block: var(--space-4);
    border-top: 1px solid var(--line);
    background: var(--paper);
  }
  .review-profile-save > :global(.btn) {
    justify-self: start;
  }
  .snapshot {
    font-size: var(--text-small);
    color: var(--grey);
  }
  @media (max-width: 999px) {
    .review-profile-save {
      position: static;
      padding-bottom: 0;
    }
  }
  @media (max-width: 760px) {
    .review-grid {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-3);
    }
    .review-entry > summary,
    .review-entry-fields {
      gap: var(--space-3);
      padding: var(--space-3);
    }
    .review-entry-edit > span,
    .review-entry-edit > :global(svg:first-child) {
      display: none;
    }
  }
</style>
