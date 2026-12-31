<script lang="ts">
  /* One skill chip of Skills und Sprachen: its name and level; the menu
     moves it to another group, sets the level (Grundlagen / Gut / Sehr gut, languages A1–C2 / Muttersprache) or
     removes it. Saves on each pick. */
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { LEVEL_LABELS, levelChoices, SKILL_GROUP_LABELS } from "../../copy/profile.ts";

  let {
    skill,
    group,
    pending,
    save,
    remove,
  }: {
    skill: { name: string; level: string };
    group: string;
    pending: boolean;
    save: (group: string, level: string) => void;
    remove: () => void;
  } = $props();

  let menu = $state<ActionMenu>();
  const levels = $derived(levelChoices(group));
  const levelLabel = $derived(LEVEL_LABELS[skill.level] ?? "");

  function pick(nextGroup: string, level: string) {
    menu?.close(true);
    if (nextGroup !== group || level !== skill.level) save(nextGroup, level);
  }
</script>

<ActionMenu
  bind:this={menu}
  label="{skill.name}{levelLabel ? `, ${levelLabel}` : ''}: Gruppe und Stufe ändern"
  align="start"
  triggerClass="skill-chip pill pill-grey"
  class="skill-menu"
>
  {#snippet trigger()}{skill.name}{#if levelLabel}<span class="level">{levelLabel}</span>{/if}{/snippet}
  <p class="menu-label">Stufe</p>
  {#each levels as level (level.value)}<button
      type="button"
      class="menu-item"
      disabled={pending}
      aria-current={skill.level === level.value ? "true" : undefined}
      onclick={() => pick(group, skill.level === level.value ? "" : level.value)}
      ><HeaderIcon name="check" class={skill.level === level.value ? "" : "unchecked"} />{level.label}</button
    >{/each}
  <p class="menu-label">Gruppe</p>
  {#each Object.entries(SKILL_GROUP_LABELS) as [key, label] (key)}<button
      type="button"
      class="menu-item"
      disabled={pending}
      aria-current={group === key ? "true" : undefined}
      onclick={() => pick(key, key === group ? skill.level : "")}
      ><HeaderIcon name="check" class={group === key ? "" : "unchecked"} />{label}</button
    >{/each}
  <button
    type="button"
    class="menu-item danger"
    disabled={pending}
    onclick={() => {
      menu?.close(true);
      remove();
    }}>Entfernen</button
  >
</ActionMenu>

<style>
  :global(.skill-menu) :global(.skill-chip) {
    gap: var(--space-2);
    min-height: var(--control-compact);
  }
  :global(.skill-menu) :global(.skill-chip:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .level {
    color: var(--grey);
    font-weight: 400;
  }
  :global(.skill-menu) :global(.menu-item .unchecked) {
    visibility: hidden;
  }
  @media (max-width: 760px) {
    :global(.skill-menu) :global(.skill-chip),
    :global(.skill-menu) :global(.menu-item) {
      min-height: var(--control);
    }
  }
</style>
