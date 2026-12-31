<script lang="ts">
  /* Benutzer: search, the old user list's columns, activate/deactivate and (superusers) the AI allowance actions on
     the ticked rows. */
  import { enhance } from "$app/forms";
  import { page } from "$app/state";
  import Button from "#lib/ui/Button.svelte";
  import FieldErrors from "#lib/ui/FieldErrors.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Pager from "../Pager.svelte";
  import { dateTime, number } from "../format.ts";

  let { data, form } = $props();
  const list = $derived(data.users);
  const query = $derived(page.url.searchParams.toString());
  const to = (action: string) => `?/${action}${query ? `&${query}` : ""}`;
</script>

<svelte:head><title>Benutzer · Verwaltung · jobklick.it</title></svelte:head>

<PageHeader title="Benutzer" subtitle="{list.total} Konten" />

<form class="admin-tools" method="get" data-sveltekit-keepfocus>
  <input
    name="q"
    type="search"
    value={list.q}
    aria-label="E-Mail, Benutzername oder Name"
    placeholder="E-Mail, Benutzername oder Name"
  />
  <Button type="submit">Suchen</Button>
  {#if list.q}<a href="?">Zeige alle</a>{/if}
</form>

<form method="post" use:enhance>
  <FieldErrors messages={form?.errors?.id ?? form?.errors?.__all__} />
  <div class="admin-tools">
    <Button type="submit" size="small" formaction={to("active")} name="active" value="true">Aktivieren</Button>
    <Button type="submit" size="small" formaction={to("active")} name="active" value="false">Deaktivieren</Button>
    {#if data.canManageAi}
      <Button type="submit" size="small" formaction={to("ai")} name="change" value="reset"
        >KI-Tokenkontingent zurücksetzen</Button
      >
      <Button type="submit" size="small" formaction={to("ai")} name="change" value="unlimited"
        >Unbegrenzten gemeinsamen KI-Zugang erlauben</Button
      >
      <Button type="submit" size="small" formaction={to("ai")} name="change" value="limited"
        >Normales KI-Freikontingent wieder aktivieren</Button
      >
    {/if}
  </div>
  <div class="admin-table">
    <table>
      <thead>
        <tr>
          <th scope="col"><span class="sr-only">Auswahl</span></th>
          <th scope="col">Benutzer</th>
          <th scope="col">Name</th>
          <th scope="col">Registriert</th>
          <th scope="col">Letzte Anmeldung</th>
          <th scope="col">Aktiv</th>
          <th scope="col">Mitarbeiter</th>
          <th scope="col">Stellen</th>
          <th scope="col">Tokens 30 Tage</th>
          <th scope="col">Tokens gesamt</th>
          <th scope="col">Anfragen gem. Schlüssel</th>
          <th scope="col">Freitokens verbraucht</th>
          <th scope="col">KI ohne Kontingent-Limit</th>
          <th scope="col">Eingeladen von</th>
        </tr>
      </thead>
      <tbody>
        {#each list.rows as user (user.id)}
          <tr>
            <td><input type="checkbox" name="id" value={user.id} aria-label="{user.email} auswählen" /></td>
            <td>{user.email}</td>
            <td>{[user.firstName, user.lastName].filter(Boolean).join(" ")}</td>
            <td>{dateTime(user.createdAt)}</td>
            <td>{dateTime(user.lastLogin)}</td>
            <td>{user.isActive ? "Ja" : "Nein"}</td>
            <td>{user.isStaff ? (user.isSuperuser ? "Ja (Superuser)" : "Ja") : "Nein"}</td>
            <td>{user.jobs}</td>
            <td>{number(user.tokensMonth)}</td>
            <td><a href="/admin/usage?user={user.id}">{number(user.tokensTotal)}</a></td>
            <td>{user.sharedRequests}</td>
            <td>{number(user.allowanceUsed)}</td>
            <td>{user.unlimitedAi ? "Ja" : "Nein"}</td>
            <td>{user.invitedBy ?? "–"}</td>
          </tr>
        {:else}
          <tr><td colspan="14">Keine Benutzer gefunden.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</form>

<Pager page={list.page} pages={list.pages} />
