<script lang="ts">
  /* Previous/next page links of an admin list; keeps the search and filter. */
  import { page as current } from "$app/state";

  let { page, pages }: { page: number; pages: number } = $props();

  function href(target: number) {
    const query = new URLSearchParams(current.url.search);
    if (target > 1) query.set("page", String(target));
    else query.delete("page");
    return query.size ? `?${query}` : "?";
  }
</script>

{#if pages > 1}
  <nav class="admin-pager" aria-label="Seiten">
    {#if page > 1}<a href={href(page - 1)}>Zurück</a>{/if}
    <span class="text-meta">Seite {page} von {pages}</span>
    {#if page < pages}<a href={href(page + 1)}>Weiter</a>{/if}
  </nav>
{/if}
