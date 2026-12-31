<script lang="ts">
  /* Profil (old routes/(app)/profile/ProfilePage.svelte): the header (monogram, name, latest degree and home town),
     the two areas Profil and Suchwünsche (`?bereich=suche`; old links use #preferences / #applicant), both mounted so
     a draft survives switching. Each card saves through the page's actions; the load brings the new data. */
  import { onMount, tick, untrack } from "svelte";
  import { replaceState } from "$app/navigation";
  import type { ProfilePage } from "../../server/features/profile/queries.ts";
  import CompletenessCard from "./CompletenessCard.svelte";
  import CvCard from "./CvCard.svelte";
  import DetailsCard from "./DetailsCard.svelte";
  import SearchWishes from "./SearchWishes.svelte";
  import SkillsCard from "./SkillsCard.svelte";
  import TimelineCard from "./TimelineCard.svelte";
  import { describe, type Kind } from "./entries.ts";
  import { ProfileForm } from "./profile-form.svelte.ts";

  let { profile }: { profile: ProfilePage } = $props();

  let tab = $state(untrack(() => profile.activeTab));
  let skills = $state("");
  let skillInput = $state<HTMLInputElement>();
  let editingDetails = $state(false);
  let editing = $state<Record<Kind, number | null>>(untrack(() => ({ ...profile.editing })));
  let adding = $state<Record<Kind, boolean>>({ experience: false, education: false });
  const cvForm = new ProfileForm();

  const name = $derived([profile.details.firstName, profile.details.lastName].filter(Boolean).join(" "));
  const monogram = $derived(
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase())
      .filter((_, index, all) => index === 0 || index === all.length - 1)
      .join("") || "?",
  );
  const headline = $derived(
    [profile.education.length ? describe(profile.education[0]!).heading : "", profile.details.city]
      .filter(Boolean)
      .join(", "),
  );

  function pick(value: ProfilePage["activeTab"]) {
    tab = value;
    replaceState(value === "preferences" ? "/profile?bereich=suche" : "/profile", {});
  }

  onMount(() => {
    const update = () => {
      if (window.location.hash === "#preferences") tab = "preferences";
      else if (window.location.hash === "#applicant") tab = "applicant";
    };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  });

  /** The completeness card's buttons jump to the field that closes the gap. */
  async function jump(target: string) {
    if (target === "suche") return pick("preferences");
    if (tab !== "applicant") pick("applicant");
    if (target === "details") editingDetails = true;
    if (target === "experience" || target === "education") adding[target] = true;
    await tick();
    const section = document.getElementById(target);
    section?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    const focus =
      target === "skills"
        ? (section?.querySelector<HTMLElement>(".duplicate .btn") ?? skillInput)
        : target === "cv"
          ? section?.querySelector<HTMLElement>(".cv-actions .btn")
          : null;
    focus?.focus({ preventScroll: true });
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (skills.trim()) event.preventDefault();
  }}
/>
<div class="profile-page">
  <!-- No settings shortcut here: the sidebar (desktop) and the phone's top bar already link Einstellungen. -->
  <header class="profile-head">
    <span class="avatar" aria-hidden="true">{monogram}</span>
    <div class="profile-who">
      <h1>{name || "Profil"}</h1>
      {#if headline}<p class="subtitle">{headline}</p>{/if}
    </div>
  </header>
  <nav class="segmented-tabs subnav" aria-label="Profilbereiche">
    <a
      href="/profile"
      aria-current={tab === "applicant" ? "page" : undefined}
      onclick={(event) => {
        event.preventDefault();
        pick("applicant");
      }}>Profil</a
    ><a
      href="/profile?bereich=suche"
      aria-current={tab === "preferences" ? "page" : undefined}
      onclick={(event) => {
        event.preventDefault();
        pick("preferences");
      }}>Suchwünsche</a
    >
  </nav>

  <div class="panel l-stack" id="profile-panel-applicant" hidden={tab !== "applicant"}>
    <div class="columns">
      <div class="column l-stack">
        <TimelineCard
          kind="experience"
          entries={profile.experience}
          bind:editing={editing.experience}
          bind:adding={adding.experience}
        />
        <TimelineCard
          kind="education"
          entries={profile.education}
          bind:editing={editing.education}
          bind:adding={adding.education}
        />
        <SkillsCard {profile} bind:skills bind:input={skillInput} />
      </div>

      <aside class="column l-stack">
        <CompletenessCard completeness={profile.completeness} {jump} />
        <CvCard cv={profile.cv} canUseAi={profile.canUseAi} form={cvForm} />
        <DetailsCard details={profile.details} loginEmail={profile.loginEmail} bind:editing={editingDetails} />
      </aside>
    </div>
  </div>

  <div class="panel l-stack" id="profile-panel-preferences" hidden={tab !== "preferences"}>
    <SearchWishes {profile} editHome={() => void jump("details")} active={tab === "preferences"} />
  </div>
</div>

<style>
  .profile-page {
    container: profile / inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .profile-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-4);
    margin: 0;
  }
  .avatar {
    display: grid;
    flex: none;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: var(--radius-pill);
    background: var(--fill); /* ink, a dark grey in dark mode: the lime stays readable */
    color: var(--marker);
    font-size: var(--text-section);
    font-weight: 700;
  }
  .profile-who {
    flex: 1;
    min-width: 0;
  }
  .profile-who h1 {
    overflow-wrap: anywhere;
  }
  .subnav {
    align-self: flex-start;
  }
  .panel[hidden] {
    display: none;
  }
  /* Two columns: the CV's content left, the status and the files right; one on narrow screens. */
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
    gap: var(--space-4);
    align-items: start;
  }
  @container profile (max-width: 760px) {
    .columns {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  /* The cards (each a .box.l-stack with an .l-row-between head) share their padding and the head's height. */
  .profile-page :global(.box) {
    padding: var(--card-padding);
    scroll-margin-top: var(--space-4);
  }
  .profile-page :global(.box-head) {
    min-height: var(--control-compact);
  }
</style>
