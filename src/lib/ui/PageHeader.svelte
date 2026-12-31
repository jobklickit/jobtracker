<script lang="ts">
  /* Every page's heading (.page-header): the h1 with an optional badge after it, optional actions on the right of
     the title row (children), an optional subtitle below (text, or a snippet with links). */
  import type { Snippet } from "svelte";

  let {
    title,
    subtitle = "",
    badge,
    children,
    class: className = "",
  }: {
    title: string;
    subtitle?: string | Snippet;
    badge?: Snippet;
    children?: Snippet;
    class?: string;
  } = $props();
</script>

<header class="page-header {className}">
  <div class="head-row">
    <h1>
      {title}{#if badge}{" "}{@render badge()}{/if}
    </h1>
    {@render children?.()}
  </div>
  {#if typeof subtitle === "function"}<p class="subtitle">{@render subtitle()}</p>
  {:else if subtitle}<p class="subtitle">{subtitle}</p>{/if}
</header>
