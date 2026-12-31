<script lang="ts">
  /* "Originalanzeige" and Quellen: collapsed by default, open while the import
     failed or nothing is saved yet. Open, the saved ad (sanitised by the server), a link to the original, then
     Quellen: where the content came from, the fetch state with "Erneut versuchen", the captured pages and
     "Anzeigentext einfügen". <details>, so deep links (#description, #sources) open them. The server marks the
     digest's key passages and boilerplate, the user's skills and the terms it explains (features/analysis/digest.ts);
     a term opens its explanation on hover or focus, and stays open on a click until Escape, "Schließen" or a click
     elsewhere (TermPopup). */
  import { enhance } from "$app/forms";
  import TextChanges from "../../ui/TextChanges.svelte";
  import { normalizedText } from "../../ui/text-changes.ts";
  import RetryButton from "../../ui/RetryButton.svelte";
  import Button from "../../ui/Button.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { formatDateTime } from "../../ui/dates.ts";
  import { maxLength } from "../../schemas/fields.ts";
  import { captureInput } from "../../schemas/job.ts";
  import type { JobPage } from "../../server/features/jobs/page.ts";
  import { JobForm } from "./job-form.svelte.ts";
  import TermPopup from "./TermPopup.svelte";

  let { job }: { job: Pick<JobPage, "listing" | "snapshots" | "import"> } = $props();

  const form = new JobForm();
  const textLimit = maxLength(captureInput.shape.text);
  const description = $derived(job.listing?.description ?? "");
  const terms = $derived(job.listing?.terms ?? []);
  const skills = $derived(job.listing?.skills ?? []);
  const importState = $derived(job.import?.state ?? "");
  // svelte-ignore state_referenced_locally
  let adOpen = $state(job.import?.state === "failed" || !job.listing?.description);
  // svelte-ignore state_referenced_locally
  let sourcesOpen = $state(job.import?.state === "failed");
  let sheet = $state(false);
  let region = $state<HTMLDivElement>();
  let draft = $state("");

  const original = $derived(job.listing?.source?.url || job.snapshots.find((item) => item.url)?.url || "");
  const host = $derived.by(() => {
    try {
      return original ? new URL(original).hostname.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  });

  async function capture() {
    if (!draft.trim()) return;
    const submitted = draft;
    if (!(await form.send("capture", { text: submitted }))) return;
    if (draft === submitted) draft = "";
    // Taken over: the sheet closes, unless the user typed on.
    if (!draft) sheet = false;
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (draft.trim() || form.pending) event.preventDefault();
  }}
/>

{#if job.snapshots[0] && job.snapshots[1] && (job.snapshots[0].changes?.length || normalizedText(job.snapshots[0].text) !== normalizedText(job.snapshots[1].text))}
  <details class="listing-content" id="listing-changes">
    <summary class="listing-toggle"
      ><span class="listing-title">Änderungen am gespeicherten Anzeigentext</span><HeaderIcon
        name="chevron-down"
        size="md"
      /></summary
    >
    <div class="listing-body">
      <p class="helptext">
        Vergleich der Aufnahmen vom {formatDateTime(job.snapshots[1].capturedAt)} und {formatDateTime(
          job.snapshots[0].capturedAt,
        )}. Auch die Art der Erfassung kann Unterschiede verursachen.
      </p>
      {#if job.snapshots[0].changes?.length}
        <ul>
          {#each job.snapshots[0].changes as change}<li>{change}</li>{/each}
        </ul>
      {/if}
      <TextChanges before={job.snapshots[1].text} after={job.snapshots[0].text} />
    </div>
  </details>
{/if}

<details class="listing-content" id="description" bind:open={adOpen}>
  <summary class="listing-toggle"
    ><span class="listing-title">Originalanzeige</span><span class="listing-hint text-meta"
      >{adOpen ? "Einklappen" : "Ausklappen"}</span
    ><HeaderIcon name="chevron-down" size="md" /></summary
  >
  <div class="listing-body">
    {#if description}
      {#if skills.length}<p class="helptext">Grün markiert: was zu deinem Profil passt.</p>{/if}
      <div id="desc-text" class="description" role="region" aria-label="Gespeicherte Stellenanzeige" bind:this={region}>
        <!-- Sanitised and marked on the server for every render (features/jobs/sanitize.ts sanitizeMarked). -->
        {@html description}
      </div>
      {#if original}<div class="l-cluster-center">
          <a class="original" href={original} target="_blank" rel="noopener noreferrer"
            >{host ? `Auf ${host} öffnen` : "Original öffnen"}</a
          >
        </div>{/if}
    {:else}<p class="helptext">Noch kein Anzeigentext gespeichert.</p>{/if}
    <details id="sources" class="sources" bind:open={sourcesOpen}>
      <summary>Quellen</summary>
      {#if job.listing?.source}{@const source = job.listing.source}
        <p class="provenance">
          Inhalte{job.listing.parserVersion !== null ? ` mit Parser v${job.listing.parserVersion}` : ""}{job.listing
            .llmModel
            ? ` und LLM (${job.listing.llmModel})`
            : ""} aus {#if source.url}<a href={source.url} target="_blank" rel="noopener noreferrer"
              >{source.title || source.url}</a
            >{:else}eingefügtem Text{/if} am
          <time datetime={job.listing.analysedAt.toISOString()}>{formatDateTime(job.listing.analysedAt)}</time>
          extrahiert. Quelle erfasst am
          <time datetime={source.capturedAt.toISOString()}>{formatDateTime(source.capturedAt)}</time>.
        </p>{/if}
      {#if job.listing?.error}<StatusMessage kind="error">Die Analyse enthält Fehler: {job.listing.error}</StatusMessage
        >{/if}
      {#if importState === "pending" || importState === "fetching"}<p role="status">
          Der Link ist gespeichert. Die Anzeige wird im Hintergrund geladen.
        </p>
      {:else if importState === "failed"}<StatusMessage kind="error">
          Die Bewerbung ist gespeichert, aber die Anzeige konnte nicht geladen werden.
        </StatusMessage>
        <p>{job.import?.error}</p>
        <form method="post" action="?/retry" use:enhance={form.submit}>
          <RetryButton type="submit" busy={form.pending} label="Anzeige erneut laden" />
        </form>{/if}
      {#each job.snapshots as snapshot (snapshot.id)}<details class="snapshot">
          <summary
            ><time datetime={snapshot.capturedAt.toISOString()}>{formatDateTime(snapshot.capturedAt)}</time>: {snapshot.title ||
              snapshot.url ||
              "Eingefügter Text"}</summary
          >{#if snapshot.url}<a href={snapshot.url} target="_blank" rel="noopener noreferrer">Quelle öffnen</a>{/if}
          <pre>{snapshot.text || "(kein Text erfasst)"}</pre>
        </details>{:else}<p class="helptext">Keine Seiten erfasst.</p>{/each}
      <Button size="small" aria-haspopup="dialog" onclick={() => (sheet = true)}
        ><HeaderIcon name="plus" />Anzeigentext einfügen</Button
      >
    </details>
    {#if form.pending}<StatusMessage>Wird gespeichert …</StatusMessage>{/if}
    {#if !sheet && form.rest()}<StatusMessage kind="error">{form.rest()}</StatusMessage>{/if}
  </div>
</details>
<TermPopup {region} {terms} />
<EditSheet
  id="listing-source"
  open={sheet}
  heading="Anzeigentext einfügen"
  busy={form.pending}
  error={form.rest(["text"])}
  canSave={Boolean(draft.trim())}
  saveLabel="Text speichern"
  onsave={() => void capture()}
  onclose={() => (sheet = false)}
>
  <Field
    id="listing-text"
    label="Anzeigentext"
    help="Kopiere den Text aus der Anzeige, wenn der Abruf nicht klappt oder eine Anmeldung nötig ist."
    errors={form.errors.text}
  >
    <textarea
      id="listing-text"
      name="text"
      rows="12"
      maxlength={textLimit}
      required
      placeholder=" "
      aria-invalid={Boolean(form.errors.text)}
      bind:value={draft}></textarea>
  </Field>
</EditSheet>

<style>
  .listing-content {
    min-width: 0;
  }
  /* Never name these ad-title, ad-hint or ad-body: ad blockers (EasyList) hide those on every site. */
  .listing-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 48px;
    font-size: var(--text-ui);
    font-weight: 600;
    color: var(--ink);
    list-style: none;
  }
  .listing-toggle::-webkit-details-marker {
    display: none;
  }
  .listing-title {
    flex: 1;
  }
  .listing-hint {
    font-weight: 500;
  }
  .listing-toggle :global(svg.lucide) {
    color: var(--grey);
    transition: transform 0.15s;
  }
  .listing-content[open] > .listing-toggle :global(svg.lucide) {
    transform: rotate(180deg);
  }
  .listing-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-bottom: var(--space-1);
  }
  .original {
    font-size: var(--text-small);
    font-weight: 600;
    text-underline-offset: 3px;
  }
  .description {
    color: var(--ink-soft);
    font-size: var(--text-ui);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .description :global(:is(h1, h2, h3)) {
    margin: var(--space-4) 0 var(--space-2);
    color: var(--ink);
  }
  .description :global(:is(p, ul, ol)) {
    margin-block: var(--space-2);
  }
  .description :global(.term) {
    color: inherit;
    font: inherit;
    text-decoration: underline dotted;
    text-underline-offset: 3px;
    cursor: help;
  }
  .description :global(mark.skill) {
    background: var(--marker-soft);
    color: inherit;
  }
  /* Key passages always marked, boilerplate always faded. */
  .description :global(.key) {
    background: var(--marker-soft);
  }
  /* Faded by colour, not opacity: --grey keeps AA contrast in both schemes (opacity 0.6 gave 3.5:1). */
  .description :global(.boiler) {
    color: var(--grey);
  }
  .provenance {
    color: var(--grey);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  .sources {
    display: grid;
    min-width: 0;
    padding-top: var(--space-3);
    border-top: 1px solid var(--line);
  }
  .sources > summary {
    font-weight: 600;
    color: var(--grey);
  }
  .sources[open] > :not(summary) {
    margin-top: var(--space-3);
  }
  .sources form {
    display: contents;
  }
  .snapshot {
    min-width: 0;
  }
  .snapshot > summary {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: var(--text-meta);
    max-height: 420px;
    overflow: auto;
    padding: var(--space-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  @media (prefers-reduced-motion: reduce) {
    .listing-toggle :global(svg.lucide) {
      transition: none;
    }
  }
</style>
