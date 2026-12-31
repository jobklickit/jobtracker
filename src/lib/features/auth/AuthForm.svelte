<script lang="ts">
  /* The form of a signed-out page (login, registration, password reset): a plain POST to the page's default
     action, so it works without JS; with JS it is sent in the background. On success the browser loads the next
     page in full, so a new session starts with fresh pages; the button stays busy meanwhile. The fields are the
     caller's; messages that belong to no field (`errors.__all__`) show below them. */
  import type { Snippet } from "svelte";
  import { enhance, type SubmitFunction } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { IconName } from "../../ui/icons.ts";
  import StatusMessage from "../../ui/StatusMessage.svelte";

  const TOO_MANY = "Zu viele Anfragen. Warte kurz und versuch es dann noch einmal.";
  const NOT_SENT = "Nicht gespeichert. Bitte erneut versuchen.";

  let {
    errors = {},
    submit,
    icon,
    children,
  }: {
    /** The action's messages; `__all__` holds those that belong to no field. */
    errors?: Readonly<Record<string, readonly string[]>>;
    /** The button's text. */
    submit: string;
    icon: IconName;
    /** The fields. */
    children: Snippet;
  } = $props();

  let pending = $state(false);
  let failure = $state("");

  const send: SubmitFunction = () => {
    pending = true;
    failure = "";
    return async ({ result, update }) => {
      if (result.type === "redirect") {
        window.location.assign(result.location); // stays busy while the next page loads
        return;
      }
      pending = false;
      if (result.type === "error") {
        failure = result.status === 429 ? TOO_MANY : NOT_SENT;
        return;
      }
      await update({ reset: false });
    };
  };
</script>

<form class="auth card pad" method="post" aria-busy={pending} use:enhance={send}>
  {@render children()}
  {#each errors.__all__ ?? [] as message, index (index)}<StatusMessage kind="error">{message}</StatusMessage>{/each}
  {#if failure}<StatusMessage kind="error">{failure}</StatusMessage>{/if}
  <div class="actions">
    <Button type="submit" variant="primary" busy={pending}><HeaderIcon name={icon} />{submit}</Button>
  </div>
</form>
