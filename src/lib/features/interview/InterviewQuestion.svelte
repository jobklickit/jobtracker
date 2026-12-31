<script lang="ts">
  /* One row of the Gespräch tab's question lists: a collapsible with
     the question (and the "Vorbereitet" badge); open, a likely question shows its hint ("Beleg aus deinem Profil:"
     or "Tipp:"), the answer notes (saved 600 ms after typing and on leaving the field), "Als vorbereitet markieren"
     and Entfernen; a question to them only its note. Local state: the typed notes not yet saved. */
  import { onDestroy, untrack } from "svelte";
  import type { InterviewItem } from "#lib/server/features/interview/queries.ts";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { Evidence } from "./evidence.ts";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let {
    item,
    evidence,
    writer,
    textMax,
  }: { item: InterviewItem; evidence: Evidence | null; writer: InterviewWriter; textMax: number } = $props();

  let text = $state(untrack(() => item.answer));
  let saved = $state(untrack(() => item.answer));
  let status = $state("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<boolean> | null = null;

  // A saved answer from elsewhere (another tab, a reload) replaces the field unless it holds unsaved typing.
  $effect(() => {
    const current = item.answer;
    untrack(() => {
      if (text === saved) text = current;
      saved = current;
    });
  });

  const hint = $derived(
    evidence
      ? {
          label: "Beleg aus deinem Profil:",
          text: `${evidence.evidence}${evidence.source ? ` (${evidence.source})` : ""}`,
        }
      : item.tip
        ? { label: "Tipp:", text: item.tip }
        : item.source === "user"
          ? { label: "Tipp:", text: "Eigene Frage. Notier dir unten deine Stichpunkte." }
          : null,
  );

  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    if (flight) await flight;
    if (text === saved) return true;
    const submitted = text;
    status = "Wird gespeichert …";
    flight = writer.run("answer", { id: item.id, answer: submitted }, { refresh: false }).then((result) => {
      if (result.ok) saved = submitted;
      status = result.ok
        ? text === submitted
          ? "Gespeichert"
          : "Wird automatisch gespeichert …"
        : "Nicht gespeichert. Bitte erneut versuchen.";
      return result.ok;
    });
    const ok = await flight;
    flight = null;
    return ok && text !== saved ? flush() : ok;
  }

  function changed() {
    status = "Wird automatisch gespeichert …";
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), 600);
  }

  async function remove() {
    if ((item.answer.trim() || text.trim()) && !window.confirm("Diese Frage mit deinen Stichpunkten entfernen?"))
      return;
    await writer.run("itemDelete", { id: item.id });
  }

  onDestroy(() => clearTimeout(timer));
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (text !== saved) event.preventDefault();
  }}
/>
<details class="iw-q" id="interview-item-{item.id}">
  <summary
    ><span class="iw-q-text"
      >{item.prompt}{#if item.source === "ai"}<span class="visually-hidden">, von der KI vorgeschlagen</span>{/if}</span
    >{#if item.kind === "question" && item.prepared}<span class="iw-ready pill"
        ><HeaderIcon name="check" size="xs" />Vorbereitet</span
      >{/if}<span class="iw-chevron"><HeaderIcon name="chevron-down" size="md" /></span></summary
  >
  <div class="iw-q-body">
    {#if item.kind === "question" && hint}<p class="iw-hint callout">
        <strong>{hint.label}</strong>
        {hint.text}{#if evidence}<span class="visually-hidden"> – zur Anforderung „{evidence.name}“</span>{/if}
      </p>{/if}
    <label class="visually-hidden" for="interview-answer-{item.id}"
      >{item.kind === "question" ? "Deine Stichpunkte zu" : "Notiz zu"} {item.prompt}</label
    ><textarea
      id="interview-answer-{item.id}"
      rows="2"
      maxlength={textMax}
      placeholder={item.kind === "question" ? "Deine Stichpunkte für die Antwort" : "Notiz zur Antwort"}
      bind:value={text}
      oninput={changed}
      onblur={() => void flush()}></textarea>
    <div class="l-cluster-center">
      {#if item.kind === "question"}<Button
          size="small"
          variant={item.prepared ? "default" : "ink"}
          aria-pressed={item.prepared}
          disabled={writer.pending}
          onclick={() => void writer.run("itemState", { id: item.id, flag: "prepared", value: !item.prepared })}
          >{#if item.prepared}<HeaderIcon name="check" />Vorbereitet{:else}Als vorbereitet markieren{/if}</Button
        >{/if}<Button size="small" disabled={writer.pending} onclick={() => void remove()}>Entfernen</Button><span
        class="text-meta"
        role="status">{status}</span
      >
    </div>
  </div>
</details>

<style>
  .iw-q {
    border-top: 1px solid var(--line-soft);
  }
  .iw-q > summary {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 48px;
    padding: var(--space-3) 0;
    list-style: none;
    cursor: pointer;
  }
  .iw-q > summary::-webkit-details-marker {
    display: none;
  }
  .iw-q-text {
    flex: 1;
    min-width: 0;
    font-size: var(--text-ui);
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .iw-ready {
    flex: none;
    gap: var(--space-1);
    height: 24px;
    padding: 0 var(--space-2);
    background: var(--marker);
    color: var(--on-marker);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  .iw-ready :global(svg.lucide) {
    stroke-width: 3.4;
  }
  .iw-chevron {
    display: inline-flex;
    flex: none;
    color: var(--hollow-strong);
    transition: transform 0.15s;
  }
  .iw-q[open] .iw-chevron {
    transform: rotate(180deg);
  }
  .iw-q-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 0 0 var(--space-4);
  }
  .iw-hint {
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  .iw-q-body textarea {
    width: 100%;
    min-height: 0;
    padding: var(--space-3) var(--space-4);
    border: 0;
    border-radius: var(--radius);
    background: var(--surface);
    resize: vertical;
  }
  @media (prefers-reduced-motion: reduce) {
    .iw-chevron {
      transition: none;
    }
  }
</style>
