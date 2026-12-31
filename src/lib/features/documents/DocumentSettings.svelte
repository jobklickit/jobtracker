<script lang="ts">
  /* The panel's settings card and the version line under it. One row each;
     opening a row shows its field. Every value is the editor's state, so a change autosaves with the document;
     Schreibstil, Eigene Hinweise and PDF-Schrift are the profile's and shared by every document. */
  import UsersRound from "@lucide/svelte/icons/users-round";
  import type { JobDocument } from "#lib/server/features/documents/queries.ts";
  import type { PageContact } from "#lib/server/features/jobs/page.ts";
  import TextChanges from "../../ui/TextChanges.svelte";
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import Select from "../../ui/Select.svelte";
  import { formatDateTime } from "../../ui/dates.ts";
  import { FONT_CHOICES, LANGUAGE_CHOICES, STYLE_CHOICES } from "../../copy/documents.ts";
  import Contacts from "../jobs/Contacts.svelte";
  import { contactLabel as labelOf } from "../jobs/present.ts";
  import type { DocumentEditor } from "./editor.svelte.ts";
  import { ownTarget, preview } from "./present.ts";

  let {
    current,
    editor,
    contacts,
    contactLabel,
    target,
    limits,
  }: {
    current: JobDocument;
    editor: DocumentEditor;
    contacts: PageContact[];
    contactLabel: string;
    target: number;
    limits: { notes: number };
  } = $props();

  let compare = $state("");
  let versionMenu = $state<{ close(restoreFocus?: boolean): void }>();
  const labelFor = (choices: readonly { value: string; label: string }[], value: string) =>
    choices.find((choice) => choice.value === value)?.label || value;
  const people = $derived([
    { value: "", label: "Keine Ansprechperson" },
    ...contacts.map((person) => ({
      value: String(person.id),
      label: `${labelOf(person)}${person.role ? `, ${person.role}` : ""}`,
    })),
  ]);
</script>

{#snippet row(label: string, value: string)}
  <summary class="setting-summary"
    ><span class="setting-key">{label}</span><span class="setting-value">{value}</span><HeaderIcon
      name="chevron-right"
      size="md"
    /></summary
  >
{/snippet}

<section class="panel-card settings paper-card l-stack" aria-labelledby="settings-title">
  <h2 id="settings-title" class="visually-hidden">Einstellungen</h2>
  {#if current.kind === "letter"}
    <details class="setting">
      {@render row("Schreibstil", labelFor(STYLE_CHOICES, editor.style))}
      <div class="field">
        <label for="document-style">Schreibstil</label><Select
          id="document-style"
          options={STYLE_CHOICES}
          value={editor.style}
          onchange={(event) => {
            editor.style = event.currentTarget.value;
            editor.changed();
          }}
        />
      </div>
    </details>
    <details class="setting">
      {@render row("Eigene Hinweise", editor.notes.trim() || "Keine")}
      <div class="field">
        <label for="document-writing-notes">Eigene Hinweise</label><textarea
          id="document-writing-notes"
          bind:value={editor.notes}
          maxlength={limits.notes}
          oninput={() => editor.changed()}
          rows="4"
          placeholder="Was soll im Text berücksichtigt werden? Zum Beispiel „300 Wörter“."></textarea>
      </div>
    </details>
  {/if}
  <details class="setting">
    {@render row("Länge", target ? `ca. ${target} Wörter` : "Ohne Ziel")}
    <div class="field">
      <label for="document-word-target">Ziel in Wörtern</label><input
        id="document-word-target"
        type="number"
        inputmode="numeric"
        min="50"
        max="2000"
        step="10"
        value={editor.wordTarget ?? ""}
        placeholder={target ? String(target) : ""}
        onchange={(event) => {
          editor.wordTarget = ownTarget(event.currentTarget.value);
          event.currentTarget.value = editor.wordTarget === null ? "" : String(editor.wordTarget);
          editor.changed();
        }}
      /><span class="text-meta"
        >{current.kind === "letter"
          ? "Leer lassen für den Standard (ca. eine Seite oder die Länge aus deinen Hinweisen). Die KI schreibt auf dieses Ziel hin."
          : "Nur zur Orientierung neben dem Wortzähler."}</span
      >
    </div>
  </details>
  {#if current.kind !== "text"}<details class="setting">
      {@render row("Ansprechperson", contactLabel || "Keine")}
      <div class="field">
        <label for="letter-contact">Ansprechperson</label><Select
          id="letter-contact"
          options={people}
          value={editor.contact}
          onchange={(event) => {
            editor.contact = event.currentTarget.value;
            editor.changed();
          }}
        />
      </div>
      <details class="letter-contact-details">
        <summary class="btn btn-small"><UsersRound class="lucide" aria-hidden="true" />Kontakte verwalten</summary>
        <div class="letter-contacts">
          <Contacts {contacts} instance="documents" showHeading={false} />
        </div>
      </details>
    </details>
    <details class="setting">
      {@render row("PDF-Schrift", labelFor(FONT_CHOICES, editor.font))}
      <div class="field">
        <label for="document-font">PDF-Schriftart</label><Select
          id="document-font"
          options={FONT_CHOICES}
          value={editor.font}
          onchange={(event) => {
            editor.font = event.currentTarget.value;
            editor.changed();
          }}
        /><span class="text-meta">Gilt für das exportierte PDF.</span>
      </div>
    </details>{/if}
  <details class="setting">
    {@render row(
      "Sprache",
      editor.language ? labelFor(LANGUAGE_CHOICES, editor.language) : "Automatisch (wie Anzeige)",
    )}
    <div class="field">
      <label for="document-language">Sprache</label><Select
        id="document-language"
        options={LANGUAGE_CHOICES}
        value={editor.language}
        onchange={(event) => editor.pickLanguage(event.currentTarget.value)}
      /><span class="text-meta"
        >„Automatisch“ folgt der Stellenanzeige. Der Betreff folgt der Sprache, solange du ihn nicht selbst änderst.
        Beim Umschreiben wird auch der Text übersetzt.</span
      >
    </div>
  </details>
</section>
<div class="doc-version text-meta">
  <ActionMenu
    class="doc-versions"
    label="Version {current.versions.length + 1}, {formatDateTime(current.updatedAt)}"
    triggerClass="version-trigger"
    bind:this={versionMenu}
    ><div class="document-menu">
      <p class="doc-menu-title">Frühere Fassung wiederherstellen</p>
      <span class="document-menu-action current">Version {current.versions.length + 1}, aktuell</span>
      {#each current.versions as version, index (version.id)}<button
          class="document-menu-action version"
          type="button"
          disabled={editor.pending}
          onclick={() => {
            versionMenu?.close();
            void editor.command("restore", { version: version.id });
          }}
          ><span
            >Version {current.versions.length - index},
            <time datetime={version.createdAt.toISOString()}>{formatDateTime(version.createdAt)}</time></span
          ><span class="version-preview">{preview(version.text)}</span></button
        >{:else}<p class="text-meta">Noch keine früheren Versionen.</p>{/each}
    </div></ActionMenu
  >
  <span class="text-meta">Frühere Fassungen bleiben erhalten.</span>
</div>

{#if current.versions.length}
  <details class="version-comparison text-meta">
    <summary>Mit dem Entwurf vergleichen</summary>
    <Select
      aria-label="Frühere Fassung"
      value={compare}
      onchange={(event) => (compare = event.currentTarget.value)}
      options={[
        { value: "", label: "Letzte gespeicherte Vorversion" },
        ...current.versions.slice(1).map((version, index) => ({
          value: String(version.id),
          label: "Version " + (current.versions.length - index - 1) + ", " + formatDateTime(version.createdAt),
        })),
      ]}
    />
    <TextChanges
      before={(current.versions.find((v) => String(v.id) === compare) ?? current.versions[0])?.text ?? ""}
      after={editor.text}
    />
  </details>
{/if}

<style>
  .panel-card {
    position: relative;
    gap: var(--space-3);
  }
  /* Settings: one row each; opening a row shows its field. */
  .settings {
    gap: 0;
    padding-block: var(--space-2);
  }
  .setting + .setting {
    border-top: 1px solid var(--line-soft);
  }
  .setting-summary {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 52px;
    font-size: var(--text-small);
    list-style: none;
    cursor: pointer;
  }
  .setting-summary::-webkit-details-marker {
    display: none;
  }
  .setting-key {
    flex: none;
    width: 110px; /* fits "Ansprechperson" */
    color: var(--grey);
    overflow-wrap: anywhere;
  }
  .setting-value {
    flex: 1;
    min-width: 0;
    padding-block: var(--space-2);
    font-weight: 600;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .setting-summary :global(svg.lucide) {
    flex: none;
    color: var(--hollow-strong);
    transition: transform 0.15s;
  }
  .setting[open] > .setting-summary :global(svg.lucide) {
    transform: rotate(90deg);
  }
  .setting > .field {
    margin: 0 0 var(--space-3);
  }
  .letter-contact-details {
    margin-bottom: var(--space-3);
  }
  .letter-contact-details > summary {
    width: fit-content;
  }
  .letter-contacts {
    margin-top: var(--space-2);
  }
  .letter-contacts :global(.contact-list) {
    gap: var(--space-3);
    margin: var(--space-2) 0;
  }
  .letter-contacts :global(.contact-list :is(a, span, strong, .meta)) {
    font-size: var(--text-meta);
    overflow-wrap: anywhere;
  }
  /* "Version 3, …" under the panel: opens the earlier versions. */
  .doc-version {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1);
    margin: 0 var(--space-1);
  }
  .doc-version :global(.version-trigger) {
    color: var(--ink);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
    list-style: none;
    cursor: pointer;
  }
  .doc-version :global(.version-trigger::-webkit-details-marker) {
    display: none;
  }
  .doc-menu-title {
    margin: var(--space-2) var(--space-3) var(--space-1);
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  .document-menu {
    display: grid;
    width: min(280px, calc(100vw - 2 * var(--space-6)));
  }
  .document-menu > .text-meta {
    padding: var(--space-2) var(--space-3);
  }
  .document-menu-action {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: var(--control-small);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-tab);
    color: var(--ink);
    font-size: var(--text-small);
    text-align: left;
  }
  .document-menu-action:hover:not(:disabled) {
    background: var(--surface);
  }
  .document-menu-action:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .document-menu-action.current {
    color: var(--grey);
    cursor: default;
  }
  .document-menu-action.version {
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
  }
  .version-preview {
    width: 100%;
    overflow: hidden;
    color: var(--grey);
    font-size: var(--text-caption);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (prefers-reduced-motion: reduce) {
    .setting-summary :global(svg.lucide) {
      transition: none;
    }
  }
</style>
