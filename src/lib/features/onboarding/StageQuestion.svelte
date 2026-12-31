<script lang="ts" module>
  /** Step 2's descriptions of the job types. */
  export const JOB_TYPES: Record<string, string> = {
    Festanstellung: "Voll- oder Teilzeit, unbefristet",
    Werkstudent: "Neben dem Studium",
    Praktikum: "Pflicht- oder freiwillig",
    Ausbildung: "Betrieblich oder schulisch",
    "Duales Studium": "Hochschule und Betrieb im Wechsel",
    Trainee: "Einstiegsprogramm nach dem Studium",
  };
  export const GROUP_LABELS: Record<string, string> = {
    wanted_job_types: "Art der Stelle",
    wanted_fields: "Bereiche",
    excluded_keywords: "Ausschlüsse",
  };
</script>

<script lang="ts">
  /* The question steps: the name (step 1), the term groups (steps 2/3), Wohnort and Umkreis with exclusions (step 4).
     One form posting to ?/question; the page's buttons submit it with action continue, skip or later. The page owns
     the drafts (the live preview shows them) and binds them here. */
  import type { SubmitFunction } from "$app/forms";
  import { enhance } from "$app/forms";
  import type { Snippet } from "svelte";
  import type { OnboardingData } from "#lib/server/features/onboarding/page.ts";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let {
    data,
    firstName = $bindable(),
    picks = $bindable(),
    place = $bindable(),
    errors,
    status,
    submit,
    changed,
  }: {
    data: OnboardingData;
    firstName: string;
    picks: Record<string, string[]>;
    place: { city: string; radius: string };
    errors: Record<string, string[]>;
    status: Snippet;
    submit: SubmitFunction;
    changed: () => void;
  } = $props();
</script>

<form
  id="onboarding-question"
  class="fields l-stack"
  method="post"
  action="?/question"
  use:enhance={submit}
  oninput={changed}
>
  <input type="hidden" name="step" value={data.step} />
  {@render status()}
  {#if data.step === 1}<label class="label" for="onboarding-name-first_name"
      >Vorname<input
        id="onboarding-name-first_name"
        class="name-input"
        name="first_name"
        bind:value={firstName}
        maxlength="150"
        autocomplete="given-name"
        placeholder="Dein Vorname"
        aria-invalid={Boolean(errors.first_name?.length)}
      /></label
    ><FieldErrors messages={errors.first_name ?? []} />{:else}
    {#if data.place}<label class="label place-city"
        >Wohnort<input
          name="city"
          bind:value={place.city}
          maxlength="100"
          autocomplete="address-level2"
          placeholder="z. B. 72108 Rottenburg"
          aria-invalid={Boolean(errors.city?.length)}
        /><span class="text-meta">Nur für Pendelzeiten und Vorschläge, wird nicht geteilt.</span></label
      ><FieldErrors messages={errors.city ?? []} />
      <div class="label">
        <span id="onboarding-radius">Umkreis</span>
        <!-- No choice sends radius="" (the hidden input comes first, a checked radio overrides it). -->
        <input type="hidden" name="radius" value="" />
        <div class="segmented-tabs radius" role="radiogroup" aria-labelledby="onboarding-radius">
          {#each data.place.radii as value (value)}<label
              ><input
                type="radio"
                class="visually-hidden"
                name="radius"
                {value}
                checked={place.radius === value}
                onclick={() => {
                  place.radius = place.radius === value ? "" : value;
                  changed();
                }}
              />{value === "remote" ? "Remote" : `${value} km`}</label
            >{/each}
        </div>
        <FieldErrors messages={errors.radius ?? []} />
      </div>{/if}
    {#each data.groups ?? [] as group (group.field)}<fieldset class="choices">
        <legend class="label"
          >{GROUP_LABELS[group.field]}{#if group.field === "excluded_keywords"}, optional{/if}</legend
        >
        <div class="chips l-cluster">
          {#each group.choices as choice (choice)}<label
              class="choice pill pill-grey"
              title={(group.field === "wanted_job_types" && JOB_TYPES[choice]) || undefined}
              ><input
                type="checkbox"
                class="visually-hidden"
                name={group.field}
                bind:group={picks[group.field]}
                value={choice}
              />{#if picks[group.field]?.includes(choice)}<HeaderIcon size="sm" name="check" />{/if}{choice}</label
            >{/each}
        </div>
        <FieldErrors messages={[...(errors[group.field] ?? []), ...(errors[`${group.field}_extra`] ?? [])]} />
      </fieldset>{/each}
  {/if}
</form>

<style>
  /* .fields repeats in StageCv: small, and each screen stays self-contained. */
  .fields {
    gap: var(--space-6);
  }
  .fields > :global(.status-message) {
    margin: 0;
  }
  /* Labels above fields and chip groups: small, grey, semibold. */
  .label {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    color: var(--grey);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .name-input,
  .place-city input {
    width: 100%;
    height: 48px;
    padding: 0 var(--space-4);
    border: 0;
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-ui);
    font-weight: 500;
  }
  .name-input {
    height: 56px;
    font-size: var(--text-subtitle);
  }
  .radius {
    align-self: flex-start;
  }
  /* The segmented look (components.css .segmented-tabs) on labels around radios. */
  .radius > label {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    min-height: 36px;
    padding: 0 var(--space-4);
    color: var(--ink-soft);
    font-size: var(--text-small);
    font-weight: 600;
    border-radius: var(--radius-pill);
    white-space: nowrap;
    cursor: pointer;
  }
  .radius > label:has(input:checked) {
    color: var(--ink);
    background: var(--paper);
    box-shadow: 0 1px 3px rgb(12 13 11 / 0.1);
  }
  .radius > label:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .choices {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .choices > .label {
    margin-bottom: var(--space-2);
  }
  .choice {
    gap: var(--space-2);
    min-height: var(--control-compact);
    cursor: pointer;
  }
  .choice:has(input:checked) {
    background: var(--fill);
    color: var(--on-fill);
  }
  .choice:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  @media (max-width: 760px) {
    .name-input,
    .place-city input {
      font-size: var(--text-body); /* no iOS zoom */
    }
    .radius {
      align-self: stretch;
    }
    .radius > label {
      flex: 1;
      padding: 0 var(--space-2);
    }
  }
</style>
