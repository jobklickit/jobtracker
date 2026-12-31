<script lang="ts">
  /* The explanation of a term the digest explains: the ad's description (`region`) holds
     <button class="term" data-term="i"> from the server; hovering or focusing one peeks at terms[i], a click pins it
     (focus moves into it) until Escape, "Schließen" or a click elsewhere returns. New terms close it. */
  import { tick } from "svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { AdTerm } from "../../server/features/analysis/summary-page.ts";

  let { region, terms }: { region: HTMLElement | undefined; terms: AdTerm[] } = $props();

  let term = $state<AdTerm | null>(null);
  let pinned = false;
  let restoring = false;
  let termButton: HTMLElement | null = null;
  let popup = $state<HTMLDivElement>();
  let left = $state(12);
  let top = $state(12);

  function show(event: Event, pin = false) {
    const button = (event.target as Element | null)?.closest<HTMLElement>(".term");
    if (restoring || !button || !region?.contains(button)) return;
    const item = terms[Number(button.dataset.term)];
    if (!item || (pinned && !pin)) return;
    termButton = button;
    term = item;
    pinned = pin;
    if (pin) void tick().then(() => popup?.focus({ preventScroll: true }));
    const rect = button.getBoundingClientRect();
    left = Math.max(12, Math.min(rect.left, window.innerWidth - 350));
    top = Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 320));
  }

  function hide(restore = false) {
    term = null;
    pinned = false;
    if (!restore) return;
    // Back on its term, without peeking at it again.
    restoring = true;
    termButton?.focus({ preventScroll: true });
    restoring = false;
  }

  // Delegated: the buttons come from {@html}.
  $effect(() => {
    const node = region;
    if (!node) return;
    const click = (event: Event) => show(event, true);
    const peek = (event: Event) => show(event);
    const unpeek = () => {
      if (!pinned) hide();
    };
    node.addEventListener("click", click);
    node.addEventListener("mouseover", peek);
    node.addEventListener("focusin", peek);
    node.addEventListener("mouseout", unpeek);
    node.addEventListener("focusout", unpeek);
    return () => {
      node.removeEventListener("click", click);
      node.removeEventListener("mouseover", peek);
      node.removeEventListener("focusin", peek);
      node.removeEventListener("mouseout", unpeek);
      node.removeEventListener("focusout", unpeek);
    };
  });

  // A click elsewhere closes it; Escape closes it and returns to its term.
  $effect(() => {
    const click = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (term && !target?.closest(".term") && !popup?.contains(target)) hide();
    };
    const key = (event: KeyboardEvent) => {
      if (term && event.key === "Escape") hide(true);
    };
    document.addEventListener("click", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("click", click);
      document.removeEventListener("keydown", key);
    };
  });

  // New page data: an open explanation may no longer match its button.
  $effect(() => {
    void terms;
    hide();
  });
</script>

{#if term}<div
    bind:this={popup}
    class="explanation"
    tabindex="-1"
    role="dialog"
    aria-label={term.term}
    style:left="{left}px"
    style:top="{top}px"
    style:max-height="calc(100dvh - {top + 12}px)"
  >
    <div class="l-row-between">
      <strong>{term.term}</strong><Button icon type="button" aria-label="Schließen" onclick={() => hide(true)}
        ><HeaderIcon name="x" /></Button
      >
    </div>
    <p class="label">Bedeutung</p>
    <p>{term.meaning}</p>
    <p class="label">In dieser Stelle (Einschätzung)</p>
    <p>{term.inRole}</p>
    <p class="helptext">Gespeicherte Erklärung der KI. „Einschätzung“ ist ihre Deutung.</p>
  </div>{/if}

<style>
  .explanation {
    position: fixed;
    z-index: 100;
    width: min(340px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    overflow: auto;
    padding: var(--space-4);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--paper);
    box-shadow: var(--shadow-lg);
  }
  .explanation p {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .label {
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 700;
    text-transform: uppercase;
  }
</style>
