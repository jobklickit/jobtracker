<script lang="ts">
  /* The setup (design: Onboarding): a step card beside the ink "So sehen wir dich" card. Five steps over the server's
     pages: name; CV upload and review; job types and fields (one screen; step 3 is only reached by old links); place
     and exclusions; finish. Every step is a form posting to one of the page's actions; a saved step redirects to the
     next with its notice as a toast. Unsaved input asks before leaving. */
  import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
  import { enhance } from "$app/forms";
  import { onMount, untrack } from "svelte";
  import type { OnboardingData } from "#lib/server/features/onboarding/page.ts";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import ThemeToggle from "../../ui/shell/ThemeToggle.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { DISCARD, StepForm, type FieldErrors } from "./form.svelte.ts";
  import OnboardingPreview from "./OnboardingPreview.svelte";
  import StageCv from "./StageCv.svelte";
  import StageFinish from "./StageFinish.svelte";
  import StageQuestion from "./StageQuestion.svelte";

  let {
    data,
    form = null,
  }: {
    data: OnboardingData;
    /** A refused action's answer without JavaScript (with it, each form keeps its own messages). */
    form?: { errors?: FieldErrors; values?: Record<string, string> } | null;
  } = $props();

  const questionForm = new StepForm();
  const cvForm = new StepForm({
    confirm: (submitter) =>
      submitter?.getAttribute("value") === "delete"
        ? "Lebenslauf löschen?"
        : reviewForm.dirty
          ? "Ungespeicherte Profiländerungen verwerfen?"
          : "",
  });
  const reviewForm = new StepForm();
  const finishForm = new StepForm();
  const laterForm = new StepForm();
  const forms = [questionForm, cvForm, reviewForm, finishForm, laterForm];
  const pending = $derived(forms.some((each) => each.pending));

  // The question step's drafts: the preview shows them before they are saved.
  const picksOf = (next: OnboardingData) =>
    Object.fromEntries((next.groups ?? []).map((group) => [group.field, [...group.selected]]));
  const placeOf = (next: OnboardingData) => ({ city: next.place?.city ?? "", radius: next.place?.radius ?? "" });
  let firstName = $state(untrack(() => form?.values?.first_name ?? data.firstName ?? ""));
  let picks = $state<Record<string, string[]>>(untrack(() => picksOf(data)));
  let place = $state(untrack(() => placeOf(data)));
  let file = $state<File | null>(null);
  // The review's "Angaben bearbeiten" stays open when coming back to the CV screen.
  let editOpen = $state(false);

  // A new page (another step, or fresh data): the drafts follow unless the user is typing.
  $effect(() => {
    const next = data;
    untrack(() => {
      if (questionForm.dirty) return;
      firstName = next.firstName ?? "";
      picks = picksOf(next);
      place = placeOf(next);
    });
  });
  afterNavigate(({ type }) => {
    if (type === "enter") return;
    file = null;
    questionForm.dirty = false;
    reviewForm.dirty = false;
  });

  const dirty = $derived(questionForm.dirty || reviewForm.dirty || file !== null);
  beforeNavigate((navigation) => {
    if (pending || !dirty || navigation.willUnload) return;
    if (!window.confirm(DISCARD)) navigation.cancel();
  });

  // A CV read in the background: when it finishes, its notice, and on to the review of what it found.
  let readBefore = untrack(() => data.cv.read?.state);
  $effect(() => {
    const read = data.cv.read;
    const before = readBefore;
    readBefore = read?.state;
    if (before !== "pending" || !read || read.mode !== "draft" || read.state !== "done") return;
    untrack(() => {
      toast(read.message);
      if (data.stage === "cv" && data.cv.ready) void goto("/onboarding/review");
    });
  });

  const errorsOf = (step: StepForm): FieldErrors =>
    Object.keys(step.errors).length ? step.errors : (form?.errors ?? {});
  const stageForm = $derived(data.stage === "question" ? questionForm : data.stage === "finish" ? finishForm : cvForm);
  const errors = $derived(errorsOf(stageForm));
  // The messages not shown at a field: under the heading.
  const FIELD_NAMES = ["first_name", "city", "radius", "cv", "wanted_job_types", "wanted_fields", "excluded_keywords"];
  const messages = $derived(
    [
      ...Object.entries(errors)
        .filter(([name]) => !FIELD_NAMES.some((field) => name === field || name === `${field}_extra`))
        .flatMap(([, list]) => list),
      ...(data.stage !== "question" ? laterForm.messages : []),
    ].filter(Boolean),
  );

  const STEPS = ["Name", "Lebenslauf", "Was du suchst", "Ort und Ausschlüsse", "Fertig"];
  const displayStep = $derived(
    data.stage === "question" ? (data.step === 1 ? 1 : data.step === 4 ? 4 : 3) : data.stage === "finish" ? 5 : 2,
  );
  const backUrl = $derived(
    data.stage === "cv"
      ? "/onboarding?step=1"
      : data.stage === "review"
        ? "/onboarding/cv"
        : data.stage === "question" && data.step > 1
          ? data.step === 2
            ? "/onboarding/cv"
            : "/onboarding?step=2"
          : data.stage === "finish"
            ? "/onboarding?step=4"
            : "",
  );
  const stepLabel = $derived(`Schritt ${displayStep} von 5: ${STEPS[displayStep - 1]}`);
  const reading = $derived(data.cv.read?.state === "pending" && data.cv.read.mode === "draft");

  // Live preview: the saved profile, with the current screen's unsaved choices and name.
  const preview = $derived.by(() => {
    const p = data.preview;
    const pick = (field: string, saved: string[]) => (data.stage === "question" && picks[field] ? picks[field] : saved);
    const city = data.place ? place.city.trim() : p.city;
    const radius = data.place ? place.radius : p.radius;
    const name = data.stage === "question" && data.step === 1 ? firstName : p.name;
    return {
      name: name.trim(),
      headline: p.headline,
      cv: data.cv.name
        ? p.skills
          ? `${p.skills} Skills erkannt`
          : "Hochgeladen"
        : file
          ? "Noch nicht hochgeladen"
          : "",
      types: pick("wanted_job_types", p.wantedJobTypes),
      fields: pick("wanted_fields", p.wantedFields),
      excluded: pick("excluded_keywords", p.excludedKeywords),
      place: [city, radius === "remote" ? "Remote" : radius ? `${radius} km` : ""].filter(Boolean).join(", "),
      percent: p.percent,
    };
  });

  // The finish row "Entdecken": the job database's count for the saved wishes (no AI); hidden while it can't answer.
  let matches = $state<number | null>(null);
  let mounted = $state(false);
  onMount(() => {
    mounted = true;
  });
  $effect(() => {
    if (!mounted || data.stage !== "finish") return;
    let current = true;
    fetch("/profile/search-count", { headers: { accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((result: { count?: unknown } | null) => {
        if (current) matches = typeof result?.count === "number" ? result.count : null;
      })
      .catch(() => {
        if (current) matches = null;
      });
    return () => {
      current = false;
    };
  });
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty || pending) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>
{#snippet status()}
  {#each messages as message}<StatusMessage kind="error">{message}</StatusMessage>{/each}
{/snippet}
{#snippet heading(title: string, subtitle: string)}
  <header class="step-head">
    <h1 id="onboarding-title">{title}</h1>
    <p class="sub">{subtitle}</p>
  </header>
{/snippet}
<form id="onboarding-later" method="post" action="?/later" hidden use:enhance={laterForm.submit}></form>
<header class="ob-bar">
  <a class="brand" href="/">jobklick.it</a>
  <span class="spacer"></span>
  {#if data.stage !== "finish"}<Button
      variant="quiet"
      type="submit"
      form={data.stage === "question" ? "onboarding-question" : "onboarding-later"}
      name={data.stage === "question" ? "action" : undefined}
      value={data.stage === "question" ? "later" : undefined}
      formnovalidate
      disabled={pending}>Später einrichten</Button
    >{/if}
  <ThemeToggle />
</header>
<div class="ob-main">
  <div class="progress l-row">
    <span
      class="segs"
      role="progressbar"
      aria-label="Fortschritt"
      aria-valuemin="1"
      aria-valuemax="5"
      aria-valuenow={displayStep}
      aria-valuetext={stepLabel}
      >{#each [1, 2, 3, 4, 5] as segment}<span class:done={segment <= displayStep}></span>{/each}</span
    ><span class="step-label text-meta">{stepLabel}</span>
  </div>
  <div class="ob-grid">
    <section class="ob-card paper-card flat" aria-labelledby="onboarding-title">
      {#if data.stage === "question"}
        {#if data.step === 1}{@render heading(
            "Willkommen! Wie dürfen wir dich nennen?",
            "In 2 Minuten eingerichtet. Alles lässt sich später im Profil ändern.",
          )}{:else if data.step === 4}{@render heading(
            "Wo, und was auf keinen Fall?",
            "Damit Vorschläge und Pendelzeiten stimmen.",
          )}{:else}{@render heading("Was suchst du?", "Wähl alles, was infrage kommt.")}{/if}
        <StageQuestion
          {data}
          bind:firstName
          bind:picks
          bind:place
          {errors}
          {status}
          submit={questionForm.submit}
          changed={() => (questionForm.dirty = true)}
        />
      {:else if data.stage === "cv" || data.stage === "review"}
        {@render heading(
          "Lebenslauf hochladen",
          "Daraus füllen wir dein Profil vor: die Grundlage für Passung, Anschreiben und Vorschläge.",
        )}
        <StageCv
          {data}
          {pending}
          bind:file
          bind:editOpen
          {errors}
          {status}
          submit={cvForm.submit}
          review={{
            errors: errorsOf(reviewForm),
            pending: reviewForm.pending,
            dirty: reviewForm.dirty,
            submit: reviewForm.submit,
            changed: () => (reviewForm.dirty = true),
          }}
        />
      {:else if data.stage === "finish"}
        <header class="step-head">
          <span class="badge" aria-hidden="true"><HeaderIcon size="xl" name="check" /></span>
          <h1 id="onboarding-title">Startklar, {preview.name || "du"}!</h1>
          <p class="sub">Womit möchtest du anfangen?</p>
        </header>
        {@render status()}
        <form id="onboarding-finish" method="post" action="?/finish" hidden use:enhance={finishForm.submit}>
          <input type="hidden" name="action" value="finish" />
        </form>
        <StageFinish form="onboarding-finish" {matches} {pending} />
      {/if}
      <div class="nav">
        {#if backUrl && data.stage !== "finish"}<Button variant="quiet" href={backUrl}>Zurück</Button>{/if}
        <span class="spacer"></span>
        {#if data.stage === "finish"}<Button variant="ink" type="submit" form="onboarding-finish" disabled={pending}
            >Zum Start</Button
          >{:else}
          {#if data.stage !== "question" || data.step !== 1}<Button
              variant="quiet"
              type="submit"
              form={data.stage === "question" ? "onboarding-question" : "onboarding-cv-form"}
              name="action"
              value="skip"
              formnovalidate
              disabled={pending}>Überspringen</Button
            >{/if}
          {#if data.stage === "question"}<Button
              type="submit"
              form="onboarding-question"
              name="action"
              value="continue"
              variant="ink"
              disabled={pending}>{data.step === 4 ? "Einrichtung abschließen" : "Weiter"}</Button
            >{:else if data.stage === "review"}<Button
              type="submit"
              variant="ink"
              form="onboarding-profile-form"
              name="action"
              value="continue"
              disabled={pending}>Weiter</Button
            >{:else if file}<Button
              type="submit"
              form="onboarding-cv-form"
              name="action"
              value="upload"
              variant="ink"
              ai={data.canUseAi}
              busy={cvForm.pending}>{data.canUseAi ? "Hochladen und einlesen" : "Hochladen"}</Button
            >{:else if data.cv.name && data.cv.ready}<Button
              type="submit"
              form="onboarding-cv-form"
              name="action"
              value="continue_saved"
              variant="ink"
              disabled={pending}>Erkannte Angaben prüfen</Button
            >{:else if data.cv.name && data.canUseAi}<Button
              type="submit"
              form="onboarding-cv-form"
              name="action"
              value="read_saved"
              variant="ink"
              ai
              busy={cvForm.pending || reading}>Einlesen</Button
            >{:else}<Button
              type="submit"
              form="onboarding-cv-form"
              name="action"
              value="skip"
              variant="ink"
              disabled={pending}>Weiter</Button
            >{/if}
        {/if}
      </div>
    </section>

    <OnboardingPreview {preview} hasCv={Boolean(data.cv.name)} />
  </div>
</div>

<style>
  /* Design: Onboarding. A step card beside the ink "So sehen wir dich" card, on the tinted page (shell.css
     .onboarding-page). Phones (Mobil_Onboarding): one column, no preview card. */
  .ob-bar,
  .ob-main {
    width: 100%;
    max-width: 1160px;
    margin: 0 auto;
    padding-inline: var(--space-12);
  }
  .ob-bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 76px;
  }
  .brand {
    font-size: var(--text-section);
    letter-spacing: -0.03em;
    color: var(--ink);
  }
  .spacer {
    flex: 1;
  }
  .ob-bar :global(.theme-toggle) {
    display: inline-grid;
    place-items: center;
    width: var(--control);
    height: var(--control);
    border-radius: 50%;
    color: var(--ink);
  }
  .ob-bar :global(.theme-toggle:hover) {
    background: var(--hover);
  }
  .ob-main {
    padding-bottom: var(--space-12);
  }
  .progress {
    margin-bottom: var(--space-6);
  }
  .segs {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: var(--space-2);
  }
  .segs span {
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--line);
  }
  .segs .done {
    background: var(--ink);
  }
  .step-label {
    white-space: nowrap;
  }
  .ob-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    align-items: start;
    gap: var(--space-4);
  }
  .ob-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    min-height: 480px;
    padding: var(--space-8);
  }
  .step-head {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .sub {
    color: var(--grey);
    font-size: var(--text-subtitle);
    line-height: 1.5;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--marker);
    color: var(--on-marker);
  }
  .badge :global(svg.lucide) {
    stroke-width: 2.6;
  }
  .nav {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: auto;
    padding-top: var(--space-2);
  }
  @media (max-width: 900px) {
    .ob-bar,
    .ob-main {
      padding-inline: var(--space-5);
    }
    .ob-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 760px) {
    .ob-card {
      min-height: 0;
      padding: var(--space-6) var(--space-5);
    }
    .step-label {
      white-space: normal;
      text-align: right;
    }
    /* The main action gets its own full-width row. */
    .nav {
      flex-wrap: wrap;
    }
    .nav > :global(.btn:last-child) {
      flex: 1 1 100%;
      order: 1;
    }
  }
</style>
