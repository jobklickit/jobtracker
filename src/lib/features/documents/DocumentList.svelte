<script lang="ts">
  /* The job page's "Unterlagen" card: the CV and this job's letters and
     texts. Every row opens the document view (?doc=…#kommunikation), where all editing happens; the view switches
     in place without losing a draft. The rows come with the page's load. */
  import type { DocumentsData } from "#lib/server/features/documents/queries.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { docs }: { docs: DocumentsData } = $props();

  const cvHref = "?doc=cv#kommunikation";
  const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" });
  const changed = (value: Date) => dayMonth.format(value);
</script>

<h2 class="title-small" id="documents-title">Unterlagen</h2>
<ul class="docs l-list">
  <li class="l-row">
    <span class="tile" aria-hidden="true"><HeaderIcon name="file-text" size="md" /></span>
    {#if docs.cv.upload}<a class="doc-link" href={cvHref}
        ><span class="doc-name">Lebenslauf</span><span class="doc-sub">Standard-Version, {docs.cv.upload}</span></a
      >{:else}<a class="doc-link" href="/profile"
        ><span class="doc-name">Lebenslauf</span><span class="doc-sub">Noch nicht hochgeladen, im Profil</span></a
      >{/if}
  </li>
  {#if docs.tailoredCv?.tailored}<li class="l-row">
      <span class="tile" aria-hidden="true"><HeaderIcon name="file-text" size="md" /></span>
      <a class="doc-link" href={cvHref}
        ><span class="doc-name">Lebenslauf (angepasst)</span><span class="doc-sub"
          >Für diese Stelle, geändert {changed(docs.tailoredCv.updatedAt)}</span
        ></a
      >
    </li>{/if}
  {#each docs.documents as document (document.id)}
    <li class="l-row">
      <span class="tile" aria-hidden="true"
        ><HeaderIcon name={document.kind === "text" ? "mail" : "file-text"} size="md" /></span
      >
      <a class="doc-link" href="?doc={document.id}#kommunikation"
        ><span class="doc-name">{document.label}</span><span class="doc-sub" class:draft={document.text.trim()}
          >{document.text.trim() ? `Entwurf, geändert ${changed(document.updatedAt)}` : "Noch leer"}</span
        ></a
      >
    </li>
  {/each}
</ul>
<!-- Same look as the other cards' add actions ("Person hinzufügen"): plus icon, no underline. -->
<a class="add" href="#kommunikation"
  ><span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span>{docs.documents.length
    ? "Weiteres Dokument"
    : "Anschreiben schreiben"}</a
>

<style>
  h2 {
    margin-bottom: var(--space-2);
  }
  .docs {
    display: flex;
    flex-direction: column;
  }
  li {
    min-height: 52px;
  }
  .tile {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-tab);
    background: var(--surface);
  }
  .doc-link {
    flex: 1;
    min-width: 0;
    color: var(--ink);
    text-decoration: none;
  }
  .doc-link:hover .doc-name {
    text-decoration: underline;
  }
  .doc-name,
  .doc-sub {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .doc-name {
    font-size: var(--text-small);
    font-weight: 600;
  }
  .doc-sub {
    font-size: var(--text-caption);
    color: var(--grey);
  }
  .doc-sub.draft {
    color: var(--warn);
  }
  .add {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 48px;
    color: var(--grey);
    font-size: var(--text-ui);
    font-weight: 500;
    text-decoration: none;
  }
  .add:hover {
    color: var(--ink);
  }
</style>
