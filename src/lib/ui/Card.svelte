<script lang="ts">
  /* The one card with a head (docs/backlog.md, "One Card component"): a paper, flat or ink surface; a head with the
     title, the KI tag, pills and actions; an optional description line; the body, or the empty state.

       <Card title="Anforderungen" size="small" level={3} ai="Von der KI aus der Anzeige" empty={!items.length}>
         {#snippet pills()}<span class="pill pill-grey">3 offen</span>{/snippet}
         {#snippet actions()}<Button size="small">Ergänzen</Button>{/snippet}
         {#snippet emptyState()}Noch keine Anforderungen erkannt.{/snippet}
         …body…
       </Card>

     Size is not level: `size` picks .title-card (18px) or .title-small (16px), `level` the heading element.
     `empty` shows `emptyState` instead of the body; without `emptyState` the body handles empty itself.
     Other attributes (id, hidden, data-*) go to the <section>. Surfaces without a head stay hand-built with
     .paper-card / .ink-card. */
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import AiTag from "./AiTag.svelte";

  type Props = Omit<HTMLAttributes<HTMLElement>, "title" | "children"> & {
    title: string;
    level?: 2 | 3;
    size?: "card" | "small";
    tone?: "paper" | "flat" | "ink";
    /** A line under the head (.text-meta). */
    description?: string;
    /** The KI tag in the head; a string is its tooltip. */
    ai?: boolean | string;
    /** Show `emptyState` instead of the body. */
    empty?: boolean;
    class?: string;
    pills?: Snippet;
    actions?: Snippet;
    emptyState?: Snippet;
    children?: Snippet;
  };

  let {
    title,
    level = 2,
    size = "card",
    tone = "paper",
    description = "",
    ai = false,
    empty = false,
    class: className = "",
    pills,
    actions,
    emptyState,
    children,
    ...rest
  }: Props = $props();

  const uid = $props.id();
  const headingId = `${uid}-title`;
</script>

<section
  aria-labelledby={headingId}
  {...rest}
  class={["card-box", tone === "ink" ? "ink-card on-fill" : "paper-card", tone === "flat" && "flat", className]}
>
  <div class="card-top">
    <div class="card-head">
      <svelte:element this={`h${level}`} id={headingId} class={size === "small" ? "title-small" : "title-card"}
        >{title}</svelte:element
      >
      {#if ai}<AiTag title={typeof ai === "string" ? ai : undefined} />{/if}
      {@render pills?.()}
      {#if actions}<div class="card-actions">{@render actions()}</div>{/if}
    </div>
    {#if description}<p class="text-meta">{description}</p>{/if}
  </div>
  {#if empty && emptyState}<p class="card-empty text-meta">{@render emptyState()}</p>
  {:else}{@render children?.()}{/if}
</section>

<style>
  .card-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  /* The job page's head (.card-head): the title takes the room, tags and actions sit at the end, all wrap. */
  .card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    min-height: 20px;
  }
  .card-head > :is(h2, h3) {
    flex: 1 1 12em;
    min-width: 0;
  }
  .card-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .card-top {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }
</style>
