<script lang="ts">
  /* The job page's document view, #kommunikation: back link, the document
     tabs with "+ Dokument", the toolbar, then the paper beside the letter guide and the settings. The Lebenslauf tab
     (?doc=cv) shows TailoredCv in the same shell. State and saving live in DocumentEditor (editor.svelte.ts). */
  import { onDestroy, onMount } from "svelte";
  import type { DocumentsData } from "#lib/server/features/documents/queries.ts";
  import type { PageContact } from "#lib/server/features/jobs/page.ts";
  import RetryButton from "../../ui/RetryButton.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { contactLabel as labelOf } from "../jobs/present.ts";
  import DocumentPaper from "./DocumentPaper.svelte";
  import DocumentSettings from "./DocumentSettings.svelte";
  import DocumentTabs from "./DocumentTabs.svelte";
  import DocumentToolbar from "./DocumentToolbar.svelte";
  import LetterGuide from "./LetterGuide.svelte";
  import TailoredCv from "./TailoredCv.svelte";
  import { DocumentEditor } from "./editor.svelte.ts";
  import { countWords, mailto, wordTarget } from "./present.ts";

  let {
    jobId,
    docs,
    job,
    contacts,
  }: {
    jobId: number;
    docs: DocumentsData;
    job: { title: string; company: string; location: string };
    contacts: PageContact[];
  } = $props();

  const editor = new DocumentEditor(() => ({ jobId, data: docs, contacts, company: job.company }));
  onDestroy(() => editor.destroy());

  let textarea = $state<HTMLTextAreaElement>();
  let titleInput = $state<HTMLInputElement>();

  const current = $derived(editor.current);
  const person = $derived(contacts.find((item) => String(item.id) === editor.contact));
  const contactLabel = $derived(person ? labelOf(person) : "");
  const words = $derived(countWords(editor.text));
  const target = $derived(wordTarget(editor.wordTarget, editor.notes, current?.kind ?? "", docs.defaultWords));
  const retry = $derived(editor.retry[String(editor.selected)]);

  async function run(op: string, extras?: Parameters<typeof editor.command>[1]) {
    const ok = await editor.command(op, extras);
    if (ok) await editor.focus(textarea);
    return ok;
  }

  function saveTemplate() {
    if (!current) return;
    const name = window.prompt(
      "Name der Vorlage",
      `${current.label} (${job.company || job.title || "Bewerbung"})`.slice(0, 120),
    );
    if (name === null) return;
    void run("saveTemplate", { template_name: name.slice(0, 120) });
  }

  function rename() {
    titleInput?.focus();
    titleInput?.select();
  }

  onMount(() => {
    // Same-page ?doc= links (the Unterlagen card, "Als Nächstes") switch the view in place: following them would
    // drop the unsaved draft. Capture runs before the router's own click handler.
    const follow = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.target) return;
      const url = new URL(link.href, window.location.href);
      const doc = url.searchParams.get("doc");
      if (!doc || url.origin !== window.location.origin || url.pathname !== window.location.pathname) return;
      const picked = editor.documents.find((item) => String(item.id) === doc);
      if (doc !== "cv" && !picked) return;
      event.preventDefault();
      window.location.hash = "kommunikation";
      void (picked ? editor.choose(picked.id) : editor.openCv());
    };
    window.addEventListener("click", follow, true);
    return () => window.removeEventListener("click", follow, true);
  });
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (editor.dirty || editor.autosaving || editor.pending) event.preventDefault();
  }}
/>

{#snippet back()}
  <!-- The job header (and its h1) is hidden in this view. -->
  <h1 class="visually-hidden">Unterlagen: {[job.company, job.title].filter(Boolean).join(", ") || "Bewerbung"}</h1>
  <a class="doc-back" href="#uebersicht"
    ><HeaderIcon name="chevron-left" size="md" /><span
      >{[job.company, job.title].filter(Boolean).join(", ") || "Zurück zur Bewerbung"}</span
    ></a
  >
{/snippet}
{#snippet tabs()}
  <DocumentTabs
    data={docs}
    documents={editor.documents}
    selected={editor.selected}
    cvOpen={editor.cvOpen}
    pending={editor.pending}
    onchoose={(id) => void editor.choose(id)}
    onopencv={() => void editor.openCv()}
    oncommand={run}
  />
{/snippet}

{#if editor.cvOpen}
  <TailoredCv {jobId} cv={docs.cv} canGenerate={docs.canGenerate} {back} {tabs} />
{:else}
  <div class="document-workbench l-stack">
    {@render back()}
    <div class="doc-top l-cluster-center">
      {@render tabs()}
      {#if current}
        <DocumentToolbar
          data={docs}
          documents={editor.documents}
          {current}
          text={editor.text}
          mail={mailto(person?.email ?? "", editor.title, editor.text)}
          {words}
          {target}
          dirty={editor.dirty}
          autosaving={editor.autosaving}
          pending={editor.pending}
          onsave={() => void editor.flush()}
          ondownload={(format) => void editor.download(format)}
          onrename={rename}
          onsavetemplate={saveTemplate}
          oncommand={run}
        />
      {/if}
    </div>
    {#if editor.error}<StatusMessage kind="error" class="document-message">{editor.error}</StatusMessage>{/if}
    {#if retry}<div class="doc-retry l-cluster-center">
        <span>Eine KI-Anfrage ist nicht fertig geworden.</span>
        <RetryButton
          label="KI-Anfrage erneut versuchen"
          disabled={editor.autosaving}
          busy={editor.pending}
          onclick={() => void run(retry.op)}
        />
      </div>{/if}
    {#if current}
      <div class="doc-body">
        <DocumentPaper
          data={docs}
          {current}
          {editor}
          company={job.company}
          location={job.location}
          {contactLabel}
          bind:textarea
          bind:titleInput
        />
        <aside class="doc-panel l-stack" aria-label="Dokumenteinstellungen">
          {#if current.kind === "letter"}<LetterGuide data={docs} {editor} />{/if}
          <DocumentSettings {current} {editor} {contacts} {contactLabel} {target} limits={docs.limits} />
        </aside>
      </div>
    {:else}<p class="helptext">
        Erstelle ein Motivationsschreiben, einen formellen Brief oder einen freien Text, um zu beginnen.
      </p>{/if}
  </div>
{/if}

<style>
  /* Top bar: the tabs, then DocumentToolbar. Shared with TailoredCv through the snippets. */
  .doc-top {
    gap: var(--space-2) var(--space-3);
    min-width: 0;
  }
  /* The back link on its own line (design Editor), grey like the job page's. */
  .doc-back {
    display: inline-flex;
    align-self: flex-start;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    min-width: 0;
    min-height: var(--control-compact);
    color: var(--grey);
    font-size: var(--text-small);
    font-weight: 500;
    text-decoration: none;
  }
  .doc-back:hover {
    color: var(--ink);
  }
  .doc-back span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .doc-back:hover span {
    text-decoration: underline;
  }
  .doc-back :global(svg.lucide) {
    flex: none;
  }
  .document-workbench > :global(.document-message) {
    margin: 0;
  }
  /* Paper left, panel right; the panel wraps below on narrow screens. */
  .doc-body {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--space-6);
    padding-top: var(--space-2);
  }
  .doc-panel {
    flex: 1 1 300px;
    min-width: 0;
  }
  .doc-retry {
    gap: var(--space-2) var(--space-3);
    color: var(--grey);
    font-size: var(--text-small);
  }
</style>
