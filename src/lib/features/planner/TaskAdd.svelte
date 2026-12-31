<script lang="ts">
  /* The Aufgaben card's add row: the title and "Hinzufügen" in
     one row (Enter adds); once something is typed, the due pills Heute (default) / Morgen / In 1 Woche / Datum …,
     where "Datum …" adds a date and an optional time. A new task is always dated. The retry key makes a lost answer
     save once; a success clears the title and time and takes a new key. Without JavaScript it is a plain form. */
  import { TASK_TITLE_MAX } from "../../schemas/planner.ts";
  import Button from "../../ui/Button.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { postAction } from "../notes/submit.ts";

  let { jobId, busy = $bindable(false) }: { jobId: number; busy?: boolean } = $props();

  const WHEN = [
    ["0", "Heute"],
    ["1", "Morgen"],
    ["7", "In 1 Woche"],
    ["date", "Datum …"],
  ] as const;

  let title = $state("");
  let when = $state("0");
  let date = $state("");
  let time = $state("");
  let key = $state(crypto.randomUUID());
  let errors = $state<string[]>([]);

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !title.trim()) return;
    busy = true;
    errors = [];
    const sent = { title, when, due_date: when === "date" ? date : "", due_time: when === "date" ? time : "", key };
    const result = await postAction(`/jobs/${jobId}/tasks?/create`, sent);
    busy = false;
    if (result.type === "success") {
      toast("Gespeichert");
      // Typed on meanwhile: keep the newer draft.
      if (title === sent.title) title = "";
      time = "";
      key = crypto.randomUUID();
      return;
    }
    const fields = result.type === "failure" ? (result.data as { errors?: Record<string, string[]> })?.errors : null;
    errors = fields ? Object.values(fields).flat() : ["Nicht gespeichert. Bitte erneut versuchen."];
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (title.trim() || busy) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>

<form class="task-form" method="post" action="/jobs/{jobId}/tasks?/create" aria-busy={busy} onsubmit={add}>
  <input type="hidden" name="key" value={key} />
  <div class="task-row l-cluster-center">
    <input
      class="task-title"
      name="title"
      aria-label="Neue Aufgabe"
      placeholder="Neue Aufgabe …"
      maxlength={TASK_TITLE_MAX}
      bind:value={title}
      required
    />
    <Button size="small" type="submit" {busy} disabled={!title.trim()}>Hinzufügen</Button>
  </div>
  <div class="task-row l-cluster-center" hidden={!title.trim()}>
    <fieldset class="task-when">
      <legend class="visually-hidden">Fällig</legend>
      {#each WHEN as [value, label] (value)}<label class="pill"
          ><input type="radio" name="when" {value} bind:group={when} />{label}</label
        >{/each}
    </fieldset>
    {#if when === "date"}<input
        class="task-date"
        name="due_date"
        aria-label="Datum"
        type="date"
        bind:value={date}
        required
      /><input
        class="task-time"
        name="due_time"
        aria-label="Uhrzeit (optional)"
        title="Uhrzeit (optional)"
        type="time"
        bind:value={time}
      />{/if}
  </div>
  {#each errors as message (message)}<StatusMessage kind="error">{message}</StatusMessage>{/each}
</form>

<style>
  .task-form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    min-width: 0;
  }
  .task-form > :global(.status-message) {
    flex-basis: 100%;
  }
  .task-row {
    flex-basis: 100%;
    min-width: 0;
  }
  .task-row[hidden] {
    display: none;
  }
  .task-title {
    flex: 1 1 0;
    min-width: 6rem;
    min-height: var(--control-small);
    font-size: var(--text-small);
  }
  .task-row > :global(.btn) {
    flex: none;
  }
  .task-date,
  .task-time {
    width: auto;
    min-width: 0;
  }
  .task-when {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  .task-when label {
    height: var(--control-compact);
    padding: 0 var(--space-3);
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font-weight: 600;
  }
  .task-when label:hover {
    border-color: var(--edge);
  }
  .task-when input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .task-when label:has(input:checked) {
    border-color: var(--fill);
    background: var(--fill);
    color: var(--on-fill);
  }
  .task-when label:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  @media (max-width: 760px) {
    .task-when label {
      height: var(--control);
    }
  }
</style>
