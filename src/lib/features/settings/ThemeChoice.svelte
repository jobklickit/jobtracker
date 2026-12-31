<script lang="ts">
  /* Darstellung: hell, dunkel or the system's choice (theme.ts; the shell's ThemeToggle hears the same event). */
  import { onMount } from "svelte";
  import { setTheme, THEME_EVENT, type ThemeChoice } from "../../ui/theme.ts";

  let current = $state<ThemeChoice>("system");
  const options: [ThemeChoice, string][] = [
    ["light", "Hell"],
    ["dark", "Dunkel"],
    ["system", "System"],
  ];

  function read() {
    const value = document.documentElement.dataset.theme;
    current = value === "light" || value === "dark" ? value : "system";
  }

  onMount(() => {
    read();
    window.addEventListener(THEME_EVENT, read);
    return () => window.removeEventListener(THEME_EVENT, read);
  });
</script>

<div class="segmented-tabs theme-choice" role="group" aria-label="Farbschema">
  {#each options as [value, label] (value)}<button
      type="button"
      aria-pressed={current === value}
      onclick={() => setTheme(value)}>{label}</button
    >{/each}
</div>

<style>
  .theme-choice {
    align-self: flex-start;
    width: fit-content;
  }
</style>
