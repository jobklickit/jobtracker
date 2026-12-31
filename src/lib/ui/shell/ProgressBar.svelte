<script lang="ts">
  /* The 3px lime bar at the top: shown 150 ms after a request (src/lib/ui/progress.svelte.ts) or a navigation
     starts, so quick ones don't flicker. */
  import { requests } from "../progress.svelte.ts";

  /** A navigation is under way (SvelteKit's `navigating.to`). */
  let { navigating = false }: { navigating?: boolean } = $props();

  const DELAY = 150;
  let busy = $state(false);
  let loading = $state(false);

  $effect(() => {
    if (!requests.pending) {
      busy = false;
      return;
    }
    const wait = setTimeout(() => (busy = true), DELAY);
    return () => clearTimeout(wait);
  });

  $effect(() => {
    if (!navigating) {
      loading = false;
      return;
    }
    const wait = setTimeout(() => (loading = true), DELAY);
    return () => clearTimeout(wait);
  });
</script>

{#if busy || loading}<div
    class="request-progress"
    role="progressbar"
    aria-label={loading ? "Seite wird geladen" : "Anfrage läuft"}
  ></div>{/if}

<style>
  .request-progress {
    position: fixed;
    z-index: 200;
    top: 0;
    left: 0;
    height: 3px;
    width: 100%;
    background: linear-gradient(90deg, transparent, var(--marker) 40% 60%, transparent);
    background-size: 200% 100%;
    animation: progress 1.2s linear infinite;
  }
  @keyframes progress {
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .request-progress {
      animation: none;
      background: var(--marker);
    }
  }
</style>
