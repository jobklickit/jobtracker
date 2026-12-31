<script lang="ts">
  /* The staff area: Benutzer, Feedback, KI-Nutzung and (superusers) KI-Modelle.
     Deliberately plain. */
  import { page } from "$app/state";

  let { children, data } = $props();

  const sections = $derived([
    { href: "/admin/users", label: "Benutzer" },
    { href: "/admin/feedback", label: "Feedback" },
    { href: "/admin/usage", label: "KI-Nutzung" },
    ...(data.canManageAi ? [{ href: "/admin/ai", label: "KI-Modelle" }] : []),
  ]);
</script>

<div class="wrap admin">
  <nav class="segmented-tabs" aria-label="Verwaltung">
    {#each sections as section (section.href)}<a
        href={section.href}
        aria-current={page.url.pathname.startsWith(section.href) ? "page" : undefined}>{section.label}</a
      >{/each}
  </nav>
  {@render children()}
</div>

<style>
  .admin {
    display: grid;
    gap: var(--space-6);
  }
  nav {
    justify-self: start;
  }
  nav a {
    text-decoration: none;
  }
  /* Lists and their tools, shared by the pages. */
  .admin :global(.admin-tools) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .admin :global(.admin-table) {
    overflow-x: auto;
  }
  .admin :global(.admin-table td),
  .admin :global(.admin-table th) {
    font-size: var(--text-small);
  }
  .admin :global(.admin-pager) {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
</style>
