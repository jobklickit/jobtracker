<script lang="ts">
  /* The toast corner (src/lib/ui/toast.svelte.ts holds the toasts and their rules; shell.css .toast the look). A
     manual popover: the top layer puts it over everything, open modal dialogs included. Re-showing it on each new
     toast raises it above a dialog opened since. */
  import HeaderIcon from "../HeaderIcon.svelte";
  import { toasts } from "../toast.svelte.ts";

  let layer = $state<HTMLElement>();
  const newest = $derived(toasts.items.at(-1)?.id);

  $effect(() => {
    if (!layer?.showPopover || newest === undefined) return; // no popover support: an ordinary fixed corner
    try {
      if (layer.matches(":popover-open")) layer.hidePopover();
      layer.showPopover();
    } catch {
      // not in the document any more
    }
  });
</script>

<div id="toasts" aria-live="polite" popover="manual" bind:this={layer}>
  {#each toasts.items as item (item.id)}
    <!-- A click anywhere on the pill folds it away (a mouse shortcut; it also leaves by itself after 10 s). -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <div
      class="toast {item.kind}"
      class:sticky={Boolean(item.action)}
      class:leaving={item.leaving}
      role="status"
      onclick={(event) => {
        // Its buttons remove the toast themselves.
        if (!(event.target as Element).closest("button")) toasts.fold(item.id);
      }}
    >
      <span>{item.text}</span>{#if item.action}<button
          type="button"
          onclick={() => {
            toasts.remove(item.id);
            item.action?.run();
          }}>{item.action.label}</button
        ><button type="button" aria-label="Meldung schließen" onclick={() => toasts.remove(item.id)}
          ><HeaderIcon name="x" /></button
        >{/if}
    </div>
  {/each}
</div>

<style>
  #toasts {
    /* No popover box of its own: the toasts place themselves (shell.css .toast). */
    inset: auto;
    width: 0;
    height: 0;
    margin: 0;
    padding: 0;
    border: 0;
    overflow: visible;
    background: none;
  }
</style>
