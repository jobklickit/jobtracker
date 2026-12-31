<script lang="ts" generics="T">
  import type { Snippet } from "svelte";
  import PageLoading from "./PageLoading.svelte";

  let {
    data,
    title,
    children,
  }: {
    data: { content: T | Promise<T>; fallback: string | null };
    title: string;
    children: Snippet<[T]>;
  } = $props();
</script>

{#await data.content}
  <PageLoading {title} />
  {#if data.fallback}
    <noscript><a href={data.fallback}>Vollständige Seite ohne JavaScript laden</a></noscript>
  {/if}
{:then content}
  {@render children(content)}
{:catch}
  <p role="alert">
    Die Seite konnte nicht geladen werden. <a href={data.fallback ?? "?"} data-sveltekit-reload>Erneut versuchen</a>
  </p>
{/await}
