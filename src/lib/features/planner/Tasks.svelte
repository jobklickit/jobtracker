<script lang="ts">
  /* The job page's Aufgaben card: "<n> offen", the tasks with a check button,
     the title and due line, and a pencil; the first three, then "Alle N anzeigen" (a task linked by #action-<id> or
     open in the sheet stays visible); the add row. The title or the pencil opens the edit sheet (TaskSheet).

     Data: `tasks` and `today` come from the job page's load (`jobPlanner`); every write posts to the actions of
     /jobs/<id>/tasks and the load runs again, so the list arrives fresh as props. Local state is only what isn't
     saved: the sheet's copy, the add row's draft (TaskAdd), the folding. Without JavaScript the check buttons and
     the add row are plain form posts that come back to /jobs/<id>#aufgaben. */
  import { onMount } from "svelte";
  import type { Task } from "#lib/server/features/planner/rules.ts";
  import Card from "../../ui/Card.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { toast } from "../../ui/toast.svelte.ts";
  import { postAction, problem, type FieldValue } from "../notes/submit.ts";
  import { dueLine, isLate, statusPrefix } from "./present.ts";
  import TaskAdd from "./TaskAdd.svelte";
  import TaskSheet, { type TaskDraft } from "./TaskSheet.svelte";

  let {
    jobId,
    tasks,
    today,
    context = "",
  }: {
    jobId: number;
    tasks: Task[];
    today: string;
    /** The sheet's context line, e.g. "Firma, Stellentitel". */
    context?: string;
  } = $props();

  const SHOWN = 3;
  const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
  let expanded = $state(false);
  let target = $state("");
  let busy = $state(false);
  let error = $state("");

  let sheet = $state<TaskDraft | null>(null);
  let baseline = "";
  let sheetError = $state("");
  const snapshot = (task: Task): TaskDraft => ({
    id: task.id,
    title: task.title,
    due_date: task.dueDate ?? "",
    due_time: task.dueTime ?? "",
    category: task.category,
    remind: task.dueDate ? task.remind : "none",
  });
  const sheetDirty = $derived(
    sheet !== null && JSON.stringify({ ...sheet, remind: sheet.due_date ? sheet.remind : "none" }) !== baseline,
  );

  function openSheet(task: Task) {
    baseline = JSON.stringify(snapshot(task));
    sheet = snapshot(task);
    sheetError = "";
  }

  /** Posts to `?/<action>`; true once saved and the page data is fresh. A sheet's failure shows in the sheet. */
  async function save(action: string, fields: Record<string, FieldValue>, inSheet = false): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = sheetError = "";
    const result = await postAction(`/jobs/${jobId}/tasks?/${action}`, fields);
    busy = false;
    if (result.type === "success") {
      toast("Gespeichert");
      return true;
    }
    if (inSheet) sheetError = problem(result, NOT_SAVED);
    else error = problem(result, NOT_SAVED);
    return false;
  }

  async function saveSheet() {
    if (!sheet) return;
    if (!sheet.title.trim()) {
      sheetError = "Bitte gib der Aufgabe einen Titel.";
      return;
    }
    const undated = !sheet.due_date;
    const sent = {
      id: sheet.id,
      title: sheet.title,
      due_date: sheet.due_date,
      due_time: undated ? "" : sheet.due_time,
      category: sheet.category,
      remind: undated ? "none" : sheet.remind,
    };
    if (await save("edit", sent, true)) sheet = null;
  }

  async function deleteSheet() {
    if (!sheet || !window.confirm("Diese Aufgabe löschen?")) return;
    if (await save("delete", { id: sheet.id }, true)) sheet = null;
  }

  function check(event: SubmitEvent, task: Task) {
    event.preventDefault();
    void save("complete", { id: task.id, completed: !task.completed });
  }

  onMount(() => {
    const follow = () => (target = window.location.hash);
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  });
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (sheetDirty || busy) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>

<Card title="Aufgaben" id="aufgaben" class="tasks-panel">
  {#snippet pills()}<span class="tasks-open">{tasks.filter((task) => !task.completed).length} offen</span>{/snippet}
  {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
  <ul class="action-list l-list">
    {#each tasks as task, index (task.id)}
      <li
        hidden={!expanded && index >= SHOWN && sheet?.id !== task.id && target !== `#action-${task.id}`}
        class="action-row"
        class:done={task.completed}
        class:late={isLate(task, today)}
        id="action-{task.id}"
      >
        <form method="post" action="/jobs/{jobId}/tasks?/complete" onsubmit={(event) => check(event, task)}>
          <input type="hidden" name="id" value={task.id} />
          <input type="hidden" name="completed" value={String(!task.completed)} />
          <button
            class="action-check"
            type="submit"
            disabled={busy}
            aria-label="{task.title}: {task.completed ? 'wieder öffnen' : 'erledigen'}"
            aria-pressed={task.completed}
            ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></button
          >
        </form>
        <button type="button" class="task-open" onclick={() => openSheet(task)}
          ><span class="task-name">{task.title}</span><span class="action-meta"
            >{#if statusPrefix(task)}<span class="action-state">{statusPrefix(task)}</span>{/if}{#if task.dueDate}<time
                datetime={task.dueDate}>{dueLine(task, today)}</time
              >{:else}ohne Datum{/if}</span
          ></button
        >
        <button
          type="button"
          class="task-edit"
          aria-label="{task.title} bearbeiten"
          title="Bearbeiten"
          onclick={() => openSheet(task)}><HeaderIcon size="md" name="pencil" /></button
        >
      </li>
    {:else}<li class="empty">Noch keine Aufgaben.</li>{/each}
  </ul>
  {#if tasks.length > SHOWN}<button
      type="button"
      class="tasks-more"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}>{expanded ? "Weniger anzeigen" : `Alle ${tasks.length} anzeigen`}</button
    >{/if}
  <h3 class="visually-hidden">Aufgabe hinzufügen</h3>
  <TaskAdd {jobId} />
</Card>

<TaskSheet
  bind:draft={sheet}
  {today}
  {context}
  {busy}
  error={sheetError}
  onsave={() => void saveSheet()}
  ondelete={() => void deleteSheet()}
  onclose={() => (sheet = null)}
/>

<style>
  .tasks-open {
    font-size: var(--text-small);
    color: var(--grey);
  }
  .action-row {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-1) var(--space-3);
    padding-block: var(--space-2);
    scroll-margin-top: var(--space-4);
  }
  .action-row[hidden] {
    display: none;
  }
  .action-row + .action-row {
    border-top: 1px solid var(--line-soft);
  }
  .action-row:target {
    background: var(--marker-soft);
  }
  .action-row form {
    display: contents;
  }
  .tasks-more {
    align-self: flex-start;
    padding: var(--space-1) 0;
    font-size: var(--text-small);
    font-weight: 600;
    text-decoration: underline;
  }
  .empty {
    color: var(--grey);
    font-size: var(--text-small);
  }
  .action-check {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin-top: var(--space-half);
    border: var(--border) solid var(--edge);
    border-radius: var(--radius-sm);
    color: var(--ink);
    transition:
      background 0.15s,
      border-color 0.15s;
  }
  .action-check svg {
    width: var(--icon-sm);
    height: var(--icon-sm);
    fill: none;
    stroke: currentColor;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0;
    transition: opacity 0.15s;
  }
  .action-check:hover svg,
  .action-check:focus-visible svg {
    opacity: 0.35;
  }
  .action-check:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .action-check:disabled {
    cursor: progress;
  }
  .late .action-check {
    border-color: var(--danger);
  }
  .action-check[aria-pressed="true"] {
    background: var(--fill);
    border-color: var(--fill);
    color: var(--on-fill);
  }
  .action-check[aria-pressed="true"] svg {
    opacity: 1;
  }
  .task-open {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    color: var(--ink);
    font-size: var(--text-small);
    line-height: 1.4;
    text-align: left;
  }
  .task-name {
    overflow-wrap: anywhere;
  }
  .task-open:hover .task-name {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .task-open:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }
  .done .task-name {
    text-decoration: line-through;
    color: var(--grey);
  }
  .action-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-2);
    color: var(--grey);
    font-size: var(--text-caption);
    font-variant-numeric: tabular-nums;
  }
  .action-state {
    font-weight: 600;
  }
  .late:not(.done) .action-meta {
    color: var(--danger);
  }
  .task-edit {
    position: relative;
    display: grid;
    place-items: center;
    justify-self: end;
    width: var(--control-compact);
    height: var(--control-compact);
    border: 1px solid var(--line);
    border-radius: var(--radius-item);
    background: var(--paper);
    color: var(--ink);
  }
  .task-edit:hover {
    border-color: var(--edge);
  }
  .task-edit:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  @media (max-width: 760px) {
    .task-edit::after {
      content: "";
      position: absolute;
      inset: calc(-1 * var(--space-1));
    }
    .action-check {
      position: relative;
      width: 28px;
      height: 28px;
    }
    .action-check::after {
      content: "";
      position: absolute;
      inset: -8px;
    }
    .action-row {
      grid-template-columns: 28px minmax(0, 1fr) auto;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .action-check,
    .action-check svg {
      transition: none;
    }
  }
</style>
