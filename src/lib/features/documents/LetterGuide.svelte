<script lang="ts">
  /* The letter's panel cards: the Aufbau checklist (the outline is the editor's
     state, so a tick autosaves) and "Belege einbauen" from the Profil-Abgleich. */
  import type { DocumentsData } from "#lib/server/features/documents/queries.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { PARTS } from "../../copy/documents.ts";
  import type { DocumentEditor } from "./editor.svelte.ts";
  import { mentioned } from "./present.ts";

  let { data, editor }: { data: DocumentsData; editor: DocumentEditor } = $props();

  const openEvidence = $derived(data.evidence.filter((item) => !mentioned(item, editor.text)));
  const retrying = $derived(Boolean(editor.retry[String(editor.selected)]));

  function toggle(key: string) {
    const done = editor.outline.includes(key);
    editor.outline = done
      ? editor.outline.filter((item) => item !== key)
      : PARTS.map((part) => part.key).filter((item) => item === key || editor.outline.includes(item));
    editor.changed();
  }
</script>

<section class="panel-card paper-card l-stack" aria-labelledby="outline-title">
  <div class="panel-head l-row-between">
    <h2 id="outline-title" class="title-card">Aufbau</h2>
    <span class="panel-count text-meta">{editor.outline.length} von {PARTS.length}</span>
  </div>
  <ul class="outline l-list">
    {#each PARTS as part (part.key)}
      {@const done = editor.outline.includes(part.key)}
      <li>
        <button type="button" class="outline-item" aria-pressed={done} onclick={() => toggle(part.key)}
          ><span class="tick" aria-hidden="true"
            >{#if done}<HeaderIcon name="check" size="xs" />{/if}</span
          ><span class="outline-copy"
            ><span class="outline-name">{part.label}</span><span class="outline-hint text-meta">{part.hint}</span></span
          ></button
        >
      </li>
    {/each}
  </ul>
  <p class="text-meta">
    {#if data.canGenerate}Hak ab, was dein Brief schon hat. Offene Teile schreibst du direkt im Brief.{:else}Hak ab, was
      dein Brief schon hat. Für KI-Entwürfe unter <a href="/settings#ai-own">Einstellungen</a> einen eigenen API-Key eintragen.{/if}
  </p>
</section>
<section class="panel-card has-ki paper-card l-stack" aria-labelledby="evidence-title">
  <h2 id="evidence-title" class="title-card">Belege einbauen</h2>
  {#if data.evidence.length && data.canGenerate}<AiTag />{/if}
  {#if !data.evidence.length}<p class="text-meta">
      Sobald <a href="#passung">„Passt die Stelle zu dir?“</a> Belege aus deinem Profil gefunden hat, kannst du sie hier in
      den Brief einbauen.
    </p>{:else if !openEvidence.length}<p class="text-meta">Alle gefundenen Belege stehen schon im Brief.</p>{:else}
    <p class="text-meta">Aus der Passung: was im Brief noch fehlt.</p>
    <div class="evidence l-cluster">
      {#each openEvidence as item (item.name)}<button
          class="evidence-chip pill pill-grey"
          type="button"
          title={[item.source, item.evidence].filter(Boolean).join(": ")}
          disabled={editor.pending || editor.autosaving || !(data.canGenerate || retrying)}
          onclick={() => void editor.command("paragraph", { mode: "evidence", evidence: item.name })}
          >+ {item.name}</button
        >{/each}
    </div>
  {/if}
</section>

<style>
  .panel-card {
    position: relative;
    gap: var(--space-3);
  }
  /* AI content: the KI pill top-right. */
  .panel-card.has-ki > :global(.ai-tag) {
    position: absolute;
    top: var(--space-6);
    right: var(--space-6);
  }
  .panel-card.has-ki > .text-meta {
    padding-right: var(--space-12);
  }
  .outline-item {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    width: 100%;
    padding: var(--space-2) 0;
    color: var(--ink);
    font-size: var(--text-small);
    text-align: left;
  }
  .tick {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 22px;
    height: 22px;
    border: 2px solid var(--hollow);
    border-radius: var(--radius-pill);
    background: var(--paper);
    color: var(--marker);
  }
  .outline-item[aria-pressed="true"] .tick {
    border-color: var(--fill);
    background: var(--fill);
  }
  .outline-item:hover .tick {
    border-color: var(--edge);
  }
  .tick :global(svg.lucide) {
    stroke-width: 3;
  }
  .outline-copy {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .outline-name {
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .evidence-chip {
    max-width: 100%;
    min-height: var(--control-compact);
    padding: var(--space-1) var(--space-4);
    text-align: left;
  }
  .evidence-chip:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
  @media (max-width: 760px) {
    .outline-item,
    .evidence-chip {
      min-height: var(--control);
    }
    .panel-card.has-ki > :global(.ai-tag) {
      top: var(--space-5);
      right: var(--space-5);
    }
  }
</style>
