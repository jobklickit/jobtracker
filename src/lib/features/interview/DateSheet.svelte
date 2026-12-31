<script lang="ts">
  /* The Termin sheet: "Wann ist das Gespräch?" / "Termin ändern" for the
     round on screen. A copy of the round's appointment is edited and saved with "Termin speichern" (a date is
     needed); Löschen removes the appointment. Errors show in the sheet. */
  import type { PageContact } from "#lib/server/features/jobs/page.ts";
  import type { InterviewRound } from "#lib/server/features/interview/queries.ts";
  import { MODE_LABELS } from "../../copy/interview.ts";
  import { INTERVIEW_MODES, LOCATION_MAX, type InterviewMode } from "../../schemas/interview.ts";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Select from "../../ui/Select.svelte";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let {
    round,
    open,
    contacts,
    context,
    writer,
    onclose,
  }: {
    round: InterviewRound;
    open: boolean;
    contacts: PageContact[];
    context: string;
    writer: InterviewWriter;
    onclose: () => void;
  } = $props();

  const ROUND_NAMES = ["Erstgespräch", "Fachgespräch", "Finale Runde"];
  const PLACE: Record<InterviewMode, { label: string; placeholder: string }> = {
    site: { label: "Adresse", placeholder: "Straße, Ort, Raum" },
    video: { label: "Link zum Call", placeholder: "https://teams.microsoft.com/…" },
    phone: { label: "Wer ruft an?", placeholder: "Telefonnummer oder Name" },
  };

  let name = $state("");
  let date = $state("");
  let start = $state("");
  let end = $state("");
  let mode = $state<InterviewMode>("video");
  let location = $state("");
  let contact = $state("");
  let error = $state("");
  let saving = $state(false);
  let wasOpen = false;

  // A copy of the round's appointment each time the sheet opens.
  $effect.pre(() => {
    if (open === wasOpen) return;
    wasOpen = open;
    if (!open) return;
    name = round.name;
    date = round.date ?? "";
    start = round.start ?? "";
    end = round.end ?? "";
    mode = round.mode;
    location = round.location;
    contact = round.contactId === null ? "" : String(round.contactId);
    error = "";
  });

  const options = $derived([
    { value: "", label: "Noch offen" },
    ...contacts.map((person) => ({
      value: String(person.id),
      label: person.role ? `${person.name}, ${person.role}` : person.name,
    })),
  ]);

  async function save() {
    if (!date) {
      error = "Bitte ein Datum wählen.";
      return;
    }
    saving = true;
    const result = await writer.run(
      "roundSave",
      {
        round: round.id,
        name,
        date,
        start: start || null,
        end: start && end ? end : null,
        mode,
        location,
        contact: contact || null,
      },
      { quiet: true },
    );
    saving = false;
    if (result.ok) onclose();
    else error = result.error;
  }

  async function clear() {
    if (!window.confirm("Den Termin entfernen?")) return;
    saving = true;
    const result = await writer.run("roundSave", { round: round.id, date: null }, { quiet: true });
    saving = false;
    if (result.ok) onclose();
    else error = result.error;
  }
</script>

<EditSheet
  {open}
  heading={round.date ? "Termin ändern" : "Wann ist das Gespräch?"}
  {context}
  busy={saving}
  {error}
  saveLabel="Termin speichern"
  canSave={Boolean(date)}
  onsave={() => void save()}
  ondelete={round.date ? () => void clear() : undefined}
  {onclose}
>
  <p class="sheet-hint">Mit Termin plant jobklick die Vorbereitung und erinnert dich rechtzeitig.</p>
  <fieldset class="sheet-group">
    <legend class="sheet-legend">Runde</legend>
    <div class="l-cluster">
      {#each [...new Set([...ROUND_NAMES, round.name])] as pick (pick)}<button
          type="button"
          class="iw-pick pill pill-grey"
          aria-pressed={name === pick}
          onclick={() => (name = pick)}>{pick}</button
        >{/each}
    </div>
  </fieldset>
  <label class="sheet-field">Datum<input type="date" bind:value={date} required /></label>
  <div class="iw-times">
    <label class="sheet-field">Von<input type="time" bind:value={start} /></label>
    <label class="sheet-field">Bis<input type="time" bind:value={end} disabled={!start} /></label>
  </div>
  <fieldset class="sheet-group">
    <legend class="sheet-legend">Art</legend>
    <div class="segmented-tabs iw-mode" role="group" aria-label="Art des Gesprächs">
      {#each INTERVIEW_MODES as value (value)}<button
          type="button"
          aria-pressed={mode === value}
          onclick={() => (mode = value)}>{MODE_LABELS[value]}</button
        >{/each}
    </div>
  </fieldset>
  <label class="sheet-field"
    >{PLACE[mode].label}<input bind:value={location} maxlength={LOCATION_MAX} placeholder={PLACE[mode].placeholder} />
  </label>
  <label class="sheet-field"
    >Mit{#if contacts.length}<Select
        {options}
        value={contact}
        onchange={(event) => (contact = (event.currentTarget as HTMLSelectElement).value)}
      />{:else}<Select options={[{ value: "", label: "Noch offen" }]} disabled aria-describedby="iw-who-hint" /><span
        class="sheet-hint"
        id="iw-who-hint">Leg die Person unter Ansprechperson an, dann kannst du sie hier wählen.</span
      >{/if}</label
  >
</EditSheet>

<style>
  .iw-pick {
    height: var(--control-compact);
    font-weight: 600;
  }
  .iw-pick[aria-pressed="true"] {
    background: var(--fill);
    color: var(--on-fill);
  }
  .iw-mode {
    width: fit-content;
    max-width: 100%;
  }
  .iw-times {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-2);
  }
</style>
