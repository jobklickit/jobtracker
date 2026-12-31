<script lang="ts">
  /* The Gespräch tab's Termin card for the round on screen: without a date
     "Termin eintragen"; with one Wann / Wo / Mit, "Ändern", "In Kalender übernehmen" (the round's .ics) and, before
     it is over, "Beitreten" (a call's link) or "Route öffnen" (on site). The countdown pill and deleting the round
     sit in the head. */
  import type { PageContact } from "#lib/server/features/jobs/page.ts";
  import type { InterviewRound } from "#lib/server/features/interview/queries.ts";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { countdown, joinLink, phase, routeLink, whenLabel, whereLabel, whoLabel, type Now } from "./rounds.ts";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let {
    jobId,
    round,
    contacts,
    now,
    writer,
    onedit,
    ondeleted,
  }: {
    jobId: number;
    round: InterviewRound;
    contacts: PageContact[];
    now: Now;
    writer: InterviewWriter;
    /** Opens the Termin sheet. */
    onedit: () => void;
    /** The round was deleted. */
    ondeleted: () => void;
  } = $props();

  const stage = $derived(phase(round, now));
  const who = $derived(whoLabel(contacts.find((person) => person.id === round.contactId)));
  const link = $derived(joinLink(round));
  const route = $derived(routeLink(round));

  async function remove() {
    if (round.id === null || !window.confirm(`${round.name} mit Termin und Rückblick löschen?`)) return;
    if ((await writer.run("roundDelete", { round: round.id })).ok) ondeleted();
  }
</script>

<section class="iw-card paper-card flat" id="iw-termin" aria-labelledby="iw-termin-title">
  <div class="iw-head l-row-between">
    <h2 class="title-card" id="iw-termin-title">Termin</h2>
    <span class="iw-head-end"
      >{#if stage !== "none"}<span class="iw-countdown pill">{countdown(round, now)}</span
        >{/if}{#if round.id !== null}<Button
          variant="quiet"
          size="small"
          icon
          aria-label="{round.name} löschen"
          title="{round.name} löschen"
          disabled={writer.pending}
          onclick={() => void remove()}><HeaderIcon name="trash-2" /></Button
        >{/if}</span
    >
  </div>
  {#if stage === "none"}<div class="iw-empty l-cluster-center">
      <p>Trag den Termin ein, dann plant jobklick die Vorbereitung und erinnert dich.</p>
      <Button variant="ink" onclick={onedit}>Termin eintragen</Button>
    </div>
  {:else}<dl class="iw-facts">
      <div>
        <dt>Wann</dt>
        <dd>{whenLabel(round, now.day)}</dd>
      </div>
      <div>
        <dt>Wo</dt>
        <dd>{whereLabel(round)}</dd>
      </div>
      {#if who}<div>
          <dt>Mit</dt>
          <dd>{who}</dd>
        </div>{/if}
    </dl>
    <div class="l-cluster">
      <Button size="small" onclick={onedit}>Ändern</Button>
      {#if round.id !== null}<Button
          size="small"
          href="/jobs/{jobId}/interview/rounds/{round.id}.ics"
          download="gespraech.ics"><HeaderIcon name="calendar-plus" />In Kalender übernehmen</Button
        >{/if}
      {#if stage !== "after"}{#if link}<Button size="small" href={link} target="_blank" rel="noopener"
            ><HeaderIcon name="external-link" />Beitreten</Button
          >{:else if route}<Button size="small" href={route} target="_blank" rel="noopener"
            ><HeaderIcon name="map-pin" />Route öffnen</Button
          >{/if}{/if}
    </div>{/if}
</section>

<style>
  .iw-head-end {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .iw-countdown {
    height: 26px;
    padding: 0 var(--space-3);
    background: var(--marker);
    color: var(--on-marker);
    font-weight: 600;
  }
  .iw-empty p {
    flex: 1 1 220px;
    color: var(--grey);
    font-size: var(--text-ui);
  }
  .iw-facts > div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    min-height: 48px;
    font-size: var(--text-small);
  }
  .iw-facts > div + div {
    border-top: 1px solid var(--line-soft);
  }
  .iw-facts dt {
    color: var(--grey);
  }
  .iw-facts dd {
    min-width: 0;
    font-weight: 600;
    text-align: right;
    overflow-wrap: anywhere;
  }
  @media (max-width: 760px) {
    .iw-empty :global(.btn) {
      flex: 1 1 100%;
    }
  }
</style>
