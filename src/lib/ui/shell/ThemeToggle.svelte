<script lang="ts">
  /* The light/dark switch of the public top bar and onboarding. The icons follow data-theme in CSS (.theme-toggle);
     this drives aria-pressed, read once in the browser and again when the theme changes elsewhere. */
  import { onMount } from "svelte";
  import Sun from "@lucide/svelte/icons/sun";
  import Moon from "@lucide/svelte/icons/moon";
  import { isDark, setTheme, THEME_EVENT } from "../theme.ts";

  let dark = $state(false);

  onMount(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const changed = () => (dark = isDark());
    changed();
    media.addEventListener("change", changed);
    window.addEventListener(THEME_EVENT, changed);
    return () => {
      media.removeEventListener("change", changed);
      window.removeEventListener(THEME_EVENT, changed);
    };
  });
</script>

<button
  class="theme-toggle"
  id="theme-toggle"
  type="button"
  aria-label="Dunkles Design an/aus"
  aria-pressed={dark}
  title="Hell/Dunkel"
  onclick={() => setTheme(dark ? "light" : "dark")}
>
  <Sun class="lucide sun" stroke-width={2.25} aria-hidden="true" />
  <Moon class="lucide moon" stroke-width={2.25} aria-hidden="true" /><span class="nav-label sun">Helles Design</span
  ><span class="nav-label moon">Dunkles Design</span>
</button>
