<script lang="ts">
  /* Above every signed-in page until the e-mail address is confirmed (it blocks nothing). "E-Mail erneut senden" is a
     plain form post to /verify-email, which sends the mail and comes back to this page with a toast; it works without
     JS (the toast then needs JS, the redirect doesn't). */
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { next }: { /** The page to come back to (path and query). */ next: string } = $props();
</script>

<div class="verify-notice">
  <div class="callout lime">
    <p><HeaderIcon name="mail" />Bitte bestätige deine E-Mail-Adresse mit dem Link, den wir dir geschickt haben.</p>
    <form method="post" action="/verify-email">
      <input type="hidden" name="next" value={next} />
      <Button type="submit" size="small"><HeaderIcon name="send" />E-Mail erneut senden</Button>
    </form>
  </div>
</div>

<style>
  /* As wide as the page below it (main > .wrap). */
  .verify-notice {
    max-width: var(--page-width);
    margin: var(--space-4) auto 0;
    padding-inline: var(--page-gutter);
  }
  .callout {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
  }
  p {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
  }
</style>
