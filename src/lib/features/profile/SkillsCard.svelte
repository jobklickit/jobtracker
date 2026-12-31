<script lang="ts">
  /* Skills und Sprachen (old routes/(app)/profile/SkillsCard.svelte): the add field, the duplicate hints, the skills
     by group with their menus, and the skills the saved jobs ask for that the profile lacks. `skills` (the unsent
     input) and `input` are bound so the page can guard leaving and focus the field. */
  import Select from "../../ui/Select.svelte";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { SKILL_GROUP_LABELS } from "../../copy/profile.ts";
  import { SKILLS_INPUT_MAX } from "../../schemas/profile.ts";
  import type { ProfilePage } from "../../server/features/profile/queries.ts";
  import SkillMenu from "./SkillMenu.svelte";
  import { ProfileForm } from "./profile-form.svelte.ts";

  let {
    profile,
    skills = $bindable(""),
    input = $bindable(),
  }: { profile: ProfilePage; skills?: string; input?: HTMLInputElement } = $props();

  const form = new ProfileForm();
  let selected = $state("");
  let confirmed = $state(false);
  let experience = $state("");
  let dismissed = $state<string[]>([]);
  function ask(name: string) {
    selected = name;
    confirmed = false;
    experience = "";
    form.reset();
  }
  async function saveAsked() {
    if (await form.send("skillFromJobs", { name: selected, experienceId: experience || undefined })) ask("");
  }

  async function addSkills() {
    const sent = skills;
    if (!sent.trim()) return;
    if ((await form.send("skillsAdd", { skills: sent })) && skills === sent) skills = "";
  }

  const sameSpelling = (group: readonly string[]) => new Set(group.map((skill) => skill.toLowerCase())).size === 1;
</script>

<section class="box l-stack paper-card" id="skills" aria-labelledby="skills-title">
  <div class="box-head head-wrap l-row-between">
    <h2 class="title-card" id="skills-title">Skills und Sprachen</h2>
    <form
      class="skill-add l-row"
      onsubmit={(event) => {
        event.preventDefault();
        void addSkills();
      }}
    >
      <input
        bind:this={input}
        type="text"
        aria-label="Skills hinzufügen"
        bind:value={skills}
        maxlength={SKILLS_INPUT_MAX}
        placeholder="Skill hinzufügen"
        autocomplete="off"
      /><Button
        type="submit"
        icon
        variant="quiet"
        aria-label="Skill hinzufügen"
        title="Hinzufügen (mehrere mit Komma)"
        disabled={form.pending || !skills.trim()}><HeaderIcon name="plus" /></Button
      >
    </form>
  </div>
  {#if form.rest()}<StatusMessage kind="error">{form.rest()}</StatusMessage>{/if}
  {#each profile.duplicates as group (group.join("\u0000"))}<div class="duplicate callout lime l-cluster-center">
      <AiTag title="Gleiche Skills in verschiedener Schreibweise" />
      <span class="duplicate-text"
        >{#if sameSpelling(group)}„{group[0]}“ steht
          {group.length === 2 ? "zweimal" : `${group.length}-mal`} im Profil.{:else}{group
            .map((skill) => `„${skill}“`)
            .join(" und ")} sind doppelt.{/if}</span
      >
      <Button
        variant="ink"
        size="small"
        disabled={form.pending}
        onclick={() => void form.send("skillsMerge", { skill: group[0] })}>Zusammenführen</Button
      >
    </div>{/each}
  {#each profile.skillGroups as group (group.key)}<div class="skill-row l-stack">
      <h3 class="row-label" id="skills-{group.key}">{SKILL_GROUP_LABELS[group.key]}</h3>
      <ul class="skills l-list l-cluster" aria-labelledby="skills-{group.key}">
        {#each group.items as skill (skill.name)}<li>
            <SkillMenu
              {skill}
              group={group.key}
              pending={form.pending}
              save={(next, level) => void form.send("skillMeta", { skill: skill.name, group: next, level })}
              remove={() => void form.send("skillsRemove", { skill: skill.name })}
            />
          </li>{/each}
      </ul>
    </div>{:else}<p class="text-meta">Noch keine Skills gespeichert.</p>{/each}
  {#if profile.askedSkills.length}<div class="skill-row asked l-stack">
      <div class="l-row-between">
        <h3 class="row-label" id="skills-asked">Oft gefragt, im Profil nicht belegt</h3>
        <AiTag title="Aus den Anforderungen deiner Stellen gelesen" />
      </div>
      <ul class="skills l-list l-cluster" aria-labelledby="skills-asked">
        {#each profile.askedSkills.filter((s) => !dismissed.includes(s.name)) as skill (skill.name)}<li>
            <button
              type="button"
              class="ask pill"
              disabled={form.pending}
              title="In {skill.count} deiner gespeicherten Stellen gefragt"
              aria-label="Erfahrung mit {skill.name} prüfen, in {skill.count} Stellen gefragt"
              onclick={() => ask(skill.name)}
              ><HeaderIcon size="xs" name="plus" />{skill.name}<span class="num">{skill.count}×</span></button
            >
          </li>{/each}
      </ul>
      {#if selected && profile.askedSkills.some((s) => s.name === selected)}
        <div class="callout l-stack">
          <strong>Hast du Erfahrung mit {selected}?</strong>
          {#if confirmed}
            {#if profile.experience.length}
              <label
                >Wo hast du die Erfahrung gesammelt?
                <Select
                  value={experience}
                  onchange={(event) => (experience = event.currentTarget.value)}
                  options={[
                    { value: "", label: "Nur als Skill speichern" },
                    ...profile.experience.map((e) => ({ value: String(e.id), label: e.title + " · " + e.company })),
                  ]}
                />
              </label>
              {#if experience}<p class="text-meta">
                  „{selected}“ wird auch an die Beschreibung dieser Station angehängt.
                </p>{/if}
            {/if}
            <Button size="small" disabled={form.pending} onclick={() => void saveAsked()}>Im Profil speichern</Button>
          {:else}
            <Button size="small" disabled={form.pending} onclick={() => (confirmed = true)}>Ja</Button>
            <Button
              size="small"
              disabled={form.pending}
              onclick={() => {
                dismissed.push(selected);
                ask("");
              }}>Nein</Button
            >
          {/if}
          <Button size="small" disabled={form.pending} onclick={() => ask("")}>Später</Button>
        </div>
      {:else}
        <p class="text-meta">Die Zahl zeigt, wie viele deiner gespeicherten Stellen diesen Skill verlangen.</p>
      {/if}
      {#if dismissed.length}<button type="button" class="ask pill" onclick={() => (dismissed = [])}
          >Ausgeblendete Skills wieder anzeigen</button
        >{/if}
    </div>{/if}
</section>

<style>
  .box-head.head-wrap {
    flex-wrap: wrap;
  }
  .skill-add {
    flex: 0 1 240px;
    gap: var(--space-1);
  }
  .skill-add input {
    flex: 1;
    min-width: 0;
  }
  .duplicate {
    font-size: var(--text-small);
  }
  .duplicate-text {
    flex: 1 1 220px;
  }
  .skill-row {
    gap: var(--space-2);
  }
  .skill-row.asked {
    padding-top: var(--space-4);
    border-top: 1px solid var(--line-soft);
  }
  .row-label {
    color: var(--grey);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  .asked .row-label {
    color: var(--ink);
    font-size: var(--text-meta);
  }
  .ask {
    gap: var(--space-2);
    min-height: var(--control-compact);
    border: 1.5px dashed var(--hollow-strong);
    background: var(--paper);
    color: var(--ink);
  }
  .ask:hover:not(:disabled) {
    border-style: solid;
  }
  .ask .num {
    color: var(--grey);
    font-weight: 400;
  }
  @media (max-width: 760px) {
    .ask {
      min-height: var(--control-small);
    }
  }
</style>
