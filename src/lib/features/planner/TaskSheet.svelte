<script lang="ts" module>
  /** The sheet's copy of a task, taken when it opens; refreshes of the list don't touch it. */
  export interface TaskDraft {
    id: number;
    title: string;
    due_date: string;
    due_time: string;
    category: string;
    remind: string;
  }
</script>

<script lang="ts">
  /* "Aufgabe bearbeiten": Aufgabe, Fällig (quick picks
     Heute / Morgen / Nächste Woche / Kein Datum, a date, an optional time), Gehört zu and Erinnerung. Without a date
     there is no time and no reminder. The parent owns the draft and the save. */
  import { CATEGORY_LABELS, REMINDER_LABELS } from "../../copy/planner.ts";
  import { addDays, REMINDERS, TASK_CATEGORIES, TASK_TITLE_MAX } from "../../schemas/planner.ts";
  import EditSheet from "../../ui/EditSheet.svelte";

  let {
    draft = $bindable(),
    today,
    context = "",
    busy = false,
    error = "",
    onsave,
    ondelete,
    onclose,
  }: {
    draft: TaskDraft | null;
    today: string;
    context?: string;
    busy?: boolean;
    error?: string;
    onsave: () => void;
    ondelete: () => void;
    onclose: () => void;
  } = $props();

  const picks = $derived([
    { label: "Heute", value: today },
    { label: "Morgen", value: addDays(today, 1) },
    { label: "Nächste Woche", value: addDays(today, 7) },
    { label: "Kein Datum", value: "" },
  ]);
</script>

<EditSheet open={draft !== null} heading="Aufgabe bearbeiten" {context} {busy} {error} {onsave} {ondelete} {onclose}>
  {#if draft}
    <label class="sheet-field"
      >Aufgabe<textarea rows="2" maxlength={TASK_TITLE_MAX} bind:value={draft.title} required></textarea></label
    >
    <fieldset class="sheet-group">
      <legend class="sheet-legend">Fällig</legend>
      <div class="quick-picks">
        {#each picks as pick (pick.label)}<button
            type="button"
            class="quick-pick"
            aria-pressed={draft.due_date === pick.value}
            onclick={() => {
              if (draft) draft.due_date = pick.value;
            }}>{pick.label}</button
          >{/each}
      </div>
      <div class="due-fields">
        <label class="sheet-field"
          ><span class="visually-hidden">Datum</span><input type="date" bind:value={draft.due_date} /></label
        >
        <label class="sheet-field"
          ><span class="visually-hidden">Uhrzeit (optional)</span><input
            type="time"
            bind:value={draft.due_time}
            disabled={!draft.due_date}
          /></label
        >
      </div>
      <p class="sheet-hint">Uhrzeit ist optional.</p>
    </fieldset>
    <label class="sheet-field"
      >Gehört zu<select
        value={draft.category}
        onchange={(event) => {
          if (draft) draft.category = event.currentTarget.value;
        }}
        >{#each TASK_CATEGORIES as value (value)}<option {value}>{CATEGORY_LABELS[value]}</option>{/each}</select
      ></label
    >
    <label class="sheet-field"
      >Erinnerung{#if draft.due_date}<select
          value={draft.remind}
          onchange={(event) => {
            if (draft) draft.remind = event.currentTarget.value;
          }}
          >{#each REMINDERS as value (value)}<option {value}>{REMINDER_LABELS[value]}</option>{/each}</select
        >{:else}<select disabled aria-describedby="task-remind-hint"><option>Keine</option></select><span
          class="sheet-hint"
          id="task-remind-hint">Ohne Datum gibt es keine Erinnerung.</span
        >{/if}</label
    >
  {/if}
</EditSheet>

<style>
  .quick-picks {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .quick-pick {
    height: var(--control-compact);
    padding: 0 var(--space-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--paper);
    color: var(--ink);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .quick-pick:hover {
    border-color: var(--edge);
  }
  .quick-pick[aria-pressed="true"] {
    border-color: var(--fill);
    background: var(--fill);
    color: var(--on-fill);
  }
  .quick-pick:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .due-fields {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    gap: var(--space-2);
  }
</style>
