<script lang="ts">
  /* Feedback: read-only, newest first. */
  import Button from "#lib/ui/Button.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Pager from "../Pager.svelte";
  import { dateTime } from "../format.ts";

  let { data } = $props();
  const list = $derived(data.feedback);
</script>

<svelte:head><title>Feedback · Verwaltung · jobklick.it</title></svelte:head>

<PageHeader title="Feedback" subtitle="{list.total} Rückmeldungen" />

<form class="admin-tools" method="get" data-sveltekit-keepfocus>
  <input
    name="q"
    type="search"
    value={list.q}
    aria-label="Text, E-Mail oder Seite"
    placeholder="Text, E-Mail oder Seite"
  />
  <Button type="submit">Suchen</Button>
  {#if list.q}<a href="?">Zeige alle</a>{/if}
</form>

<div class="admin-table">
  <table>
    <thead>
      <tr>
        <th scope="col">Datum</th>
        <th scope="col">Benutzer</th>
        <th scope="col">Seite</th>
        <th scope="col">Text</th>
      </tr>
    </thead>
    <tbody>
      {#each list.rows as item (item.id)}
        <tr>
          <td>{dateTime(item.createdAt)}</td>
          <td>{item.user}</td>
          <td>{item.page || "–"}</td>
          <td class="text">{item.text}</td>
        </tr>
      {:else}
        <tr><td colspan="4">Noch kein Feedback.</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<Pager page={list.page} pages={list.pages} />

<style>
  .text {
    white-space: pre-wrap;
  }
</style>
