<script lang="ts">
  /* The side card "Ansprechperson": the job's people, a name
     opens the sheet to edit or remove them, "Person hinzufügen" opens it empty. Field limits come from the schema.
     The contact person the ad names ("Über <Firma>", KI) is offered with "Übernehmen" until someone of that name is
     saved. The document view's "Kontakte verwalten" embeds the same card without its heading (`instance` keeps its
     ids apart from the side card's); both show the page's contacts, so a change in one shows in the other. */
  import AiTag from "../../ui/AiTag.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import Select from "../../ui/Select.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { SALUTATION_LABELS } from "../../copy/job-page.ts";
  import { maxLength } from "../../schemas/fields.ts";
  import { contactInput, SALUTATIONS } from "../../schemas/job.ts";
  import type { PageContact } from "../../server/features/jobs/page.ts";
  import { JobForm } from "./job-form.svelte.ts";
  import { contactLabel, initials, phoneHref } from "./present.ts";

  let {
    contacts,
    suggestion = null,
    instance = "",
    showHeading = true,
  }: {
    contacts: PageContact[];
    /** The contact person the ad names, found by the AI (CompanySection.contact). */
    suggestion?: { name: string; role: string } | null;
    /** A second copy on the page (the document settings): its own ids. */
    instance?: string;
    showHeading?: boolean;
  } = $props();
  const id = $derived(instance ? `contact-${instance}` : "contact");

  const form = new JobForm();
  const salutations = SALUTATIONS.map((value) => ({ value, label: SALUTATION_LABELS[value] ?? value }));
  const limits = {
    name: maxLength(contactInput.shape.name),
    role: maxLength(contactInput.shape.role.unwrap()),
    email: maxLength(contactInput.shape.email.unwrap()),
    phone: maxLength(contactInput.shape.phone.unwrap()),
  };

  // The sheet: a person's id, "new", or closed.
  let editing = $state<number | "new" | null>(null);
  let salutation = $state("");
  let name = $state("");
  let role = $state("");
  let email = $state("");
  let phone = $state("");
  const dirty = $derived(Boolean(salutation || name || role || email || phone));

  function openSheet(contact?: PageContact) {
    form.reset();
    salutation = contact?.salutation ?? "";
    name = contact?.name ?? "";
    role = contact?.role ?? "";
    email = contact?.email ?? "";
    phone = contact?.phone ?? "";
    editing = contact ? contact.id : "new";
  }

  function closeSheet() {
    editing = null;
    salutation = name = role = email = phone = "";
  }

  async function save() {
    if (editing === null || !name.trim()) return;
    const submitted = { salutation, name, role, email, phone };
    if (editing === "new") {
      if (!(await form.send("addContact", submitted))) return;
      // Clear only what this save took; typed on meanwhile, the sheet stays open with it.
      if (salutation === submitted.salutation) salutation = "";
      if (name === submitted.name) name = "";
      if (role === submitted.role) role = "";
      if (email === submitted.email) email = "";
      if (phone === submitted.phone) phone = "";
      if (!dirty) closeSheet();
      return;
    }
    if (await form.send("updateContact", { contact: String(editing), ...submitted })) closeSheet();
  }

  const suggested = $derived(
    suggestion?.name && !contacts.some((contact) => contact.name.toLowerCase() === suggestion.name.toLowerCase())
      ? suggestion
      : null,
  );

  /** "Übernehmen": saves the suggested person as a contact. */
  async function adopt() {
    if (!suggested) return;
    await form.send("addContact", { salutation: "", name: suggested.name, role: suggested.role, email: "", phone: "" });
  }

  async function remove(id: number) {
    if (form.pending || !window.confirm("Diese Ansprechperson entfernen?")) return;
    if (await form.send("deleteContact", { contact: String(id) })) closeSheet();
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (editing !== null && dirty) event.preventDefault();
  }}
/>

{#if showHeading}<div class="card-head">
    <h2 class="title-small" id="job-contacts-title">Ansprechperson</h2>
    {#if suggested}<AiTag title="Von der KI in der Anzeige gefunden" />{/if}
  </div>{/if}
{#if suggested}<div class="suggestion callout lime">
    <span class="initials" aria-hidden="true">{initials({ company: suggested.name })}</span>
    <div class="suggestion-text">
      <strong>{suggested.name}</strong>
      <span>In der Anzeige gefunden</span>
    </div>
    <button type="button" class="adopt" disabled={form.pending} onclick={() => void adopt()}>Übernehmen</button>
  </div>
  {#if editing === null && form.rest()}<StatusMessage kind="error">{form.rest()}</StatusMessage>{/if}{/if}
<div class="overview-contacts">
  {#if contacts.length}
    <ul class="l-list contact-list">
      {#each contacts as contact (contact.id)}
        {@const tel = phoneHref(contact.phone)}
        <li data-contact-id={contact.id}>
          <button type="button" class="contact-open" title="Bearbeiten" onclick={() => openSheet(contact)}
            ><strong>{contactLabel(contact)}</strong><HeaderIcon name="pencil" size="sm" /></button
          >
          {#if contact.role}<p class="meta">{contact.role}</p>{/if}
          {#if contact.email}<a class="contact-link" href="mailto:{encodeURIComponent(contact.email)}"
              >{contact.email}</a
            >{/if}
          {#if contact.phone}{#if tel}<a class="contact-link" href={tel}>{contact.phone}</a>{:else}<span
                class="contact-link">{contact.phone}</span
              >{/if}{/if}
        </li>
      {/each}
    </ul>
  {:else}<p class="helptext">Speichere Namen, E-Mail und Telefon deiner Kontakte zur Stelle.</p>{/if}
  <button type="button" class="add-person" aria-haspopup="dialog" onclick={() => openSheet()}
    ><span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span>Person hinzufügen</button
  >
</div>
<EditSheet
  id="{id}-sheet"
  open={editing !== null}
  heading={editing === "new" ? "Person hinzufügen" : "Ansprechperson bearbeiten"}
  busy={form.pending}
  error={form.rest(["salutation", "name", "role", "email", "phone"])}
  canSave={Boolean(name.trim()) && !form.pending}
  onsave={() => void save()}
  ondelete={typeof editing === "number"
    ? () => {
        if (typeof editing === "number") void remove(editing);
      }
    : undefined}
  onclose={closeSheet}
>
  <div class="sheet-fields labels-above">
    <Field id="{id}-salutation" label="Anrede" errors={form.errors.salutation}>
      <Select
        id="{id}-salutation"
        name="salutation"
        options={salutations}
        value={salutation}
        onchange={(event) => (salutation = event.currentTarget.value as typeof salutation)}
        aria-invalid={Boolean(form.errors.salutation)}
      />
    </Field>
    <Field id="{id}-name" label="Name" errors={form.errors.name}>
      <input
        id="{id}-name"
        name="name"
        bind:value={name}
        maxlength={limits.name}
        required
        autocomplete="name"
        placeholder=" "
        aria-invalid={Boolean(form.errors.name)}
      />
    </Field>
    <Field id="{id}-role" label="Funktion" errors={form.errors.role}>
      <input
        id="{id}-role"
        name="role"
        bind:value={role}
        maxlength={limits.role}
        placeholder="z. B. Recruiting"
        aria-invalid={Boolean(form.errors.role)}
      />
    </Field>
    <Field id="{id}-email" label="E-Mail" errors={form.errors.email}>
      <input
        id="{id}-email"
        type="email"
        name="email"
        bind:value={email}
        maxlength={limits.email}
        autocomplete="email"
        placeholder=" "
        aria-invalid={Boolean(form.errors.email)}
      />
    </Field>
    <Field id="{id}-phone" label="Telefon" errors={form.errors.phone}>
      <input
        id="{id}-phone"
        type="tel"
        name="phone"
        bind:value={phone}
        maxlength={limits.phone}
        autocomplete="tel"
        placeholder=" "
        aria-invalid={Boolean(form.errors.phone)}
      />
    </Field>
  </div>
</EditSheet>

<style>
  .suggestion {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3);
  }
  .initials {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-pill);
    background: var(--paper);
    font-size: var(--text-meta);
    font-weight: 700;
  }
  .suggestion-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-half);
    font-size: var(--text-small);
  }
  .suggestion-text strong {
    overflow-wrap: anywhere;
  }
  .suggestion-text span {
    font-size: var(--text-caption);
    color: var(--on-marker-soft);
  }
  .adopt {
    flex: none;
    height: var(--control-compact);
    padding: 0 var(--space-4);
    border-radius: var(--radius-pill);
    background: var(--fill);
    color: var(--on-fill);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .adopt:hover:not(:disabled) {
    background: var(--fill-hover);
  }
  .adopt:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .overview-contacts {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .contact-list {
    display: grid;
    gap: var(--space-4);
  }
  .contact-list > li {
    min-width: 0;
    padding-bottom: var(--space-4);
    border-bottom: 1px solid var(--line-soft);
  }
  .contact-list > li:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
  .contact-list strong {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .meta {
    margin: var(--space-half) 0 var(--space-2);
    overflow-wrap: anywhere;
  }
  .contact-link {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    max-width: 100%;
    margin-top: var(--space-1);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  /* A person's name opens the sheet; "Person hinzufügen" as a quiet row with a dashed plus. */
  .contact-open {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
    color: var(--ink);
    text-align: left;
  }
  .contact-open :global(svg.lucide) {
    flex: none;
    color: var(--grey);
    opacity: 0;
  }
  .contact-open:is(:hover, :focus-visible) :global(svg.lucide) {
    opacity: 1;
  }
  .add-person {
    display: inline-flex;
    align-self: flex-start;
    align-items: center;
    gap: var(--space-3);
    min-height: var(--control-small);
    color: var(--grey);
    font-size: var(--text-ui);
  }
  .add-person:hover {
    color: var(--ink);
  }
  /* The dashed plus circle of an add row; it takes the row's colour. */
  .add-plus {
    display: inline-grid;
    flex: none;
    place-items: center;
    box-sizing: border-box;
    width: 24px;
    height: 24px;
    border: 1.5px dashed var(--hollow-strong);
    border-radius: var(--radius-pill);
  }
  .add-plus :global(svg.lucide) {
    width: var(--icon-xs);
    height: var(--icon-xs);
    margin: 0;
    stroke-width: 2.6;
  }
  .sheet-fields {
    display: grid;
    gap: var(--space-4);
  }
</style>
