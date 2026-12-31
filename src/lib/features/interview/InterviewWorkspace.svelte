<script lang="ts">
  /* The job page's Gespräch tab: round chips
     (+ Weitere Runde), the round's Termin card, the Spickzettel, after the appointment "Wie lief’s?", then what they
     will likely ask, the user's own questions to them and the notes on the talk.

     Data: `interview` (jobInterview), `notes`, `contacts` and `passung` come from the job page's load; every write
     posts to /jobs/<id>/interview (writer.svelte.ts) and the load runs again. "Vorschläge holen" is a task: the live
     update brings the suggestions, or its failure, which shows as a notification here. Local state: the round on
     screen, the open sheet, drafts. The job page's "Als Nächstes" opens the Termin sheet with `openDate`. */
  import { tick } from "svelte";
  import type { Passung } from "#lib/server/features/analysis/passung.ts";
  import type { InterviewItem, InterviewView } from "#lib/server/features/interview/queries.ts";
  import type { PageContact } from "#lib/server/features/jobs/page.ts";
  import type { JobNote } from "#lib/server/features/notes/queries.ts";
  import { ITEM_TEXT_MAX, REFLECTION_MAX } from "../../schemas/interview.ts";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import DateSheet from "./DateSheet.svelte";
  import { evidenceFor, openGaps, strongestEvidence } from "./evidence.ts";
  import InterviewNotes from "./InterviewNotes.svelte";
  import QuestionList from "./QuestionList.svelte";
  import RoundReview from "./RoundReview.svelte";
  import RoundTermin from "./RoundTermin.svelte";
  import { phase } from "./rounds.ts";
  import Spickzettel from "./Spickzettel.svelte";
  import { InterviewWriter, notifyFailure } from "./writer.svelte.ts";

  let {
    jobId,
    company,
    title,
    role,
    interview,
    contacts,
    notes,
    passung,
  }: {
    jobId: number;
    company: string;
    title: string;
    /** "Das Wichtigste"'s summary of the role; "" while there is none. */
    role: string;
    interview: InterviewView;
    contacts: PageContact[];
    notes: JobNote[];
    passung: Passung;
  } = $props();

  const writer = new InterviewWriter(() => jobId);
  const context = $derived([company, title].filter(Boolean).join(", "));
  const firm = $derived(company || "die Firma");

  // The round on screen: the latest to start with; after a deletion the one before it.
  let roundIndex = $state(Number.MAX_SAFE_INTEGER);
  const index = $derived(Math.min(roundIndex, interview.rounds.length - 1));
  const round = $derived(interview.rounds[index]!);
  const items = $derived(interview.items.filter((item) => item.round === round.id));
  const questions = $derived(items.filter((item) => item.kind === "question"));
  const asks = $derived(items.filter((item) => item.kind === "ask"));
  const taken = (list: InterviewItem[]) => list.filter((item) => item.selected);
  const preparedCount = $derived(taken(questions).filter((item) => item.prepared).length);
  const askCount = $derived(taken(asks).length);

  const evidences = $derived(strongestEvidence(passung.groups));
  const gaps = $derived(openGaps(passung.fit));
  const evidenceOf = (item: InterviewItem) => evidenceFor(passung.groups, item.requirement);
  const shownRole = $derived(role || `${title || "Deine gespeicherte Stelle"}${company ? ` bei ${company}` : ""}.`);

  let dateOpen = $state(false);

  /** "Termin eintragen" from "Als Nächstes": the latest round's sheet. */
  export async function openDate() {
    roundIndex = Number.MAX_SAFE_INTEGER;
    await tick();
    dateOpen = true;
  }

  async function addRound() {
    const result = await writer.run("roundCreate");
    if (!result.ok) return;
    const created = interview.rounds.findIndex((item) => item.id === result.data.id);
    if (created >= 0) roundIndex = created;
  }

  // A preparation this page asked for or saw running that ended in a failure: a notification, once.
  let watching = false;
  $effect(() => {
    const { pending, error } = interview.prep;
    if (pending) watching = true;
    else if (watching) {
      watching = false;
      if (error) notifyFailure(error);
    }
  });
</script>

<div class="interview-workspace" id="gespraech">
  <div class="iw-rounds l-cluster-center" role="group" aria-label="Gesprächsrunden">
    {#each interview.rounds as item, i (item.id ?? "new")}<button
        type="button"
        class="iw-round pill pill-grey"
        aria-pressed={i === index}
        onclick={() => (roundIndex = i)}>{item.name}</button
      >{/each}
    <button type="button" class="iw-round iw-round-add pill" disabled={writer.pending} onclick={addRound}
      ><HeaderIcon name="plus" size="xs" />Weitere Runde</button
    >
  </div>

  <RoundTermin
    {jobId}
    {round}
    {contacts}
    now={interview.now}
    {writer}
    onedit={() => (dateOpen = true)}
    ondeleted={() => (roundIndex = Math.max(0, index - 1))}
  />
  <Spickzettel role={shownRole} {evidences} {gaps} />
  {#if phase(round, interview.now) === "after"}<RoundReview
      {round}
      {writer}
      textMax={REFLECTION_MAX}
      onaddround={() => void addRound()}
    />{/if}
  <QuestionList
    kind="question"
    id="interview"
    heading="Was sie wahrscheinlich fragen"
    meta="{preparedCount} von {taken(questions).length} vorbereitet. Mit Belegen aus deinem Profil."
    aiTitle="Aus Anzeige und Profil abgeleitet"
    addLabel="Eigene Frage"
    round={round.id}
    items={questions}
    canAi={interview.canAi}
    preparing={interview.prep.pending}
    {writer}
    textMax={ITEM_TEXT_MAX}
    {evidenceOf}
  />
  <QuestionList
    kind="ask"
    id="iw-asks"
    heading="Deine Fragen an {firm}"
    meta="{askCount === 1 ? '1 Frage' : `${askCount} Fragen`} für das Ende des Gesprächs."
    aiTitle="Mit Vorschlägen der KI"
    addLabel="Eigene Frage an {firm}"
    round={round.id}
    items={asks}
    canAi={interview.canAi}
    preparing={interview.prep.pending}
    {writer}
    textMax={ITEM_TEXT_MAX}
    {evidenceOf}
  />
  <InterviewNotes {notes} {context} {writer} />
</div>

<DateSheet {round} open={dateOpen} {contacts} {context} {writer} onclose={() => (dateOpen = false)} />

<svelte:window
  onbeforeunload={(event) => {
    if (writer.pending) event.preventDefault();
  }}
/>

<style>
  .interview-workspace {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }
  /* Round chips: the current one ink, "+ Weitere Runde" dashed. */
  .iw-round {
    gap: var(--space-2);
    height: var(--control-compact);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .iw-round[aria-pressed="true"] {
    background: var(--fill);
    color: var(--on-fill);
  }
  .iw-round-add {
    border: 1.5px dashed var(--hollow-strong);
    color: var(--ink-soft);
  }
  .iw-round-add :global(svg.lucide) {
    stroke-width: 2.6;
    color: var(--grey);
  }
  /* The cards: design spacing inside, rows divided by hairlines; the add rows (dashed +) shared by the lists. */
  .interview-workspace :global(.iw-card) {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    scroll-margin-top: var(--space-6);
  }
  .interview-workspace :global(.iw-list) {
    gap: var(--space-1);
    padding-bottom: var(--space-4);
  }
  .interview-workspace :global(.iw-list > .text-meta) {
    margin-bottom: var(--space-2);
  }
  .interview-workspace :global(.iw-rows) {
    display: flex;
    flex-direction: column;
  }
  .interview-workspace :global(.iw-add) {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 48px;
    border-top: 1px solid var(--line-soft);
    color: var(--grey);
  }
  .interview-workspace :global(.iw-add input:not([type="hidden"])) {
    flex: 1;
    min-width: 0;
    height: var(--control);
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    font-size: var(--text-ui);
  }
  .interview-workspace :global(.iw-add:is(:hover, :focus-within)) {
    color: var(--ink);
  }
  .interview-workspace :global(.iw-add:focus-within) {
    box-shadow: inset 0 -2px 0 var(--ink);
  }
  @media (max-width: 760px) {
    .interview-workspace :global(.iw-list) {
      padding-bottom: var(--space-3);
    }
  }
</style>
