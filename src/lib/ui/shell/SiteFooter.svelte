<script lang="ts">
  /* The footer links. `feedback`: the feedback link for this page, or "" to leave it out. */
  let { helpUrl, feedback = "" }: { helpUrl: string; feedback?: string } = $props();
</script>

<footer class="site-footer">
  <a href="/impressum">Impressum</a>
  <a href="/datenschutz">Datenschutz</a>
  <a href="/nutzungsbedingungen">Nutzungsbedingungen</a>
  <a href={helpUrl}>Hilfe</a>{#if feedback}<a href={feedback}>Feedback</a>{/if}
</footer>
