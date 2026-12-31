<script lang="ts">
  import type { Site } from "./shell.ts";
  /* Signed-out pages and the legal pages: the slim top bar (brand, sign-in link, theme), the footer links. The
     page-kind class sits on <main>, not on <body>, so the server-rendered HTML carries it (shell.css). */
  import type { Snippet } from "svelte";
  import { feedbackUrl } from "../../copy/links.ts";
  import HeaderIcon from "../HeaderIcon.svelte";
  import SiteFooter from "./SiteFooter.svelte";
  import ThemeToggle from "./ThemeToggle.svelte";

  let {
    site,
    url,
    route = null,
    children,
  }: {
    site: Site;
    /** The current page's address: the active link and the feedback link follow it. */
    url: Pick<URL, "pathname" | "search">;
    /** The route id, as main[data-route] (scopes a page's CSS). */
    route?: string | null;
    /** The page. */
    children: Snippet;
  } = $props();

  const here = $derived(url.pathname);
</script>

<nav class="navbar">
  <a class="brand" href="/">jobklick.it</a>
  {#if !site.signedIn}
    <a href="/login" aria-current={here === "/login" ? "page" : undefined}><HeaderIcon name="log-in" />Anmelden</a>
  {/if}
  <div class="nav-right"><ThemeToggle /></div>
</nav>
<main data-route={route}>{@render children()}</main>
<SiteFooter helpUrl="{site.publicSiteUrl}/docs/" feedback={site.signedIn ? feedbackUrl(url) : ""} />
