<script lang="ts">
  /* Step 5's "Womit möchtest du anfangen?" rows; both buttons finish the setup (the page's finish form) and go on to
     their page. */
  import { EXTENSION_URL } from "../../copy/links.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let {
    form,
    matches,
    pending,
  }: {
    /** The id of the finish form the buttons submit. */
    form: string;
    /** The job database's count for the saved wishes; null while it can't answer. */
    matches: number | null;
    pending: boolean;
  } = $props();
</script>

<div class="starts">
  <button type="submit" {form} name="next" value="/entdecken" class="start l-row-between" disabled={pending}
    ><span
      ><strong>Jobs ansehen</strong><span class="text-meta"
        >{matches !== null
          ? `ca. ${matches} passende ${matches === 1 ? "Stelle wartet" : "Stellen warten"} schon`
          : "Passende Stellen suchen und vorschlagen lassen"}</span
      ></span
    ><HeaderIcon size="md" name="chevron-right" /></button
  ><a class="start l-row-between" href={EXTENSION_URL} target="_blank" rel="noopener"
    ><span
      ><strong>Erweiterung installieren</strong><span class="text-meta">Stellen per Rechtsklick speichern</span></span
    ><HeaderIcon size="md" name="arrow-up-right" /></a
  ><button type="submit" {form} name="next" value="/jobs/new" class="start l-row-between" disabled={pending}
    ><span
      ><strong>Erste Stelle speichern</strong><span class="text-meta">Link oder Text einer Anzeige einfügen</span></span
    ><HeaderIcon size="md" name="chevron-right" /></button
  >
</div>

<style>
  .starts {
    display: flex;
    flex-direction: column;
  }
  .start {
    min-height: 52px;
    padding: var(--space-2) 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    font-size: var(--text-ui);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }
  .start + .start {
    border-top: 1px solid var(--line-soft);
  }
  .start strong {
    display: block;
    font-weight: 600;
  }
  .start > span > span {
    display: block;
  }
  .start > :global(svg.lucide) {
    color: var(--hollow-strong);
  }
  .start:hover > :global(svg.lucide) {
    color: var(--ink);
  }
  .start[target="_blank"]::after {
    content: none;
  }
</style>
