<script lang="ts">
  import Button from "./Button.svelte";
  import HeaderIcon from "./HeaderIcon.svelte";

  let {
    label,
    onclick,
    type = "button",
    disabled = false,
    busy = false,
  }: {
    label: string;
    onclick?: () => void;
    type?: "button" | "submit";
    disabled?: boolean;
    busy?: boolean;
  } = $props();
</script>

<Button
  icon
  size="small"
  variant="quiet"
  class="retry-button"
  {type}
  {onclick}
  {disabled}
  {busy}
  aria-label={label}
  title={label}
>
  {#if !busy}<HeaderIcon name="refresh-cw" />{/if}
</Button>
