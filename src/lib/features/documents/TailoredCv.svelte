<script lang="ts">
  /* "Lebenslauf": the profile's CV for this job. The AI
     only runs on a click ("Für diese Stelle anpassen"); each of its changes can be kept or dropped, and the paper
     follows. Back link and document tabs come from the document view so both share one shell. The CV comes with the
     page's load; every change is a documents action, then the load runs again. */
  import { invalidate } from "$app/navigation";
  import type { Snippet } from "svelte";
  import FileDown from "@lucide/svelte/icons/file-down";
  import type { TailoredCvView } from "#lib/server/features/documents/queries.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { CV_HEADINGS, CV_LAYOUT_CHOICES } from "../../copy/documents.ts";
  import { documentAction, refusal, type Fields } from "./actions.ts";
  import { NOT_SAVED } from "./editor.svelte.ts";

  let {
    jobId,
    cv: data,
    canGenerate,
    back,
    tabs,
  }: { jobId: number; cv: TailoredCvView; canGenerate: boolean; back: Snippet; tabs: Snippet } = $props();

  let busy = $state("");
  let error = $state("");

  const cv = $derived(data.cv);
  const headings = $derived(CV_HEADINGS[data.language] ?? CV_HEADINGS.de);
  const empty = $derived(!cv.experience.length && !cv.education.length && !cv.skills.length);
  const marked = (key: string) => cv.changed.includes(key);

  async function post(op: "cvTailor" | "cvToggle" | "cvSettings", fields: Fields = {}) {
    if (busy) return;
    busy = op;
    error = "";
    try {
      const result = await documentAction(jobId, op, fields);
      if (result.type !== "success") {
        error = refusal(result, NOT_SAVED);
        return;
      }
      await invalidate(`job:${jobId}`);
      const notice = result.data?.notice;
      if (op === "cvTailor" && typeof notice === "string" && notice) toast(notice);
    } finally {
      busy = "";
    }
  }
  const settings = (fields: Fields) => void post("cvSettings", fields);
</script>

<div class="cv-view l-stack">
  {@render back()}
  <div class="doc-top l-cluster-center">
    {@render tabs()}
    <span class="cv-status text-meta" aria-live="polite"
      >{#if busy}Wird gespeichert …{:else}<HeaderIcon size="sm" name="check" />Gespeichert{/if}, {data.useUpload
        ? "eigene PDF"
        : data.length === 1
          ? "1 Seite"
          : "2 Seiten"}</span
    >
    <Button variant="ink" href="/jobs/{jobId}/documents/cv/pdf" download
      ><FileDown class="lucide" aria-hidden="true" />PDF herunterladen</Button
    >
  </div>
  {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
  <div class="cv-body">
    {#if data.useUpload}
      <section class="cv-upload paper-card l-stack">
        <h2 class="title-card">Du verwendest deine eigene PDF</h2>
        <p class="helptext">
          Für diese Bewerbung lädst du „{data.upload}“ aus deinem Profil herunter, nicht den angepassten Lebenslauf.
        </p>
        <div class="cv-actions l-cluster">
          <Button size="small" href="/profile/cv">Ansehen</Button>
          <Button size="small" disabled={!!busy} onclick={() => settings({ use_upload: "false" })}
            >Angepassten Lebenslauf verwenden</Button
          >
        </div>
      </section>
    {:else if empty}
      <section class="cv-upload paper-card l-stack">
        <h2 class="title-card">Dein Bewerberprofil ist noch leer</h2>
        <p class="helptext">Der Lebenslauf entsteht aus deiner Erfahrung, Ausbildung und deinen Skills im Profil.</p>
        <div class="cv-actions l-cluster">
          <Button size="small" href="/profile">Profil öffnen</Button>
        </div>
      </section>
    {:else}
      <article class="cv" data-layout={data.layout} aria-label="Lebenslauf (Vorschau)">
        <header class="cv-head">
          <div>
            <h2 class="cv-name">{cv.name || "Dein Name"}</h2>
            {#if cv.headline}<div class="cv-headline" class:changed={marked("headline")}>{cv.headline}</div>{/if}
          </div>
          {#if cv.contacts.length}<div class="cv-contacts">
              {#each cv.contacts as line, index (index)}<div>{line}</div>{/each}
            </div>{/if}
        </header>
        {#if cv.summary}<h3>{headings.summary}</h3>
          <p class="cv-text" class:changed={marked("summary")}>{cv.summary}</p>{/if}
        {#each [["experience", cv.experience], ["education", cv.education]] as const as [kind, entries] (kind)}
          {#if entries.length}<h3>{headings[kind]}</h3>
            {#each entries as entry (entry.id)}<div class="cv-row" class:changed={entry.changed}>
                <div class="cv-when">{entry.when}</div>
                <div>
                  <strong>{entry.title}</strong>{#if entry.org}<div class="cv-org">{entry.org}</div>{/if}
                  {#if entry.description}<div>{entry.description}</div>{/if}
                </div>
              </div>{/each}
          {/if}
        {/each}
        {#if cv.skills.length}<h3>{headings.skills}</h3>
          <p class="cv-text" class:changed={marked("skills")}>{cv.skills.join(", ")}</p>{/if}
        {#if cv.languages.length}<h3>{headings.languages}</h3>
          <p class="cv-text">{cv.languages.join(", ")}</p>{/if}
      </article>
    {/if}

    <aside class="l-stack" aria-label="Lebenslauf anpassen">
      <section class="panel-card has-ki paper-card l-stack" aria-labelledby="cv-tailor-title">
        <AiTag />
        <h2 id="cv-tailor-title" class="title-card">
          {data.tailored ? "Für diese Stelle angepasst" : "Für diese Stelle anpassen"}
        </h2>
        <p class="text-meta">
          Aus deinem Bewerberprofil. Nichts erfunden, nur gewichtet, sortiert und gekürzt.{data.tailored
            ? " Grün markiert im Dokument."
            : ""}
        </p>
        {#if data.tailored}
          {#each data.changes as change (change.key)}
            <!-- On = the change is in the CV; off puts the profile's version back. -->
            <label class="change l-row">
              <span class="change-copy" class:dropped={!change.applied}>
                <span class="change-title">{change.title}</span>
                {#if change.why}<span class="change-why text-meta">{change.why}</span>{/if}
              </span>
              <input
                type="checkbox"
                role="switch"
                class="switch"
                checked={change.applied}
                disabled={!!busy}
                onchange={() => void post("cvToggle", { key: change.key })}
              />
            </label>
          {:else}<p class="text-meta">Die KI hat nichts geändert: dein Lebenslauf passt so.</p>{/each}
        {/if}
        {#if canGenerate}<Button
            variant={data.tailored ? "default" : "primary"}
            size={data.tailored ? "small" : "default"}
            ai
            busy={busy === "cvTailor"}
            disabled={!!busy || empty}
            onclick={() => void post("cvTailor")}>{data.tailored ? "Neu anpassen" : "Für diese Stelle anpassen"}</Button
          >{:else}<p class="text-meta">
            Für die Anpassung unter <a href="/settings#ai-own">Einstellungen</a> einen eigenen API-Key eintragen.
          </p>{/if}
      </section>

      <section class="panel-card settings paper-card l-stack" aria-labelledby="cv-layout-title">
        <h2 id="cv-layout-title" class="title-card">Layout</h2>
        <div class="segmented-tabs layouts" role="group" aria-label="Vorlage">
          {#each CV_LAYOUT_CHOICES as layout (layout.value)}<button
              type="button"
              aria-pressed={data.layout === layout.value}
              disabled={!!busy}
              onclick={() => settings({ layout: layout.value })}>{layout.label}</button
            >{/each}
        </div>
        <label class="setting-row l-row" for="cv-length"
          ><span class="setting-key">Länge</span><select
            id="cv-length"
            value={String(data.length)}
            disabled={!!busy}
            onchange={(event) => settings({ length: event.currentTarget.value })}
            ><option value="1">1 Seite (Ziel)</option><option value="2">2 Seiten (Ziel)</option></select
          ></label
        >
        <label class="setting-row l-row" for="cv-language"
          ><span class="setting-key">Sprache</span><select
            id="cv-language"
            value={data.language}
            disabled={!!busy}
            onchange={(event) => settings({ language: event.currentTarget.value })}
            ><option value="de">Deutsch</option><option value="en">Englisch</option></select
          ></label
        >
        <p class="text-meta">
          Länge und Sprache gelten für die nächste Anpassung. Überschriften und PDF folgen sofort.
        </p>
      </section>

      <section class="panel-card paper-card l-stack" aria-labelledby="cv-base-title">
        <h2 id="cv-base-title" class="title-card">Grundlage</h2>
        <p class="text-meta">Änderungen hier gelten nur für diese Bewerbung. Dein Profil bleibt, wie es ist.</p>
        <div class="cv-actions l-cluster">
          <Button variant="soft" size="small" href="/profile">Profil öffnen</Button>
          {#if data.upload && !data.useUpload}<Button
              variant="quiet"
              size="small"
              disabled={!!busy}
              onclick={() => settings({ use_upload: "true" })}>Eigene PDF stattdessen</Button
            >{/if}
        </div>
      </section>
    </aside>
  </div>
</div>

<style>
  .doc-top {
    gap: var(--space-2) var(--space-3);
    min-width: 0;
  }
  .cv-status {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    margin-left: auto;
    white-space: nowrap;
  }
  .cv-body {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
    align-items: start;
    gap: var(--space-4);
  }
  /* The CV as a sheet; layouts as in features/documents/cv.typ (the PDF). Its typography imitates the printed
     document and stays its own. */
  .cv {
    --cv-accent: var(--ink);
    min-width: 0;
    padding: var(--space-16);
    border-radius: var(--radius-lg);
    background: var(--paper);
    box-shadow:
      0 1px 2px rgb(12 13 11 / 0.04),
      0 16px 40px rgb(12 13 11 / 0.05);
    color: var(--ink-soft);
    font-size: var(--text-small);
    line-height: 1.6;
  }
  .cv[data-layout="modern"] {
    --cv-accent: var(--marker-strong);
  }
  .cv[data-layout="kompakt"] {
    padding: var(--space-6) var(--space-8);
    font-size: var(--text-meta);
    line-height: 1.45;
  }
  .cv-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-4);
    padding-bottom: var(--space-3);
    border-bottom: 3px solid var(--cv-accent);
  }
  /* An h2 (the sections below are h3): the layout's font, not the app's headings'. */
  .cv-name {
    font-family: inherit;
    color: var(--ink);
    font-size: 28px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  .cv-headline {
    margin-top: var(--space-1);
    color: var(--ink);
    font-weight: 600;
  }
  .cv-row strong {
    color: var(--ink);
  }
  .cv-org {
    color: var(--grey);
    font-size: var(--text-meta);
  }
  .cv-contacts {
    color: var(--grey);
    font-size: var(--text-caption);
    text-align: right;
    overflow-wrap: anywhere;
  }
  .cv h3 {
    margin: var(--space-4) 0 var(--space-2);
    padding-bottom: var(--space-1);
    border-bottom: 1px solid var(--line);
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .cv[data-layout="modern"] h3 {
    color: var(--ink);
    font-size: var(--text-small);
    letter-spacing: 0;
    text-transform: none;
  }
  .cv-row {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: var(--space-3);
    margin-top: var(--space-2);
  }
  .cv-when {
    padding-top: var(--space-half);
    color: var(--grey);
    font-size: var(--text-meta);
  }
  /* What the tailoring changed: a soft lime mark, as long as the change is kept. */
  .changed {
    margin-inline: calc(-1 * var(--space-1));
    padding-inline: var(--space-1);
    border-radius: var(--radius-sm);
    background: var(--marker-soft);
    color: var(--ink);
  }
  .cv-upload {
    gap: var(--space-3);
  }
  .cv-actions :global(.btn) {
    border-radius: var(--radius-pill);
  }
  .panel-card {
    position: relative;
    gap: var(--space-3);
  }
  .panel-card.has-ki > :global(.ai-tag) {
    position: absolute;
    top: var(--space-6);
    right: var(--space-6);
  }
  .panel-card.has-ki > :is(h2, .text-meta) {
    padding-right: var(--space-12);
  }
  .panel-card > :global(.btn) {
    align-self: flex-start;
  }
  .change {
    padding: var(--space-2) 0;
  }
  .change + .change {
    border-top: 1px solid var(--line-soft);
  }
  .change-copy {
    flex: 1;
    min-width: 0;
  }
  .change-title,
  .change-why {
    display: block;
  }
  .change-title {
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .change-copy.dropped .change-title {
    color: var(--grey);
  }
  .layouts {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .layouts > button {
    padding-inline: var(--space-2);
  }
  .panel-card.settings {
    gap: 0;
  }
  .panel-card.settings h2 {
    padding-bottom: var(--space-2);
  }
  .panel-card.settings .layouts {
    margin-bottom: var(--space-2);
  }
  .setting-row {
    min-height: 52px;
    border-top: 1px solid var(--line-soft);
    font-size: var(--text-small);
  }
  .setting-key {
    flex: none;
    width: 112px;
    color: var(--grey);
  }
  .setting-row select {
    flex: 1;
    min-width: 0;
    min-height: var(--control-compact);
    padding-block: 0;
    font-size: var(--text-small);
  }
  .panel-card.settings > .text-meta {
    padding-top: var(--space-2);
    border-top: 1px solid var(--line-soft);
  }
  @media (max-width: 760px) {
    .cv-body {
      grid-template-columns: minmax(0, 1fr);
    }
    .cv-status {
      margin-left: 0;
    }
    .cv {
      padding: var(--space-6) var(--space-5);
    }
    .panel-card.has-ki > :global(.ai-tag) {
      top: var(--space-5);
      right: var(--space-5);
    }
    .cv-row {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-half);
    }
    .cv-head {
      flex-direction: column;
      align-items: flex-start;
    }
    .cv-contacts {
      text-align: left;
    }
    .layouts button,
    .setting-row select {
      min-height: var(--control);
    }
  }
</style>
