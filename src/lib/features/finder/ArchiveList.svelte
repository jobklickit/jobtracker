<script lang="ts" module>
  export interface ArchiveItem {
    id: number;
    href: string;
    name: string; // bold: the company
    detail: string; // below: the job title (and more)
    external?: boolean; // the link leaves jobklick.it
  }
</script>

<script lang="ts">
  /* A folded list of jobs set aside, each with one way back (components.css .job-archive): "Verworfen" in the job
     search. `children` adds a note or actions above the list. Each way back is a form posting `action` with the
     item's id, so it works without JavaScript too; with it, `onaction` takes over. */
  import type { Snippet } from "svelte";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";

  let {
    label,
    items,
    count = items.length,
    actionLabel,
    action,
    busy = false,
    open = false,
    onaction,
    children,
  }: {
    label: string;
    items: ArchiveItem[];
    count?: number; // when only the latest items are listed
    actionLabel: string;
    action: string; // the form action of the way back, e.g. "?/restore"
    busy?: boolean;
    open?: boolean;
    onaction: (id: number) => void;
    children?: Snippet;
  } = $props();
</script>

<details class="job-archive" {open}>
  <summary>{label} <span class="num">{count}</span></summary>
  {@render children?.()}
  <ul class="archive-list">
    {#each items as item (item.id)}<li class="archive-job" data-job-id={item.id}>
        <a
          class="archive-name"
          href={item.href}
          target={item.external ? "_blank" : undefined}
          rel={item.external ? "noopener noreferrer" : undefined}
          ><strong>{item.name}</strong><span>{item.detail}</span></a
        >
        <form
          method="POST"
          {action}
          onsubmit={(event) => {
            event.preventDefault();
            onaction(item.id);
          }}
        >
          <input type="hidden" name="id" value={item.id} /><Button
            type="submit"
            disabled={busy}
            aria-label="{actionLabel}: {item.name}"><HeaderIcon name="undo-2" />{actionLabel}</Button
          >
        </form>
      </li>{/each}
  </ul>
</details>
