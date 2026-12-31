<script lang="ts">
  /* The suggestion picked from the list: title, company and facts, Merken / Verwerfen / Originalanzeige, the skill
     match against the profile (folded, in ink), the AI's "Warum vorgeschlagen" and "Auf einen Blick" (on click: the
     worker loads the ad and summarises it; the card shows the run, its failure or the summary) and the ad's text.
     JobFinder makes the requests; the card reports the decision. */
  import type { FinderActions } from "./actions.svelte.ts";
  import Button from "#lib/ui/Button.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import AiTag from "#lib/ui/AiTag.svelte";
  import StatusMessage from "#lib/ui/StatusMessage.svelte";
  import type { OpenSuggestion } from "#lib/server/features/finder/queries.ts";
  import { checked, daysAgo, facts, formatDay, good, initials, missing, postedOn, verdict } from "./present.ts";

  let {
    job,
    today,
    commute,
    commuteHome,
    saving,
    ondecide,
    onglance,
  }: {
    job: OpenSuggestion;
    today: string;
    commute: number | null; // driving minutes, when estimated
    commuteHome: string | null;
    saving: FinderActions;
    ondecide: (decision: "take" | "dismiss") => void;
    onglance: () => void;
  } = $props();

  const posted = $derived(postedOn(job));
  const total = $derived(checked(job));

  let reading = $state(false); // "Ganze Beschreibung lesen"
  $effect(() => {
    void job.id;
    reading = false;
  });

  // The buttons are forms (they work without JavaScript); with it, JobFinder decides.
  const decide = (decision: "take" | "dismiss") => (event: SubmitEvent) => {
    event.preventDefault();
    ondecide(decision);
  };

  // "Anzeige zusammenfassen" is a form too; with JavaScript JobFinder posts it.
  function glance(event: SubmitEvent) {
    event.preventDefault();
    onglance();
  }
</script>

<article class="job l-stack" aria-labelledby="card-title">
  <div>
    <h2 id="card-title" class="card-title">{job.title}</h2>
    <div class="card-company l-row">
      <span class="monogram" aria-hidden="true">{initials(job)}</span>
      <p>
        <strong>{job.company || "Firma unbekannt"}</strong>{#if job.location}, {job.location}{/if}
      </p>
    </div>
    <ul class="pills l-list l-cluster" aria-label="Eckdaten">
      {#if posted}<li class="pill">
          <time datetime={posted} title="Veröffentlicht am {formatDay(posted)}">{daysAgo(posted, today)}</time>
        </li>{/if}
      {#if commute !== null}<li class="pill" title="Schätzung ab {commuteHome}, ohne Verkehr">
          <HeaderIcon size="sm" name="car" />{commute} Min. Auto
        </li>{/if}
      {#each facts(job) as tag (tag)}<li class="pill">{tag}</li>{/each}
    </ul>
  </div>

  <div class="decide l-cluster">
    <form method="POST" action="?/take" onsubmit={decide("take")}>
      <input type="hidden" name="id" value={job.id} />
      <Button
        variant="ink"
        type="submit"
        busy={saving.key === job.id}
        disabled={saving.pending}
        aria-keyshortcuts="ArrowRight"><HeaderIcon name="heart" />Merken</Button
      >
    </form>
    <form method="POST" action="?/dismiss" onsubmit={decide("dismiss")}>
      <input type="hidden" name="id" value={job.id} />
      <Button type="submit" disabled={saving.pending} aria-keyshortcuts="ArrowLeft">Verwerfen</Button>
    </form>
    <Button href={job.url} target="_blank" rel="noopener noreferrer"
      >Originalanzeige<HeaderIcon name="arrow-up-right" /></Button
    >
  </div>

  {#if job.check}
    {@const check = job.check}
    {@const from = check.source === "snippet" ? " (aus der Kurzbeschreibung)" : ""}
    {#if total || check.wishes.length || check.excluded.length}
      <details class="fit ink-card on-fill">
        <summary>
          {#if total}<span class="score pill" class:good={good(job)}
              ><span class="sr-only">Passung</span> {check.have.length}/{total}</span
            >{/if}
          <span class="fit-copy"
            ><strong>{total ? verdict(job) : "Abgleich mit deinem Profil"}</strong><span class="fit-line"
              >{missing(check) || "Nichts fehlt"}</span
            ></span
          ><HeaderIcon name="chevron-down" />
        </summary>
        <ul class="fit-rows l-list" aria-label="Abgleich mit deinem Profil">
          {#each check.have as skill (skill)}<li><HeaderIcon size="sm" name="check" />{skill}</li>{/each}
          {#each check.wishes as wish (wish)}<li><HeaderIcon size="sm" name="check" />Wunsch: {wish}</li>{/each}
          {#each check.missing as skill (skill)}<li class="missing">
              <HeaderIcon size="sm" name="x" />fehlt: {skill}
            </li>{/each}
          {#each check.excluded as word (word)}<li class="missing">
              <HeaderIcon size="sm" name="x" />Ausgeschlossen: {word}
            </li>{/each}
        </ul>
        {#if total}<p class="fit-line">{check.have.length} von {total} Skills aus deinem Profil{from}</p>{/if}
      </details>
    {:else}<p class="text-meta">
        {check.source === "snippet"
          ? "Die Kurzbeschreibung nennt keine Skills, die wir erkennen."
          : "Die Anzeige nennt keine Skills, die wir erkennen."}
      </p>{/if}
  {/if}

  {#if job.fit}<section class="ai-block l-stack">
      <div class="l-row-between">
        <h3 class="title-small">Warum vorgeschlagen</h3>
        <AiTag title="Begründung vom KI-Modell des Suchagenten" />
      </div>
      <p>{job.fit}</p>
    </section>{/if}
  <section class="ai-block l-stack">
    <div class="l-row-between">
      <h3 class="title-small">Auf einen Blick</h3>
      <AiTag />
    </div>
    {#if job.glance}
      {#if job.glance.role}<p>{job.glance.role}</p>{/if}
      {#if job.glance.points.length}<ul>
          {#each job.glance.points as point (point)}<li>{point}</li>{/each}
        </ul>{/if}
    {:else}
      <p class="hint">Lädt die Anzeige und fasst sie mit KI zusammen; die Passung prüft danach die ganze Anzeige.</p>
      {#if job.glanceError && !job.glancePending}<StatusMessage kind="error">{job.glanceError}</StatusMessage>{/if}
      <!-- The click asks the worker; the card stays busy until the live update brings the summary. -->
      <form method="POST" action="?/glance" onsubmit={glance}>
        <input type="hidden" name="id" value={job.id} />
        <Button
          size="small"
          ai
          type="submit"
          busy={job.glancePending || saving.key === `glance-${job.id}`}
          disabled={saving.pending || job.glancePending}><HeaderIcon name="file-text" />Anzeige zusammenfassen</Button
        >
      </form>
    {/if}
  </section>

  {#if job.snippet}
    {#if reading}<p class="description">{job.snippet}</p>{/if}
    <button type="button" class="read" aria-expanded={reading} onclick={() => (reading = !reading)}
      >{reading ? "Weniger anzeigen" : "Ganze Beschreibung lesen"}</button
    >
  {/if}
</article>

<style>
  .job {
    gap: var(--space-5);
  }
  /* The one suggestion shown: bigger than a card's name (--text-title is its token). */
  .card-title {
    font-size: var(--text-title);
    line-height: 1.2;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
  }
  .card-company {
    gap: var(--space-3);
    margin-top: var(--space-3);
    color: var(--grey);
    font-size: var(--text-ui);
  }
  .card-company strong {
    color: var(--ink);
  }
  .monogram {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--control-small);
    height: var(--control-small);
    border-radius: var(--radius-tab);
    box-shadow: inset 0 0 0 1px var(--line);
    font-size: var(--text-meta);
    font-weight: 700;
  }
  .pills {
    margin-top: var(--space-4);
  }
  .pills:not(:has(li)) {
    display: none;
  }
  .pills li {
    gap: var(--space-2);
    min-height: var(--control-compact);
    padding: 0 var(--space-3);
    background: var(--surface);
  }
  .fit {
    padding: 0;
    border-radius: var(--radius-md);
  }
  .fit summary {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-4);
    border-radius: var(--radius-md);
    cursor: pointer;
    list-style: none;
  }
  .fit summary::-webkit-details-marker {
    display: none;
  }
  .fit summary > :global(svg.lucide) {
    flex: none;
    margin: 0;
    transition: transform 0.2s;
  }
  .fit[open] summary > :global(svg.lucide) {
    transform: rotate(180deg);
  }
  .fit-copy {
    flex: 1;
    min-width: 0;
    font-size: var(--text-ui);
  }
  .fit-copy strong {
    display: block;
    font-weight: 600;
  }
  .fit-line {
    color: var(--on-fill-soft);
    font-size: var(--text-meta);
    line-height: 1.4;
  }
  .score {
    flex: none;
    min-height: 30px;
    padding: 0 var(--space-3);
    background: var(--chip);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 700;
  }
  .score.good {
    background: var(--marker);
    color: var(--on-marker);
  }
  .fit-rows {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--space-2) var(--space-4);
    padding: 0 var(--space-4) var(--space-3);
    font-size: var(--text-small);
  }
  .fit-rows li {
    display: flex;
    gap: var(--space-2);
  }
  .fit-rows :global(svg.lucide) {
    flex: none;
    margin: 3px 0 0;
    color: var(--marker);
  }
  .fit-rows .missing,
  .fit-rows .missing :global(svg.lucide) {
    color: var(--on-fill-soft);
  }
  .fit > .fit-line {
    padding: 0 var(--space-4) var(--space-4);
  }
  .ai-block {
    gap: var(--space-2);
  }
  .ai-block p,
  .ai-block ul {
    color: var(--ink-soft);
    font-size: var(--text-ui);
    line-height: 1.5;
  }
  .ai-block ul {
    padding-left: var(--space-5);
  }
  .ai-block .hint {
    color: var(--grey);
    font-size: var(--text-small);
  }
  .description {
    padding-top: var(--space-4);
    border-top: 1px solid var(--line-soft);
    color: var(--ink-soft);
    font-size: var(--text-ui);
    line-height: 1.5;
    white-space: pre-line; /* jobdata keeps the ad's line breaks */
  }
  .read {
    align-self: flex-start;
    min-height: var(--control-compact);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 4px;
  }

  @media (max-width: 760px) {
    .card-title {
      font-size: var(--text-section);
    }
  }
</style>
