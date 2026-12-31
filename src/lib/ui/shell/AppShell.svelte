<script lang="ts">
  import type { Shell } from "./shell.ts";
  /* The signed-in chrome: the sidebar (desktop; collapsible to an icon rail, remembered in localStorage["nav"]),
     the phone dock and top row, the footer, the toast corner and the progress bar. Styles: shell.css.
     Phones: the four places become the bottom dock; the top row keeps the logo and the way to Einstellungen. */
  import { onMount, untrack, type Snippet } from "svelte";
  import HeaderIcon from "../HeaderIcon.svelte";
  import type { IconName } from "../icons.ts";
  import { toast, toasts } from "../toast.svelte.ts";
  import { EXTENSION_URL, feedbackUrl } from "../../copy/links.ts";
  import { INVITE_SHARE } from "../../copy/invite.ts";
  import PageLoading from "./PageLoading.svelte";
  import ProgressBar from "./ProgressBar.svelte";
  import SiteFooter from "./SiteFooter.svelte";
  import ToastHost from "./ToastHost.svelte";

  let {
    shell,
    url,
    navigating = false,
    pending = null,
    children,
  }: {
    shell: Shell;
    /** The current page's address (pathname and search): the active link and the feedback link follow it. */
    url: { pathname: string; search: string };
    /** A navigation is under way (SvelteKit's `navigating.to`): the progress bar shows it. */
    navigating?: boolean;
    /** Destination while Kit fetches a different signed-in page. */
    pending?: string | null;
    /** The page, as <main>. */
    children: Snippet;
  } = $props();

  type Link = {
    href: string;
    label: string;
    icon: IconName;
    /** new: the ink add button; place: the four places (the phone dock); sec: quiet links at the bottom. */
    kind: "new" | "place" | "sec";
    active?: boolean;
    count?: number;
    external?: boolean;
    share?: string;
    hook?: string;
  };

  const COUNT_LABEL = "neue Vorschläge, noch nicht angesehen";
  // Keep the current page mounted so a cancelled navigation preserves drafts.
  let delayed = $state(false);
  const changing = $derived(Boolean(pending));
  $effect(() => {
    if (!changing) {
      delayed = false;
      return;
    }
    const timer = setTimeout(() => (delayed = true), 120);
    return () => clearTimeout(timer);
  });
  const path = $derived((pending ?? url.pathname).replace(/(.)\/$/, "$1"));
  const feedback = $derived(feedbackUrl(url));
  const links = $derived<Link[]>([
    { href: "/jobs/new", label: "Stelle hinzufügen", icon: "plus", kind: "new", active: path === "/jobs/new" },
    {
      href: "/",
      label: "Start",
      icon: "briefcase-business",
      kind: "place",
      // The job pages belong to Start.
      active: path === "/" || (/^\/jobs\/[^/]+$/.test(path) && path !== "/jobs/new"),
    },
    {
      href: "/entdecken",
      label: "Jobs",
      icon: "search",
      kind: "place",
      active: path === "/entdecken",
      count: shell.openSuggestions,
    },
    { href: "/notizen", label: "Notizen", icon: "file-text", kind: "place", active: path === "/notizen" },
    { href: "/profile", label: "Profil", icon: "user-round", kind: "place", active: path === "/profile" },
    { href: EXTENSION_URL, label: "Browser-Erweiterung", icon: "puzzle", kind: "sec", external: true, hook: "nav-ext" },
    {
      href: "/settings#invite",
      label: "Freunde einladen",
      icon: "user-plus",
      kind: "sec",
      share: shell.inviteUrl ?? undefined,
      hook: "nav-invite",
    },
    { href: "/settings", label: "Einstellungen", icon: "cog", kind: "sec", active: path === "/settings" },
    {
      href: feedback,
      label: "Feedback geben",
      icon: "message-square-heart",
      kind: "sec",
      active: path === "/feedback",
    },
    ...(shell.isStaff ? [{ href: "/admin", label: "Admin", icon: "shield", kind: "sec" } satisfies Link] : []),
  ]);

  // "Freunde einladen": the system's share sheet where there is one, else copied with a toast; when neither works,
  // the link (the invite box in Settings) opens.
  async function share(event: MouseEvent, invite: string) {
    event.preventDefault();
    const fallback = (event.currentTarget as HTMLAnchorElement).href;
    if ("share" in navigator) {
      try {
        await navigator.share({ ...INVITE_SHARE, url: invite });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return; // closed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(invite);
      toast("Einladungslink kopiert");
    } catch {
      window.location.assign(fallback);
    }
  }

  // The pre-paint script in app.html sets data-nav; the button state follows once in the browser.
  let collapsed = $state(false);
  function collapse() {
    collapsed = !collapsed;
    if (collapsed) document.documentElement.dataset.nav = "rail";
    else delete document.documentElement.dataset.nav;
    try {
      window.localStorage.setItem("nav", collapsed ? "rail" : "");
    } catch {
      // storage blocked: the rail lasts for this page
    }
  }

  // Flash messages of each page load, once: a new load brings a new array.
  $effect(() => {
    const flash = shell.flash;
    untrack(() => toasts.flash(flash));
  });

  onMount(() => {
    collapsed = document.documentElement.dataset.nav === "rail";
    // Forms that submit natively (no enhance): their buttons are disabled once sent, so a second click can't send
    // twice, and enabled again when the browser shows the page from its back/forward cache.
    const submitted = (event: SubmitEvent) => {
      setTimeout(() => {
        if (event.defaultPrevented) return;
        for (const button of (event.target as HTMLFormElement).querySelectorAll("button"))
          if (!button.disabled) {
            button.dataset.submitDisabled = "true";
            button.disabled = true;
          }
      });
    };
    const restored = () => {
      for (const button of document.querySelectorAll<HTMLButtonElement>("[data-submit-disabled]")) {
        button.disabled = false;
        delete button.dataset.submitDisabled;
      }
    };
    document.addEventListener("submit", submitted);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("submit", submitted);
      window.removeEventListener("pageshow", restored);
    };
  });
</script>

<div class="has-sidebar">
  <nav class="navbar" aria-label="Hauptnavigation">
    <a class="brand" href="/">jobklick.it</a><button
      class="nav-collapse"
      type="button"
      id="nav-collapse"
      aria-label="Navigation ein-/ausklappen"
      aria-expanded={!collapsed}
      title="Navigation ein-/ausklappen"
      onclick={collapse}><HeaderIcon name="panel-left-close" /></button
    >
    <div class="nav-main">
      {#each links as link (link.label)}<a
          href={link.href}
          class={[link.kind === "new" && "nav-new", link.kind === "sec" && "nav-sec", link.hook]}
          aria-current={link.active ? "page" : undefined}
          target={link.external ? "_blank" : undefined}
          rel={link.external ? "noopener" : undefined}
          title={collapsed ? link.label : undefined}
          onclick={link.share ? (event) => void share(event, link.share!) : undefined}
          ><HeaderIcon name={link.icon} /><span class="nav-text">{link.label}</span>{#if link.count}<span
              class="nav-count"
              aria-label="{link.count} {COUNT_LABEL}"
              title="{link.count} {COUNT_LABEL}">{link.count}</span
            >{/if}{#if link.external}<HeaderIcon name="arrow-up-right" class="nav-out" />{/if}</a
        >{/each}
    </div>
    <a
      class="nav-account"
      href="/settings"
      aria-current={path === "/settings" ? "page" : undefined}
      aria-label="Einstellungen"
      title="Einstellungen"><HeaderIcon name="cog" /></a
    >
  </nav>
  {#if delayed && pending}
    <PageLoading
      title={path.startsWith("/jobs/") && path !== "/jobs/new"
        ? "Bewerbung"
        : (links.find((link) => link.href === path)?.label ?? "Jobklick")}
    />
  {/if}
  {@render children()}
  <SiteFooter helpUrl={shell.helpUrl} feedback={path === "/feedback" ? "" : feedback} />
  <ToastHost />
  <ProgressBar {navigating} />
</div>

<style>
  .navbar {
    min-width: 0;
  }
  .nav-main a {
    min-width: 0;
  }
</style>
