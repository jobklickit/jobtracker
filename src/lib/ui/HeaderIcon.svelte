<script lang="ts">
  import { icons, type IconName } from "./icons.ts";
  /* A Lucide icon (svg.lucide), hidden from screen readers. `size` is one of the --icon-* steps (.icon-xs … .icon-xl);
     without it the icon follows the font size. */
  let {
    name,
    size,
    class: className = "",
  }: { name: IconName; size?: "xs" | "sm" | "md" | "lg" | "xl"; class?: string } = $props();

  const Icon = $derived(icons[name]);
</script>

<Icon class={["lucide", size && `icon-${size}`, className]} aria-hidden="true" />
