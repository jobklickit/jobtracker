<script lang="ts">
  /* Erweiterung verbinden: a native form POST (no enhance), so the extension finds the key in the page it gets
     back, in [data-extension-token]. */
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";

  let { form } = $props();
  let pending = $state(false);
</script>

<svelte:head><title>Erweiterung verbinden</title></svelte:head>

<div class="wrap">
  <section class="card pad connect">
    {#if form?.key}<h1>Verbunden</h1>
      <p class="subtitle" data-extension-token={form.key}>
        Die Erweiterung ist jetzt mit deinem Konto verbunden. Du kannst diesen Tab schließen.
      </p>{:else}<h1>Erweiterung verbinden?</h1>
      <p class="subtitle">
        Die Browser-Erweiterung bekommt Zugriff auf deine Stellen und dein Bewerberprofil. Du kannst ihn jederzeit unter <a
          href="/settings#extension">Einstellungen</a
        > wieder entziehen.
      </p>
      <form
        method="post"
        onsubmit={(event) => {
          if (pending) event.preventDefault();
          else pending = true;
        }}
      >
        <Button variant="primary" type="submit" busy={pending}
          ><HeaderIcon name="plug" />{pending ? "Wird verbunden …" : "Verbinden"}</Button
        >
      </form>{/if}
  </section>
</div>

<style>
  .connect {
    max-width: 720px;
  }
</style>
