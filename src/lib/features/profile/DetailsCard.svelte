<script lang="ts">
  /* Persönliche Angaben (old routes/(app)/profile/DetailsCard.svelte and its ProfileEditor): the contact facts,
     missing ones marked, and the sheet that edits them. `editing` is bound so the completeness card can open it. */
  import { untrack } from "svelte";
  import Button from "../../ui/Button.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import { DETAILS_MAX } from "../../schemas/profile.ts";
  import type { Details } from "../../server/features/profile/queries.ts";
  import { ProfileForm } from "./profile-form.svelte.ts";

  let {
    details,
    loginEmail,
    editing = $bindable(false),
  }: { details: Details; loginEmail: string; editing?: boolean } = $props();

  const FIELDS = [
    ["first_name", "Vorname", "", "given-name", "text"],
    ["last_name", "Nachname", "", "family-name", "text"],
    ["email", "E-Mail für Bewerbungen", "Darf sich von deiner Login-E-Mail unterscheiden.", "email", "email"],
    ["phone", "Telefon", "", "tel", "tel"],
    ["website", "Website", "LinkedIn, Portfolio oder GitHub.", "url", "text"],
    [
      "street",
      "Straße und Hausnummer",
      "Für Karte, Entfernungen und Pendelzeiten sowie deine Bewerbungsunterlagen und -formulare.",
      "street-address",
      "text",
    ],
    ["postal_code", "PLZ", "", "postal-code", "text"],
    ["city", "Ort", "", "address-level2", "text"],
    ["country", "Land", "", "country-name", "text"],
  ] as const;
  type Name = (typeof FIELDS)[number][0];

  const form = new ProfileForm();
  const fromDetails = (d: Details): Record<Name, string> => ({
    first_name: d.firstName,
    last_name: d.lastName,
    email: d.email,
    phone: d.phone,
    website: d.website,
    street: d.street,
    postal_code: d.postalCode,
    city: d.city,
    country: d.country,
  });
  let values = $state<Record<Name, string>>(fromDetails({} as Details));
  let baseline = $state("");
  const dirty = $derived(editing && JSON.stringify(values) !== baseline);

  // Opened: the saved values. While open and untouched, a change elsewhere (a CV import) shows here too; typing wins.
  $effect(() => {
    const saved = JSON.stringify(fromDetails(details));
    if (!editing) return;
    untrack(() => {
      if (saved === baseline || (baseline && JSON.stringify(values) !== baseline)) return;
      values = JSON.parse(saved);
      baseline = saved;
    });
  });

  function close() {
    editing = false;
    baseline = "";
    form.reset();
  }

  async function save() {
    if (await form.send("details", { ...values })) close();
  }

  const name = $derived([details.firstName, details.lastName].filter(Boolean).join(" "));
  const place = $derived([details.postalCode, details.city].filter(Boolean).join(" "));
  const email = $derived(details.email || loginEmail);
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty || form.pending) event.preventDefault();
  }}
/>

<section class="box l-stack paper-card" id="details" aria-labelledby="details-title">
  <div class="box-head l-row-between">
    <h2 class="title-card" id="details-title">Persönliche Angaben</h2>
    <Button variant="quiet" size="small" aria-haspopup="dialog" onclick={() => (editing = true)}>Bearbeiten</Button>
  </div>
  <dl class="facts">
    <div class="l-row-between">
      <dt>Name</dt>
      <dd>
        {#if name}{name}{:else}<span class="missing">fehlt</span>{/if}
      </dd>
    </div>
    <div class="l-row-between">
      <dt>E-Mail</dt>
      <dd>
        {#if email}{email}{:else}<span class="missing">fehlt</span>{/if}
      </dd>
    </div>
    <div class="l-row-between">
      <dt>Telefon</dt>
      <dd>
        {#if details.phone}{details.phone}{:else}<span class="missing">fehlt</span>{/if}
      </dd>
    </div>
    <div class="l-row-between">
      <dt>Wohnort</dt>
      <dd>
        {#if place}{#if details.street}{details.street}, {place}{:else}<span class="missing">{place}, Straße fehlt</span
            >{/if}{:else}<span class="missing">fehlt</span>{/if}
      </dd>
    </div>
    <div class="l-row-between">
      <dt>Website</dt>
      <dd>
        {#if details.website}<a href={details.website} target="_blank" rel="noopener"
            >{details.website.replace(/^https?:\/\/(www\.)?/, "")}</a
          >{:else}<span class="missing">fehlt</span>{/if}
      </dd>
    </div>
  </dl>
</section>

<EditSheet
  id="details-sheet"
  open={editing}
  heading="Persönliche Angaben"
  busy={form.pending}
  error={form.rest(FIELDS.map(([field]) => field))}
  onsave={() => void save()}
  onclose={close}
>
  <div class="sheet-fields labels-above">
    {#each FIELDS as [field, label, help, autocomplete, type] (field)}
      {@const id = `profile-details-${field}`}
      <Field {id} {label} {help} errors={form.errors[field]}>
        <input
          {id}
          name={field}
          {type}
          {autocomplete}
          bind:value={values[field]}
          maxlength={DETAILS_MAX[field]}
          placeholder=" "
          aria-invalid={Boolean(form.errors[field])}
        />
      </Field>
    {/each}
  </div>
</EditSheet>

<style>
  /* One fact per line, not the job header's .facts row. */
  .facts {
    display: block;
    margin: 0;
  }
  .facts > div {
    min-height: 48px;
    font-size: var(--text-small);
  }
  .facts > div + div {
    border-top: 1px solid var(--line-soft);
  }
  .facts dt {
    flex: none;
    color: var(--grey);
    font-size: var(--text-small);
    font-weight: 400;
  }
  .facts dd {
    min-width: 0;
    font-weight: 600;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .facts dd a {
    color: var(--ink);
  }
  .missing {
    color: var(--warn);
  }
  .sheet-fields {
    display: grid;
    gap: var(--space-4);
  }
</style>
