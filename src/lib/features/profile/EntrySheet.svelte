<script lang="ts">
  /* The sheet of one Erfahrung or Ausbildung entry, or a new one.
     Saves with `experience` / `education`, deletes with `…Delete` after a confirm. While open and untouched, a change
     of the entry elsewhere (a CV import) shows here; the user's typing wins. */
  import { untrack } from "svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import { DESCRIPTION_MAX, ENTRY_TEXT_MAX } from "../../schemas/profile.ts";
  import { describe, KINDS, type Entry, type Kind } from "./entries.ts";
  import { ProfileForm } from "./profile-form.svelte.ts";

  let {
    kind,
    entry,
    onclose,
  }: {
    kind: Kind;
    /** The entry, or null for a new one. */
    entry: Entry | null;
    onclose: () => void;
  } = $props();

  const form = new ProfileForm();
  const spec = $derived(KINDS[kind]);
  const names = $derived(spec.fields.map(([name]) => name));
  const prefix = $derived(`${kind}-${entry?.id ?? "new"}`);

  const valuesOf = (source: Entry | null): Record<string, string> =>
    Object.fromEntries(names.map((name) => [name, source ? String(source[name as keyof Entry] ?? "") : ""]));
  let values = $state<Record<string, string>>({});
  let baseline = $state("");
  const dirty = $derived(JSON.stringify(values) !== baseline);

  $effect(() => {
    const saved = JSON.stringify(valuesOf(entry));
    untrack(() => {
      if (saved === baseline || (baseline && JSON.stringify(values) !== baseline)) return;
      values = JSON.parse(saved);
      baseline = saved;
    });
  });

  async function save() {
    if (await form.send(kind, { ...values, ...(entry ? { id: entry.id } : {}) })) onclose();
  }

  function remove() {
    if (!entry || form.pending || !window.confirm("Diesen Eintrag löschen?")) return;
    void form.send(`${kind}Delete`, { id: entry.id }).then((done) => done && onclose());
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty || form.pending) event.preventDefault();
  }}
/>

<EditSheet
  id="{prefix}-sheet"
  open
  heading={entry ? describe(entry).heading : spec.add}
  context={spec.label}
  busy={form.pending}
  error={form.rest(names)}
  saveLabel={entry ? "Speichern" : "Hinzufügen"}
  onsave={() => void save()}
  ondelete={entry ? remove : undefined}
  {onclose}
>
  <div class="sheet-fields labels-above">
    {#each spec.fields as [name, label, help] (name)}
      {@const id = `${prefix}-${name}`}
      <Field {id} {label} {help} errors={form.errors[name]}>
        {#if name === "description"}<textarea
            {id}
            {name}
            rows={kind === "experience" ? 4 : 3}
            bind:value={values[name]}
            maxlength={DESCRIPTION_MAX}
            placeholder=" "
            aria-invalid={Boolean(form.errors[name])}></textarea>{:else if name === "start" || name === "end"}<input
            {id}
            {name}
            type="month"
            bind:value={values[name]}
            placeholder="JJJJ-MM"
            aria-invalid={Boolean(form.errors[name])}
          />{:else}<input
            {id}
            {name}
            bind:value={values[name]}
            maxlength={ENTRY_TEXT_MAX}
            placeholder=" "
            aria-invalid={Boolean(form.errors[name])}
          />{/if}
      </Field>
    {/each}
  </div>
</EditSheet>

<style>
  .sheet-fields {
    display: grid;
    gap: var(--space-4);
  }
</style>
