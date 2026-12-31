<script lang="ts">
  /* KI-Nutzung: every AI request, read-only, newest first: filters as a GET form, search by
     e-mail, the date hierarchy as a year, month or day. Refused requests show why. */
  import { usageLabel } from "#lib/copy/ai.ts";
  import Button from "#lib/ui/Button.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Select from "#lib/ui/Select.svelte";
  import Pager from "../Pager.svelte";
  import { dateTime, number } from "../format.ts";

  let { data } = $props();
  const list = $derived(data.usage);
  const query = $derived(list.query);

  const yesNo = [
    { value: "", label: "Alle" },
    { value: "1", label: "Ja" },
    { value: "0", label: "Nein" },
  ];
  const choices = (values: readonly string[], label = (value: string) => value) => [
    { value: "", label: "Alle" },
    ...values.map((value) => ({ value, label: label(value) })),
  ];
</script>

<svelte:head><title>KI-Nutzung · Verwaltung · jobklick.it</title></svelte:head>

<PageHeader title="KI-Nutzung" subtitle="{number(list.total)} Anfragen" />

<form class="admin-tools filters" method="get" data-sveltekit-keepfocus>
  <input name="q" type="search" value={query.q} aria-label="E-Mail" placeholder="E-Mail" />
  {#if query.user}<input type="hidden" name="user" value={query.user} />{/if}
  <label>Datum <input name="date" value={query.date ?? ""} placeholder="JJJJ-MM-TT" size="10" /></label>
  <label>Gemeinsamer Schlüssel <Select name="shared_key" value={query.shared_key ?? ""} options={yesNo} /></label>
  <label>Automatisch <Select name="automatic" value={query.automatic ?? ""} options={yesNo} /></label>
  <label>Geschätzt <Select name="estimated" value={query.estimated ?? ""} options={yesNo} /></label>
  <label>Nicht ausgeführt <Select name="blocked" value={query.blocked ?? ""} options={yesNo} /></label>
  <label
    >Aktion <Select
      name="action"
      value={query.action ?? ""}
      options={choices(list.choices.actions, (action) => usageLabel(action))}
    /></label
  >
  <label
    >Anbieter <Select name="provider" value={query.provider ?? ""} options={choices(list.choices.providers)} /></label
  >
  <label>Modell <Select name="model" value={query.model ?? ""} options={choices(list.choices.models)} /></label>
  <Button type="submit">Filtern</Button>
  <a href="?">Zeige alle</a>
</form>

<div class="admin-table">
  <table>
    <thead>
      <tr>
        <th scope="col">Zeitpunkt</th>
        <th scope="col">Benutzer</th>
        <th scope="col">Schema</th>
        <th scope="col">Aktion</th>
        <th scope="col">Automatisch</th>
        <th scope="col">Nicht ausgeführt</th>
        <th scope="col">Modell</th>
        <th scope="col">Gemeinsamer Schlüssel</th>
        <th scope="col">Eingabe</th>
        <th scope="col">Ausgabe</th>
        <th scope="col">Tokens gesamt</th>
        <th scope="col">Geschätzt</th>
      </tr>
    </thead>
    <tbody>
      {#each list.rows as row (row.id)}
        <tr>
          <td>{dateTime(row.createdAt)}</td>
          <td><a href="?user={row.userId}">{row.user}</a></td>
          <td>{row.task || "–"}</td>
          <td>{usageLabel(row.action, row.task)}</td>
          <td>{row.automatic ? "Ja" : "Nein"}</td>
          <td>{row.blocked || "–"}</td>
          <td>{row.provider ? `${row.provider}:${row.model}` : "–"}</td>
          <td>{row.sharedKey ? "Ja" : "Nein"}</td>
          <td>{number(row.promptTokens)}</td>
          <td>{number(row.completionTokens)}</td>
          <td>{number(row.promptTokens + row.completionTokens)}</td>
          <td>{row.usageEstimated ? "Ja" : "Nein"}</td>
        </tr>
      {:else}
        <tr><td colspan="12">Keine KI-Anfragen gefunden.</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<Pager page={list.page} pages={list.pages} />

<style>
  .filters label {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-small);
  }
</style>
