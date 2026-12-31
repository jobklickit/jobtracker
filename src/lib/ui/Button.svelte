<script lang="ts">
  /* The app's one button (.btn and its variants in styles/components.css). With href it renders a link that looks
     the same. Style a Button from a parent only through :global(...): scoped parent rules don't reach into it. */
  import type { Snippet } from "svelte";
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";

  type Props = Omit<HTMLButtonAttributes, "children"> & {
    children?: Snippet;
    /** default: outlined; ink/primary: filled black; soft: grey pill; lime: marker pill; paper: white pill with a
     *  shadow; quiet: no border; danger: red outline. */
    variant?: "default" | "primary" | "ink" | "soft" | "lime" | "paper" | "quiet" | "danger";
    size?: "default" | "small";
    /** Square, for an icon without text (give it an aria-label). */
    icon?: boolean;
    /** The "KI" badge: the action asks the AI. */
    ai?: boolean;
    /** A loader after the label; the button is disabled meanwhile. */
    busy?: boolean;
    /** Render a link (<a>) styled as a button. */
    href?: string;
    target?: HTMLAnchorAttributes["target"];
    rel?: string;
    download?: HTMLAnchorAttributes["download"];
  };

  let {
    children,
    variant = "default",
    size = "default",
    icon = false,
    ai = false,
    busy = false,
    type = "button",
    disabled = false,
    href,
    class: className = "",
    ...rest
  }: Props = $props();

  const classes = $derived([
    "btn",
    variant !== "default" && `btn-${variant}`,
    size !== "default" && `btn-${size}`,
    icon && "btn-icon",
    ai && "btn-ai",
    className,
  ]);
</script>

{#if href !== undefined}<a {...rest as HTMLAnchorAttributes} {href} class={classes}>{@render children?.()}</a
  >{:else}<button
    {...rest}
    {type}
    class={classes}
    disabled={disabled || busy}
    aria-busy={busy || rest["aria-busy"] || undefined}
  >
    {@render children?.()}
    {#if busy}<span class="loader" aria-hidden="true"></span>{/if}
  </button>{/if}
