<script lang="ts">
  /* The job page (old routes/(app)/jobs/[pk]/Job.svelte, design Bewerbung): back link and header, the status rail,
     then the centre column with its tabs and the side cards. Every card gets its part of `data.job` as props; a save
     re-runs the load. While the listing is processing a notice says so; the worker's live update (`job:<id>`) re-runs
     the load when it is done. Sections of later phases are marked where they slot in. */
  import { onMount, untrack } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import SegmentedTabs from "#lib/ui/SegmentedTabs.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import CompanyBrief from "#lib/features/jobs/CompanyBrief.svelte";
  import Contacts from "#lib/features/jobs/Contacts.svelte";
  import JobCommute from "#lib/features/jobs/JobCommute.svelte";
  import JobContent from "#lib/features/jobs/JobContent.svelte";
  import JobDigest from "#lib/features/jobs/JobDigest.svelte";
  import JobHeader from "#lib/features/jobs/JobHeader.svelte";
  import JobStepper from "#lib/features/jobs/JobStepper.svelte";
  import JobTags from "#lib/features/jobs/JobTags.svelte";
  import FitRow from "#lib/features/analysis/FitRow.svelte";
  import Requirements from "#lib/features/analysis/Requirements.svelte";
  import JobNotes from "#lib/features/notes/JobNotes.svelte";
  import NextActions from "#lib/features/planner/NextActions.svelte";
  import Tasks from "#lib/features/planner/Tasks.svelte";
  import DocumentList from "#lib/features/documents/DocumentList.svelte";
  import Documents from "#lib/features/documents/Documents.svelte";
  import InterviewWorkspace from "#lib/features/interview/InterviewWorkspace.svelte";
  import { nextInterview } from "#lib/features/interview/rounds.ts";
  import { JobForm } from "#lib/features/jobs/job-form.svelte.ts";
  import { formatDayMonthLong } from "#lib/features/jobs/present.ts";
  import { ProcessingNotice } from "#lib/features/jobs/processing-notice.svelte.ts";

  let { data } = $props();
  const job = $derived(data.job);

  // The header, the rail and the tags save one thing at a time, together.
  const header = new JobForm();

  // "Gespräch" once the job reached the interview step: reaching it switches there, falling below leaves it.
  const talks = $derived(job.reached >= 2);
  const tabs = $derived([
    { key: "ueberblick", label: "Überblick" },
    { key: "arbeit", label: "Aufgaben & Notizen" },
    ...(talks ? [{ key: "gespraech", label: "Gespräch" }] : []),
  ]);
  let tab = $state("ueberblick");
  let hadTalks: boolean | null = null;
  $effect(() => {
    const now = talks;
    untrack(() => {
      if (hadTalks === false && now) tab = "gespraech";
      else if (!now && tab === "gespraech") tab = "ueberblick";
      hadTalks = now;
    });
  });
  // "Als Nächstes" at the Gespräch step; its "Termin eintragen" opens the tab's Termin sheet.
  const talk = $derived(
    job.status === "INTERVIEW"
      ? nextInterview(
          { ...data.interview, contacts: job.contacts, commuteMinutes: job.commute.minutes },
          data.interview.now,
        )
      : null,
  );
  let workspace = $state<ReturnType<typeof InterviewWorkspace>>();

  const notice = new ProcessingNotice(() => data.job.processing);
  $effect(() => {
    void data.job;
    untrack(() => notice.check());
  });

  /** A deep link (#sources, #anfahrt, #job-contacts, …): its tab, its <details> and their ancestors open. */
  function follow() {
    let id = "";
    try {
      id = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      return;
    }
    // The document view (#kommunikation, old alias #anschreiben, or anything inside it) replaces the page; any other
    // hash shows the page again.
    const target = id ? document.getElementById(id) : null;
    const documents = id === "kommunikation" || id === "anschreiben" || Boolean(target?.closest("#kommunikation"));
    if (documents !== (view === "kommunikation")) {
      view = documents ? "kommunikation" : "uebersicht";
      // A view of its own starts at its top.
      if (documents || id === "uebersicht") window.scrollTo?.({ top: 0 });
    }
    // Old Gespräch anchors (#interview…, #iw-…, #workspace-…) that no longer exist open the tab.
    if (!target && talks && /^(interview|iw-|workspace-)/.test(id)) tab = "gespraech";
    if (!target || documents || id === "uebersicht") return;
    const panel = target.closest<HTMLElement>("[data-job-tab]");
    if (panel?.dataset.jobTab) tab = panel.dataset.jobTab;
    for (let node: HTMLElement | null = target; node; node = node.parentElement?.closest("details") ?? null)
      if (node instanceof HTMLDetailsElement) node.open = true;
    target.querySelector("details")?.setAttribute("open", "");
    requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
  }

  // The view switches with the hash; a navigation that keeps the page (?doc= replaced) does not fire hashchange.
  let view = $state<"uebersicht" | "kommunikation">("uebersicht");
  afterNavigate(() => follow());

  onMount(() => {
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  });
</script>

<svelte:head><title>{job.title || "Stelle"}</title></svelte:head>

<!-- Another job is another page: its drafts and open sheets do not carry over. -->
{#key job.id}
  <div class="wrap job-page" data-tab={view}>
    <header class="job-header" id="job-header" hidden={view === "kommunikation"}>
      <a class="back" href="/"><HeaderIcon name="chevron-left" size="md" />Bewerbungen</a>
      <JobHeader {job} form={header} editing={page.url.searchParams.get("edit") === "1"} />
    </header>
    <div class="job-main" id="uebersicht" hidden={view === "kommunikation"}>
      <section id="status" aria-label="Status">
        <JobStepper {job} form={header} />
      </section>
      <div class="cols">
        <div class="job-center">
          {#if talk || data.planner.next.next || data.planner.next.letter}<!-- The card is the "Als Nächstes" region. -->
            <div id="actions">
              <NextActions
                jobId={job.id}
                next={data.planner.next}
                today={data.planner.today}
                interview={talk}
                ondate={() => {
                  tab = "gespraech";
                  void workspace?.openDate();
                }}
              />
            </div>{/if}
          <SegmentedTabs items={tabs} current={tab} label="Bereiche" idPrefix="job" onchange={(key) => (tab = key)} />
          <!-- The panels stay mounted while hidden, so drafts survive switching tabs. -->
          <div
            class="job-tab"
            id="job-ueberblick"
            role="tabpanel"
            aria-labelledby="job-tab-ueberblick"
            data-job-tab="ueberblick"
            hidden={tab !== "ueberblick"}
          >
            <CompanyBrief jobId={job.id} company={job.company} brief={job.companyBrief} />
            <section class="jcard paper-card flat glance" id="glance" aria-label="Stellenanzeige">
              <JobDigest jobId={job.id} digest={job.digest} archived={job.archived} />
              <div id="anzeige"><JobContent {job} /></div>
            </section>
            <section class="jcard paper-card flat job-summary" id="passung" aria-labelledby="job-summary-title">
              <Requirements passung={data.passung} {job} />
            </section>
          </div>
          <div
            class="job-tab"
            id="job-arbeit"
            role="tabpanel"
            aria-labelledby="job-tab-arbeit"
            data-job-tab="arbeit"
            hidden={tab !== "arbeit"}
          >
            <Tasks
              jobId={job.id}
              tasks={data.planner.tasks}
              today={data.planner.today}
              context={[job.company, job.title].filter(Boolean).join(", ")}
            />
            <JobNotes jobId={job.id} notes={data.notes} context={[job.company, job.title].filter(Boolean).join(", ")} />
          </div>
          {#if talks}<div
              class="job-tab"
              id="job-gespraech"
              role="tabpanel"
              aria-labelledby="job-tab-gespraech"
              data-job-tab="gespraech"
              hidden={tab !== "gespraech"}
            >
              <InterviewWorkspace
                bind:this={workspace}
                jobId={job.id}
                company={job.company}
                title={job.title}
                role={job.digest.role}
                interview={data.interview}
                contacts={job.contacts}
                notes={data.notes}
                passung={data.passung}
              />
            </div>{/if}
        </div>
        <aside class="side" aria-label="Zur Bewerbung">
          <section class="jcard paper-card flat details" id="details" aria-label="Details">
            <FitRow fit={data.passung.fit} onopen={() => ((window.location.hash = "passung"), follow())} />
            <div class="detail-commute" id="anfahrt"><JobCommute {job} /></div>
            <!-- Phones: the rail shows no dates, so the day it was saved stays here. -->
            {#if job.progress[0]?.date}<div class="detail-row m-only">
                <span class="detail-label">Gemerkt am</span><strong>{formatDayMonthLong(job.progress[0].date)}</strong>
              </div>{/if}
            <JobTags {job} form={header} />
          </section>
          <section class="jcard paper-card flat contacts-card" id="job-contacts" aria-labelledby="job-contacts-title">
            <Contacts contacts={job.contacts} suggestion={job.companyBrief.contact} />
          </section>
          <section class="jcard paper-card flat docs-card" id="unterlagen" aria-labelledby="documents-title">
            <DocumentList docs={data.documents} />
          </section>
        </aside>
      </div>
    </div>
    <!-- Full width, mounted while hidden so drafts survive: the document view draws its own top bar. -->
    <div class="job-view" id="kommunikation" hidden={view !== "kommunikation"}>
      <Documents jobId={job.id} docs={data.documents} {job} contacts={job.contacts} />
    </div>
  </div>
{/key}

<style>
  :global(html:has(.job-page)) {
    scroll-behavior: smooth;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(html:has(.job-page)) {
      scroll-behavior: auto;
    }
  }
  .job-page {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .job-header {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    margin-bottom: 0;
  }
  .back {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--control-compact);
    color: var(--grey);
    font-size: var(--text-small);
    font-weight: 500;
    text-decoration: none;
  }
  .back:hover {
    color: var(--ink);
  }
  .job-main {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    min-width: 0;
  }
  .cols {
    display: flex;
    gap: var(--space-4);
    align-items: flex-start;
  }
  .job-center {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }
  .job-tab:not([hidden]) {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }
  .side {
    flex: none;
    width: 340px;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }
  /* Details: label left, value right, rows divided by a line. */
  .details {
    padding: var(--space-1) var(--space-6);
  }
  .details > :global(* + *),
  .detail-commute > :global(* + *) {
    border-top: 1px solid var(--line-soft);
  }
  .detail-commute > :global(.commute-more) {
    border-top: 0;
  }
  .details :global(.detail-row) {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-3);
    min-height: 52px;
    font-size: var(--text-small);
  }
  .detail-label {
    color: var(--grey);
  }
  .detail-row strong {
    font-weight: 600;
  }
  .m-only {
    display: none;
  }
  .job-main[hidden],
  .job-header[hidden],
  .job-view[hidden] {
    display: none;
  }
  .docs-card {
    display: flex;
    flex-direction: column;
  }
  .contacts-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .jcard :global(.card-head) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    min-height: 20px;
  }
  /* Below 1180px the side cards move under the centre column, side by side where they fit. */
  @media (max-width: 1180px) {
    .cols {
      flex-direction: column;
      align-items: stretch;
    }
    .side {
      width: auto;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      align-items: start;
    }
  }
  @media (max-width: 760px) {
    .details {
      padding: var(--space-1) var(--space-5);
    }
    .side {
      display: flex;
      align-items: stretch;
    }
    .m-only {
      display: flex;
    }
    .job-main :global(.btn-small),
    .job-main :global(details > summary) {
      min-height: var(--control);
    }
  }
</style>
