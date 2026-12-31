<script lang="ts">
  /* The job page's head: avatar, title, company and the
     ad's facts as pills, then the heart, the ad link and ⋯ (Angaben bearbeiten, Ich habe zurückgezogen,
     Archivieren / Wiederherstellen, Löschen). The status rail (JobStepper) and the tags (JobTags) save through the
     same header form, so one save at a time. */
  import { enhance, type SubmitFunction } from "$app/forms";
  import ActionMenu from "../../ui/ActionMenu.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import Select from "../../ui/Select.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { OFFLINE_HINT, WORK_MODE_LABELS } from "../../copy/job-page.ts";
  import { maxLength } from "../../schemas/fields.ts";
  import { detailsInput, WORK_MODES } from "../../schemas/job.ts";
  import type { JobPage } from "../../server/features/jobs/page.ts";
  import { JobForm } from "./job-form.svelte.ts";
  import { facts, initials } from "./present.ts";

  let {
    job,
    form,
    editing = false,
  }: {
    job: JobPage;
    /** The header's one save at a time, shared with the rail and the tags. */
    form: JobForm;
    /** ?edit=1: "Angaben bearbeiten" opens with the page. */
    editing?: boolean;
  } = $props();

  // svelte-ignore state_referenced_locally
  let open = $state(editing);
  let menu = $state<{ close(restoreFocus?: boolean): void }>();
  // svelte-ignore state_referenced_locally
  let title = $state(job.title);
  // svelte-ignore state_referenced_locally
  let company = $state(job.company);
  // svelte-ignore state_referenced_locally
  let location = $state(job.location);
  // svelte-ignore state_referenced_locally
  let url = $state(job.url);
  // svelte-ignore state_referenced_locally
  let workMode = $state(job.workMode);
  // svelte-ignore state_referenced_locally
  let applicationDate = $state(job.applicationDate ?? "");

  // Saved values that change elsewhere (a status change sets the date) follow into fields the user left alone.
  // svelte-ignore state_referenced_locally
  let savedMode = job.workMode;
  // svelte-ignore state_referenced_locally
  let savedDate = job.applicationDate ?? "";
  $effect.pre(() => {
    const mode = job.workMode;
    const date = job.applicationDate ?? "";
    if (workMode === savedMode) workMode = mode;
    if (applicationDate === savedDate) applicationDate = date;
    savedMode = mode;
    savedDate = date;
  });

  const limit = (name: "title" | "company" | "location" | "url") => maxLength(detailsInput.shape[name].unwrap());
  const modes = WORK_MODES.map((value) => ({ value, label: WORK_MODE_LABELS[value] ?? value }));
  // The ad's facts beside the company; the travel time has its own row in Details.
  const pills = $derived(facts(job));

  function edit() {
    if (!open) {
      title = job.title;
      company = job.company;
      location = job.location;
      url = job.url;
      workMode = job.workMode;
      applicationDate = job.applicationDate ?? "";
      form.reset();
    }
    open = true;
    menu?.close();
  }

  async function save() {
    const submitted = {
      title,
      company,
      location,
      url,
      work_mode: workMode,
      ...(applicationDate ? { application_date: applicationDate } : {}),
    };
    const saved = await form.send("details", submitted);
    // Typed on while it saved: the sheet stays open with the newer text.
    if (
      saved &&
      title === submitted.title &&
      company === submitted.company &&
      location === submitted.location &&
      url === submitted.url &&
      workMode === submitted.work_mode
    )
      open = false;
  }

  // In the sheet its fields show their own messages; the sheet's line keeps the rest.
  const SHEET_FIELDS = ["title", "company", "location", "url", "work_mode", "application_date"];
  const sheetError = $derived(form.rest(SHEET_FIELDS));
  const dirty = $derived(
    open &&
      (title !== job.title ||
        company !== job.company ||
        location !== job.location ||
        url !== job.url ||
        workMode !== job.workMode ||
        applicationDate !== (job.applicationDate ?? "")),
  );

  // The heart (1–3 stars count as favourite), shown at once and taken back when the save fails.
  const heart = new JobForm();
  let favourite = $derived(job.interest !== null);
  let heartError = $state("");
  const favouriteSubmit: SubmitFunction = async (input) => {
    if (heart.pending) return input.cancel();
    const before = favourite;
    favourite = !before;
    heartError = "";
    const after = await heart.submit(input);
    if (!after) return;
    return async (output) => {
      await after(output);
      if (output.result.type !== "success" && output.result.type !== "redirect") {
        favourite = before;
        heartError = "Favorit nicht gespeichert. Bitte erneut versuchen.";
      }
    };
  };

  // Löschen: its own state, so a header save does not block it.
  const remover = new JobForm();
  const deleteQuestion = $derived(
    `„${job.company || job.title || "diese Bewerbung"}“ endgültig löschen? Notizen, Dokumente und Aufgaben dazu werden mit gelöscht. Archivieren behält alles.`,
  );
  const otherError = $derived(heartError || remover.rest());
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty || form.pending) event.preventDefault();
  }}
/>

<div class="job-header-content">
  <div class="job-head">
    <span class="avatar" aria-hidden="true">{initials(job)}</span>
    <div class="job-name">
      <h1>{job.title || "Stelle ohne Titel"}</h1>
      <div class="job-meta l-cluster-center">
        <strong>{job.company || "Firma unbekannt"}</strong>
        {#each pills as fact, index (`${fact.kind}:${index}`)}{#if fact.url}<a
              class="pill fact"
              href={fact.url}
              title={fact.source}
              target={fact.external ? "_blank" : undefined}
              rel={fact.external ? "noopener noreferrer" : undefined}
              ><HeaderIcon size="sm" name={fact.icon} />{fact.label}</a
            >{:else}<span class="pill fact" title={fact.source}
              ><HeaderIcon size="sm" name={fact.icon} />{fact.label}</span
            >{/if}{/each}
        {#if job.archived}<span class="pill fact quiet"><HeaderIcon size="sm" name="archive" />Archiviert</span>{/if}
        {#if job.listingUnavailable}<span class="pill fact warn" title={OFFLINE_HINT}
            ><HeaderIcon size="sm" name="circle-alert" />Anzeige offline</span
          >{/if}
      </div>
    </div>
    <div class="job-actions">
      <form method="post" action="?/interest" use:enhance={favouriteSubmit}>
        <input type="hidden" name="interest" value={favourite ? "" : "3"} />
        <button
          type="submit"
          class="fav"
          aria-pressed={favourite}
          aria-label={favourite ? "Favorit, entfernen" : "Als Favorit markieren"}
          title={favourite ? "Favorit, entfernen" : "Als Favorit markieren"}
          disabled={heart.pending}><HeaderIcon name="heart" size="lg" /></button
        >
      </form>
      {#if /^https?:\/\//i.test(job.url)}<a
          class="job-open pill"
          href={job.url}
          target="_blank"
          rel="noopener"
          title={job.host}>Anzeige<HeaderIcon size="sm" name="arrow-up-right" /></a
        >{/if}
      <ActionMenu label="Weitere Aktionen" icon="more" iconOnly triggerClass="job-more" bind:this={menu}>
        <button id="edit-job" class="menu-item" type="button" aria-haspopup="dialog" onclick={edit}
          >Angaben bearbeiten</button
        >
        {#if !job.closed}<form method="post" action="?/withdraw" use:enhance={form.submit}>
            <button class="menu-item" type="submit" disabled={form.pending} onclick={() => menu?.close()}
              >Ich habe zurückgezogen</button
            >
          </form>{/if}
        <form method="post" action={job.archived ? "?/restore" : "?/archive"} use:enhance={form.submit}>
          <button class="menu-item" type="submit" disabled={form.pending} onclick={() => menu?.close()}
            >{job.archived ? "Wiederherstellen" : "Archivieren"}</button
          >
        </form>
        <form
          method="post"
          action="?/delete"
          use:enhance={(input) => {
            menu?.close();
            if (!window.confirm(deleteQuestion)) {
              input.cancel();
              return;
            }
            return remover.submit(input);
          }}
        >
          <button class="menu-item danger" type="submit" disabled={remover.pending}>Löschen</button>
        </form>
      </ActionMenu>
    </div>
  </div>
  <EditSheet
    id="job-edit"
    {open}
    heading="Angaben bearbeiten"
    context={job.title}
    busy={form.pending}
    error={sheetError}
    onsave={() => void save()}
    onclose={() => (open = false)}
  >
    <Field id="job-title" label="Stelle" errors={form.errors.title}>
      <input
        id="job-title"
        name="title"
        maxlength={limit("title")}
        bind:value={title}
        aria-invalid={Boolean(form.errors.title)}
      />
    </Field>
    <Field id="job-company" label="Firma" errors={form.errors.company}>
      <input
        id="job-company"
        name="company"
        maxlength={limit("company")}
        bind:value={company}
        aria-invalid={Boolean(form.errors.company)}
      />
    </Field>
    <Field id="job-location" label="Ort" errors={form.errors.location}>
      <input
        id="job-location"
        name="location"
        maxlength={limit("location")}
        bind:value={location}
        aria-invalid={Boolean(form.errors.location)}
      />
    </Field>
    <Field id="job-url" label="Link zur Anzeige" errors={form.errors.url}>
      <input
        id="job-url"
        name="url"
        type="url"
        maxlength={limit("url")}
        bind:value={url}
        aria-invalid={Boolean(form.errors.url)}
      />
    </Field>
    <Field
      id="job-work-mode"
      label="Arbeitsmodell"
      help="Deine Auswahl bleibt nach einer neuen Analyse erhalten."
      errors={form.errors.work_mode}
    >
      <Select
        id="job-work-mode"
        name="work_mode"
        options={modes}
        value={workMode}
        onchange={(event) => (workMode = event.currentTarget.value as typeof workMode)}
        aria-invalid={Boolean(form.errors.work_mode)}
      />
    </Field>
    <Field id="job-application-date" label="Bewerbung abgeschickt am" errors={form.errors.application_date}>
      <input
        id="job-application-date"
        name="application_date"
        type="date"
        bind:value={applicationDate}
        aria-invalid={Boolean(form.errors.application_date)}
      />
    </Field>
  </EditSheet>
  {#if !open && form.rest()}<StatusMessage kind="error">{form.rest()}</StatusMessage>{/if}
  {#if otherError}<StatusMessage kind="error">{otherError}</StatusMessage>{/if}
</div>

<style>
  .job-header-content {
    display: grid;
    gap: var(--space-4);
    min-width: 0;
  }
  .job-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--space-4) var(--space-5);
  }
  .avatar {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 64px;
    height: 64px;
    border-radius: var(--radius-lg);
    background: var(--fill);
    color: var(--on-fill);
    font-size: var(--text-subtitle);
    font-weight: 700;
  }
  .job-name {
    flex: 1 1 420px;
    min-width: 0;
  }
  .job-name h1 {
    overflow-wrap: anywhere;
  }
  /* Company, then the facts as white pills on the same line (no separators). */
  .job-meta {
    margin-top: var(--space-3);
  }
  .job-meta strong {
    margin-right: var(--space-1);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .fact {
    gap: var(--space-2);
    height: var(--control-compact);
    padding: 0 var(--space-3);
    background: var(--paper);
    color: var(--ink);
    text-decoration: none;
    white-space: nowrap;
  }
  a.fact:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  .fact.quiet {
    background: var(--chip);
    color: var(--grey);
  }
  .fact.warn {
    background: var(--warn-soft);
    color: var(--warn);
  }
  .job-actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-2);
  }
  .job-actions form {
    display: contents;
  }
  .job-actions :global(.action-menu-panel form) {
    display: contents;
  }
  .fav,
  .job-actions :global(.job-more) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--control);
    height: var(--control);
    border-radius: var(--radius-pill);
    background: var(--paper);
    color: var(--ink);
  }
  /* ActionMenu draws the ⋯ icon without a size. */
  .job-actions :global(.job-more svg.lucide) {
    width: var(--icon-lg);
    height: var(--icon-lg);
    margin: 0;
  }
  .fav[aria-pressed="true"] {
    background: var(--fill);
    color: var(--marker);
  }
  .fav[aria-pressed="true"] :global(svg.lucide) {
    fill: var(--marker);
  }
  .fav:focus-visible,
  .job-open:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .job-open {
    gap: var(--space-2);
    height: var(--control);
    padding: 0 var(--space-5);
    background: var(--paper);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
    text-decoration: none;
    white-space: nowrap;
  }
  .job-open:hover {
    color: var(--ink);
    background: var(--hover);
  }
  .fav:hover:not([aria-pressed="true"]),
  .job-actions :global(.job-more:hover) {
    background: var(--hover);
  }
  /* Desktop: title and actions on the first row, the company line below spanning under the actions too. */
  @media (min-width: 761px) {
    .job-head {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      row-gap: var(--space-3);
    }
    .avatar {
      grid-row: 1 / span 2;
    }
    .job-name {
      display: contents;
    }
    .job-name h1 {
      grid-area: 1 / 2;
      align-self: center;
    }
    .job-meta {
      grid-area: 2 / 2 / 3 / -1;
      margin-top: 0;
    }
    .job-actions {
      grid-area: 1 / 3;
    }
  }
  /* Phones (Mobil_Bewerbung): no avatar, the actions on their own line. */
  @media (max-width: 760px) {
    .avatar {
      display: none;
    }
    .job-actions {
      flex: 1 1 100%;
    }
  }
</style>
