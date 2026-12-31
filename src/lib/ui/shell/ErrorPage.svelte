<script lang="ts">
  /* The error content (design NotFound), inside the shell ((app)/+error.svelte) or on its own (+error.svelte): a 404
     says the address doesn't fit, with ways on; anything else is a calm "try again". Styles: shell.css .error-*. */
  import RetryButton from "../RetryButton.svelte";
  import Button from "../Button.svelte";

  /** `path`: the address that failed (pathname and search), sent along with the feedback link. */
  let { status, path }: { status: number; path: string } = $props();

  const feedback = $derived(`/feedback?seite=${encodeURIComponent(path)}`);
</script>

<svelte:head><title>{status === 404 ? "Seite nicht gefunden" : "Fehler"}</title></svelte:head>

<div class="error-page">
  <div class="error-head">
    <span class="error-code">{status}</span>{#if status === 404}<span class="error-pill">Passung 0 von 8</span>{/if}
  </div>
  {#if status === 404}
    <h1>Diese Seite passt leider gar nicht.</h1>
    <p class="lead">Die Adresse gibt es nicht oder nicht mehr. Deine Bewerbungen sind davon nicht betroffen.</p>
    <div class="actions">
      <Button variant="ink" href="/">Zum Start</Button>
      <Button href="/entdecken">Jobs</Button>
    </div>
    <ul class="error-help">
      <li>
        <strong>Kamst du von einer Stellenanzeige?</strong>
        <span
          >Anzeigen gehen oft offline. Gespeicherte Stellen findest du weiter unter
          <a href="/?offline=1">Start, im Archiv</a>.</span
        >
      </li>
      <li>
        <strong>Link einer Stelle aufgerufen?</strong>
        <span>Füg ihn unter <a href="/jobs/new">Stelle hinzufügen</a> ein. Wir lesen aus, was noch da ist.</span>
      </li>
      <li>
        <strong>Glaubst du, das ist ein Fehler?</strong>
        <span><a href={feedback}>Sag uns Bescheid</a>. Die Adresse schicken wir automatisch mit.</span>
      </li>
    </ul>
  {:else}
    <h1>Da ist etwas schiefgelaufen.</h1>
    <p class="lead">
      Die Seite konnte gerade nicht geladen werden. Versuch es gleich noch einmal. Deine Bewerbungen sind davon nicht
      betroffen.
    </p>
    <div class="actions">
      <RetryButton label="Seite erneut laden" onclick={() => location.reload()} />
      <Button href="/">Zum Start</Button>
    </div>
    <p class="helptext">Bleibt es dabei? <a href={feedback}>Sag uns Bescheid</a>.</p>
  {/if}
</div>
