<script lang="ts">
  /* An inline message under a form or a card: info (grey help text), error (red, role=alert). A success message
     ("Gespeichert") goes to the toast corner instead of pushing the page down; its text stays here, hidden, as the
     source, and every change of it is sent again. */
  import { untrack, type Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { toast } from "./toast.svelte.ts";

  type Props = Omit<HTMLAttributes<HTMLParagraphElement>, "children"> & {
    kind?: "error" | "success" | "info";
    children?: Snippet;
  };

  let { kind = "info", children, class: className = "", ...rest }: Props = $props();
  let node = $state<HTMLParagraphElement>();

  $effect(() => {
    if (kind !== "success" || !node) return;
    const element = node;
    // untrack: the toast store is state; reading it here would make this effect re-run on every toast.
    const send = () =>
      untrack(() => {
        const text = element.textContent?.trim();
        if (text) toast(text);
      });
    send();
    const observer = new MutationObserver(send);
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  });
</script>

{#if kind === "success"}<p
    {...rest}
    bind:this={node}
    class="status-message sr-only {className}"
    role="status"
    aria-live="off"
  >
    {@render children?.()}
  </p>{:else}<p
    {...rest}
    class="status-message {kind === 'error' ? 'warn' : 'helptext'} {className}"
    role={kind === "error" ? "alert" : "status"}
    aria-live={kind === "error" ? "assertive" : "polite"}
  >
    {@render children?.()}
  </p>{/if}
