<script lang="ts">
  /* "Passt die Stelle zu dir?": the ring with
     x/y, a verdict and a one-line count, then one row per requirement with its state (Erfüllt, Teilweise, Nicht belegt,
     Optional). A row opens what was found and "Erfülle ich". The KI pill marks the AI's Profil-Abgleich. Then the
     search wishes the ad mentions.

     Data: `passung` comes from the job page's load (features/analysis/passung.ts); the page starts the Abgleich itself
     when it is due, and the worker's live update re-runs the load until it is stored. "Erfülle ich" posts to
     /jobs/<id>/analysis?/confirm; the page's load then runs again. Without JavaScript it is a plain form post that
     comes back to /jobs/<id>#passung. An open requirement closes on a click elsewhere or Escape. */
  import { tick } from "svelte";
  import type { Passung, PassungRequirement } from "#lib/server/features/analysis/passung.ts";
  import type { JobPage } from "#lib/server/features/jobs/page.ts";
  import FitRing from "../finder/FitRing.svelte";
  import { postAction, problem } from "../notes/submit.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import RetryButton from "../../ui/RetryButton.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { sourceLink, WISH_KINDS } from "./labels.ts";

  let {
    passung,
    job,
  }: {
    passung: Passung;
    job: Pick<JobPage, "id" | "archived" | "processing" | "import" | "snapshots"> & {
      listing: Pick<NonNullable<JobPage["listing"]>, "description"> | null;
    };
  } = $props();

  const NOT_SAVED = "Die Änderung konnte nicht gespeichert werden. Bitte versuche es erneut.";

  // The requirement being confirmed, its message, and the requirements shown open.
  const matchFailed = $derived(
    passung.errors.length > 0 || passung.fitState === "error" || passung.wishesState === "error",
  );
  let retrying = $state(false);
  async function retryMatch() {
    if (retrying || passung.queued) return;
    retrying = true;
    notice = error = errorName = "";
    try {
      const result = await postAction(`/jobs/${job.id}/analysis?/match`, {});
      if (result.type !== "success" && result.type !== "redirect")
        error = problem(result, "Der Abgleich konnte nicht gestartet werden.");
    } finally {
      retrying = false;
    }
  }

  let confirming = $state("");
  let notice = $state("");
  let error = $state("");
  let errorName = $state("");
  let opened = $state<string[]>([]);
  let list = $state<HTMLElement>();

  // One list for all categories, in the order Erfüllt, Teilweise, Nicht belegt, Optional (design).
  const STATES = {
    ok: "Erfüllt",
    part: "Teilweise",
    open: "Nicht belegt",
    nice: "Optional",
  } as const;
  const ORDER = ["ok", "part", "open", "nice"];
  const stateOf = (skill: PassungRequirement): keyof typeof STATES =>
    skill.have ? "ok" : skill.partial ? "part" : skill.optional ? "nice" : "open";
  const rows = $derived(
    passung.groups
      .flatMap((group) => group.skills)
      .map((skill, index) => ({ skill, index }))
      .sort((a, b) => ORDER.indexOf(stateOf(a.skill)) - ORDER.indexOf(stateOf(b.skill)) || a.index - b.index)
      .map(({ skill }) => skill),
  );
  const optional = $derived(
    passung.groups
      .filter((group) => !group.inline)
      .flatMap((group) => group.skills)
      .filter((skill) => skill.optional),
  );
  const preferences = $derived(passung.preferences);

  async function confirm(name: string, button: HTMLButtonElement) {
    if (confirming) return;
    confirming = name;
    notice = "";
    error = "";
    errorName = "";
    const summary = button.closest("details")?.querySelector("summary");
    const restoreFocus = document.activeElement === button || document.activeElement === summary;
    try {
      const result = await postAction(`/jobs/${job.id}/analysis?/confirm`, { name });
      if (result.type === "success") {
        const text = result.data?.notice;
        notice = typeof text === "string" ? text : "";
      } else if (result.type !== "redirect") {
        error = problem(result, NOT_SAVED);
        errorName = name;
      }
    } finally {
      confirming = "";
    }
    await tick();
    if (restoreFocus && summary?.isConnected) summary.focus({ preventScroll: true });
  }

  function toggled(name: string, open: boolean) {
    if (open && !opened.includes(name)) opened = [...opened, name];
    else if (!open && opened.includes(name)) opened = opened.filter((value) => value !== name);
  }

  // A click outside an open requirement, or Escape, closes it, like the other menus.
  function outside(event: MouseEvent) {
    if (!opened.length || !(event.target instanceof Node)) return;
    const inside = (event.target as Element).closest?.("details.req");
    opened = inside ? opened.filter((name) => name === (inside as HTMLElement).dataset.requirement) : [];
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || !opened.length) return;
    const focused = document.activeElement?.closest("details.req");
    opened = [];
    if (focused && list?.contains(focused)) focused.querySelector("summary")?.focus();
  }
</script>

<svelte:document onclick={outside} onkeydown={escape} />

{#snippet ki()}
  {#if matchFailed && !passung.queued && !retrying && !passung.llmUnavailable && !job.archived && job.snapshots.length}
    <RetryButton label="Abgleich erneut starten" onclick={retryMatch} />
  {:else if passung.fitState === "fresh" && (passung.fit || !preferences.total)}
    <AiTag title="Abgleich der KI mit deinem Profil" />
  {/if}
{/snippet}
{#if !passung.fit && !preferences.total}<div class="card-head">
    <h2 class="title-card" id="job-summary-title">Anforderungen</h2>
    {@render ki()}
  </div>{/if}
{#if passung.fit}
  {@const have = passung.fit.have.length}
  {@const part = passung.fit.partial.length}
  {@const missing = passung.fit.missing.length}
  <div class="fit-card">
    <FitRing
      {have}
      {part}
      total={passung.fit.total}
      showTotal
      label="Passung {have} von {passung.fit.total}{part ? `, ${part} teilweise` : ''}"
    />
    <div class="fit-body">
      <h2 class="fit-line title-card" id="job-summary-title">
        {passung.fit.level === "good"
          ? "Passt gut"
          : passung.fit.level === "maybe"
            ? "Könnte passen"
            : "Eher schwierig, aber machbar"}
      </h2>
      <p class="fit-count">
        Pflichtanforderungen · {have} von {passung.fit.total} erfüllt, {part} teilweise, {missing} im Profil nicht belegt.
      </p>
    </div>
    {@render ki()}
  </div>
{:else if preferences.total}
  <!-- Same ring until the requirements are known: wishes mentioned in the ad. -->
  {@const said = preferences.matched.length}
  <div class="fit-card">
    <FitRing
      have={said}
      total={preferences.total}
      showTotal
      label="{said} von {preferences.total} Suchwünschen in der Anzeige erwähnt"
    />
    <div class="fit-body">
      <h2 class="fit-line title-card" id="job-summary-title">Suchwünsche</h2>
      <p class="fit-count">
        {said} in der Anzeige erwähnt{passung.wishesState === "fresh" ? ", auch umschrieben" : ""}. Anforderungen noch
        nicht erkannt.
      </p>
    </div>
    {@render ki()}
  </div>
{/if}

{#if optional.length}
  <p class="fit-count optional-count">
    Wunschqualifikationen · {optional.filter((s) => s.have).length} von {optional.length} erfüllt, {optional.filter(
      (s) => !s.have && s.partial,
    ).length} teilweise, {optional.filter((s) => !s.have && !s.partial).length} im Profil nicht belegt.
  </p>
{/if}

{#if passung.queued || retrying}
  <p class="section-description job-section-note" role="status">Wird abgeglichen …</p>
{:else if matchFailed}
  {#if !error || errorName}
    <StatusMessage kind="error">{passung.errors.join(" ") || "Der letzte Abgleich war unvollständig."}</StatusMessage>
  {/if}
{/if}
{#if notice}<StatusMessage kind="success">{notice}</StatusMessage>{/if}
{#if error && !errorName}<StatusMessage kind="error">{error}</StatusMessage>{/if}

{#if rows.length}<ul class="req-rows l-list" aria-busy={confirming !== ""} bind:this={list}>
    {#each rows as skill, index (`${index}:${skill.name}`)}
      {@const link = skill.source ? sourceLink(skill.source) : null}
      <li>
        <details
          class="req"
          data-requirement={skill.name}
          open={opened.includes(skill.name)}
          ontoggle={(event) => toggled(skill.name, event.currentTarget.open)}
        >
          <summary class="req-item">
            <span
              class="req-check"
              class:have={skill.have}
              class:part={skill.partial}
              class:want={skill.optional && !skill.have && !skill.partial}
              aria-hidden="true"
            ></span>
            <span class="req-name"
              >{skill.name}{#if skill.optional && (skill.have || skill.partial)}
                (optional){/if}</span
            >
            <span class="req-state state-{stateOf(skill)}">{STATES[stateOf(skill)]}</span>
          </summary>
          <div class="pop callout">
            {#if skill.matched.length}<p class="req-match">
                In deinem Profil gefunden: {skill.matched.join(", ")}
              </p>
            {:else if skill.ai}<p class="req-match">
                {skill.partial ? "Teilweise belegt" : "Belegt"}:
                {skill.ai.note}
              </p>
              {#if skill.ai.evidence}<p class="req-match missing">
                  Beleg{#if link}
                    aus <a
                      href={link.href}
                      target={link.newTab ? "_blank" : undefined}
                      rel={link.newTab ? "noopener" : undefined}>{link.kind}{link.title ? `, ${link.title}` : ""}</a
                    >{/if}: „{skill.ai.evidence}“
                </p>{/if}
            {:else}<p class="req-match missing">Im Profil ist dafür noch kein Nachweis hinterlegt.</p>{/if}
            <form class="req-add l-cluster-center" method="post" action="/jobs/{job.id}/analysis?/confirm">
              <input type="hidden" name="name" value={skill.name} />
              {#if !skill.have}<Button
                  type="submit"
                  size="small"
                  disabled={confirming !== ""}
                  busy={confirming === skill.name}
                  title="Trägt „{skill.name}“ in die Skills deines Profils ein"
                  onclick={(event) => {
                    event.preventDefault();
                    void confirm(skill.name, event.currentTarget);
                  }}
                >
                  <HeaderIcon name="check" />{confirming === skill.name ? "Speichern …" : "Erfülle ich"}
                </Button>{/if}
              <a
                class="req-courses"
                href="https://www.udemy.com/courses/search/?q={encodeURIComponent(skill.name)}"
                target="_blank"
                rel="noopener">Passende Kurse finden</a
              >
            </form>
            {#if error && errorName === skill.name}<StatusMessage kind="error">{error}</StatusMessage>{/if}
          </div>
        </details>
      </li>
    {/each}
  </ul>{/if}
{#if preferences.matched.length || preferences.excluded.length || preferences.unmentioned.length}
  <div class="wishes" id="search-match">
    <p class="wishes-head text-meta">
      Deine Suchwünsche<a class="wish-edit" href="/profile?bereich=suche">Ändern</a>
    </p>
    <ul class="req-rows l-list">
      {#each preferences.excluded as term (term)}<li class="req-item" title="Ausschluss: steht im Stellentitel">
          <span class="req-check no" aria-hidden="true"><HeaderIcon name="x" size="xs" /></span><span class="req-name"
            >{term}</span
          ><span class="req-state state-open">Ausschluss</span>
        </li>{/each}
      {#each preferences.matched as item (`${item.kind}:${item.term}`)}<li
          class="req-item"
          title={item.evidence
            ? `Laut Anzeige: „${item.evidence}“`
            : `${WISH_KINDS[item.kind]}, in der Anzeige genannt`}
        >
          <span class="req-check have" aria-hidden="true"></span><span class="req-name">{item.term}</span><span
            class="req-state state-ok">In der Anzeige</span
          >
        </li>{/each}
      {#each preferences.unmentioned as item (`${item.kind}:${item.term}`)}<li
          class="req-item"
          title="{WISH_KINDS[item.kind]}, in der Anzeige nicht erwähnt"
        >
          <span class="req-check" aria-hidden="true"></span><span class="req-name">{item.term}</span><span
            class="req-state state-nice">Nicht erwähnt</span
          >
        </li>{/each}
    </ul>
  </div>
{/if}
{#if rows.length && passung.fitState !== "fresh"}
  <p class="text-meta">
    {#if passung.hasProfileSkills}Bisher direkte Treffer in deinem Profil.{:else}<a href="/profile#skills"
        >Profil ergänzen</a
      >, damit mehr erkannt wird.{/if}
    Ein Klick auf eine Anforderung zeigt den Beleg.
  </p>
{/if}
{#if !passung.groups.length && !preferences.total && !preferences.excluded.length}
  {#if job.processing && !passung.queued}
    <div class="progress-card" role="status">
      <span class="loader" aria-hidden="true"></span>
      <div>
        <p class="progress-step">
          {job.snapshots.length
            ? "Anzeige wird ausgewertet …"
            : job.import?.state === "fetching"
              ? "Anzeige wird geladen …"
              : "Anzeige wird gleich geladen …"}
        </p>
        <ol class="progress-steps">
          <li data-done>Link gespeichert</li>
          <li data-done={job.snapshots.length ? "" : undefined}>Anzeige laden</li>
          <li>Titel, Firma, Ort und Anforderungen erkennen</li>
        </ol>
        <p class="helptext">
          Dauert meist unter einer Minute. Die Ansicht aktualisiert sich von selbst; deine Eingaben bleiben erhalten.
        </p>
      </div>
    </div>
  {:else if job.import?.state === "failed"}
    <StatusMessage kind="error" class="job-section-note">
      Die Anzeige konnte nicht geladen werden: {job.import.error}
      <a href="#sources">Zu den Quellen</a>
    </StatusMessage>
  {:else if job.listing && !job.listing.description}
    <p class="section-description job-section-note">
      Von Hand angelegt. Füge unter „Quellen“ einen Anzeigentext hinzu, um Angaben daraus zu erkennen.
    </p>
  {:else if !passung.queued}
    <p class="section-description job-section-note">
      Noch keine Anforderungen erkannt.{#if passung.llmUnavailable}{" "}{passung.llmUnavailable}{/if}
    </p>
  {/if}
{/if}

<style>
  .fit-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-5);
  }
  .card-head > :global(.retry-button) {
    margin-inline-start: auto;
  }
  .fit-card > :global(.retry-button),
  .fit-card > :global(.ai-tag) {
    align-self: flex-start;
  }
  .fit-body {
    flex: 1 1 0;
    min-width: 0;
  }
  .fit-count {
    margin-top: var(--space-1);
    font-size: var(--text-ui);
    color: var(--grey);
  }
  .req-rows {
    display: flex;
    flex-direction: column;
  }
  .req-rows > li {
    border-top: 1px solid var(--line-soft);
  }
  .req-item {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) 120px;
    gap: var(--space-3);
    align-items: start;
    padding: var(--space-4) 0;
    font-size: var(--text-ui);
    line-height: 1.4;
    list-style: none;
  }
  .req-item::-webkit-details-marker {
    display: none;
  }
  summary.req-item:hover .req-name {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  summary.req-item:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
  .req-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .req-check {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-top: 1px;
    border-radius: var(--radius-pill);
    border: 2px solid var(--hollow);
    background: var(--paper);
    color: var(--danger);
  }
  .req-check.have {
    border: 0;
    background: var(--ink);
  }
  .req-check.part {
    border-color: var(--ink);
    background: linear-gradient(90deg, var(--ink) 50%, var(--paper) 50%);
  }
  .req-check.want {
    border-style: dashed;
  }
  .req-check.no {
    border-color: var(--danger);
  }
  .req-check :global(svg.lucide) {
    stroke-width: 3;
  }
  .req-state {
    padding-left: var(--space-3);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .state-ok,
  .state-part {
    color: var(--ink);
  }
  .state-open {
    color: var(--warn);
  }
  .state-nice {
    color: var(--grey);
  }
  .pop {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0 0 var(--space-4) var(--space-8);
    font-size: var(--text-small);
  }
  .req-match.missing {
    color: var(--grey);
  }
  .req-courses {
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .wishes {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .wishes-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    margin-top: var(--space-2);
    font-weight: 600;
  }
  .wish-edit {
    color: var(--ink);
  }
  /* While the ad is fetched and read: the steps so far, done ones ticked. */
  .progress-card {
    display: flex;
    gap: var(--space-4);
    align-items: start;
    padding: var(--card-padding);
    border-radius: var(--radius-lg);
    background: var(--marker-soft);
  }
  .progress-card > .loader {
    font-size: var(--icon-xl);
    margin-top: var(--space-half);
  }
  .progress-step {
    font-weight: 700;
    margin-bottom: var(--space-1);
  }
  .progress-steps {
    margin-bottom: var(--space-2);
    padding-left: var(--space-6);
  }
  .progress-steps li {
    color: var(--grey);
  }
  .progress-steps li[data-done] {
    color: var(--ink);
  }
  .progress-steps li[data-done]::marker {
    content: "✓  ";
  }
  /* Phones: the state under the requirement (design .req). */
  @media (max-width: 760px) {
    .req-item {
      grid-template-columns: 20px minmax(0, 1fr);
      row-gap: var(--space-1);
    }
    .req-state {
      grid-column: 2;
      padding-left: 0;
    }
    .pop {
      margin-left: 0;
    }
  }
</style>
