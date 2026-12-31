<script lang="ts">
  /* The link from the confirmation mail: confirmed, or a link that no longer works (expired, or the address has
     changed since), with the way to a new one. */
  import Notices from "#lib/features/auth/Notices.svelte";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data } = $props();
  const signedIn = $derived(data.site.signedIn);
</script>

<svelte:head>
  <title>{data.verified ? "E-Mail-Adresse bestätigt" : "Link abgelaufen"} – jobklick.it</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="wrap">
  {#if data.verified}
    <PageHeader title="E-Mail-Adresse bestätigt" />
    <Notices notices={[{ text: "Danke! Deine E-Mail-Adresse ist bestätigt.", kind: "success" }]} />
  {:else}
    <PageHeader title="Link abgelaufen" />
    <Notices notices={[{ text: "Dieser Bestätigungslink ist ungültig oder abgelaufen.", kind: "error" }]} />
    <p>
      {signedIn
        ? "Über jeder Seite der App kannst du dir einen neuen Link schicken lassen."
        : "Melde dich an. Über jeder Seite der App kannst du dir dann einen neuen Link schicken lassen."}
    </p>
  {/if}
  <div class="actions">
    {#if signedIn}
      <Button variant="primary" href="/"><HeaderIcon name="arrow-right" />Weiter zu jobklick.it</Button>
    {:else}
      <Button variant="primary" href="/login"><HeaderIcon name="log-in" />Anmelden</Button>
    {/if}
  </div>
</div>
