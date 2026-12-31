<script lang="ts">
  /* Start's "Für dich erledigt": what jobklick
     prepared, one row per kind, each with one action. New finds of the search agents lead to Entdecken ("Ansehen").
     Follow-ups, offline ads and old tasks open a review sheet
     (EditSheet) with a checkbox per item and one confirm; a confirmed row shows a check and "Rückgängig". The writes
     are /start's actions; Start's load runs again, so the rows arrive fresh. Local state is only the open sheet,
     its choice, the confirmed rows (the server stops reporting them) and the follow-up drafts.
     The follow-up e-mails are written by the AI only when their sheet opens (one call per job, at most FOLLOW_MAX,
     one after the other), never in the background; each is saved as a free text of its job (/jobs/<id>/documents
     ?/followUp), and a draft written before is answered again without a second AI call. Nothing is sent from here:
     each draft opens in the user's mail program. */
  import type { StartCards } from "#lib/server/features/planner/start.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import EditSheet from "../../ui/EditSheet.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { documentAction, refusal } from "../documents/actions.ts";
  import { mailto } from "../documents/present.ts";
  import { feedRows, firm, plural, STALE_REASONS, type FeedKind, type FeedRow } from "./cards.ts";
  import type { StartActions } from "./start-actions.svelte.ts";

  let { feed, start }: { feed: StartCards["feed"]; start: StartActions } = $props();

  const ROWS_SHOWN = 3; // more go behind "N weitere anzeigen" (iPad widths: the user's note)
  const FOLLOW_MAX = 3; // e-mails drafted per sheet: each one is an AI call
  const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";

  type Undo = { action: string; fields: Record<string, string | number | boolean | number[]> };
  // Confirmed rows, with what undoes them.
  let done = $state<Partial<Record<FeedKind, { title: string; sub: string; undo: Undo }>>>({});
  let showAll = $state(false);

  type Shown = Omit<FeedRow, "icon"> & {
    icon: FeedRow["icon"] | "check";
    key: string;
    finished?: { title: string; sub: string };
  };
  const rows = $derived.by(() => {
    const open = feedRows(feed);
    const kinds: FeedKind[] = ["mail", "jobs", "offline", "tasks"];
    return kinds.flatMap((kind): Shown[] => {
      const row = open.find((candidate) => candidate.kind === kind);
      const finished = done[kind];
      return [
        ...(finished
          ? [{ kind, icon: "check" as const, title: "", sub: "", strong: false, key: `${kind}-done`, finished }]
          : []),
        ...(row ? [{ ...row, key: kind }] : []),
      ];
    });
  });
  const waiting = $derived(rows.filter((row) => !row.finished).length);
  const shown = $derived(showAll ? rows : rows.slice(0, ROWS_SHOWN));

  // The review sheet
  /** The kinds with a review sheet; "jobs" leads to Entdecken instead. */
  type SheetKind = Exclude<FeedKind, "jobs">;
  let sheet = $state<SheetKind | null>(null);
  let picked = $state<number[]>([]);
  let sheetError = $state("");
  const followItems = $derived(feed.followUp.slice(0, FOLLOW_MAX));

  type Draft =
    | { state: "loading" }
    | { state: "error"; error: string }
    | { state: "ready"; url: string; text: string; subject: string; to: string };
  let drafts = $state<Record<number, Draft>>({});
  let drafting = false;

  function open(kind: FeedKind) {
    if (kind === "jobs") return;
    sheetError = "";
    sheet = kind;
    if (kind === "mail") {
      picked = [];
      void draftAll();
    }
    if (kind === "offline") picked = feed.offline.map((item) => item.jobId);
    if (kind === "tasks") picked = feed.tasks.items.map((item) => item.id);
  }
  const pick = (id: number) => {
    if (!picked.includes(id)) picked = [...picked, id];
  };
  async function draftAll() {
    if (drafting) return; // reopened while drafting: the running loop goes on
    drafting = true;
    try {
      for (const item of followItems) {
        if (sheet !== "mail") return;
        if (drafts[item.jobId]?.state === "ready") {
          pick(item.jobId);
          continue;
        }
        drafts = { ...drafts, [item.jobId]: { state: "loading" } };
        const result = await documentAction(item.jobId, "followUp");
        const draft =
          result.type === "success" ? (result.data?.draft as Omit<Draft & { state: "ready" }, "state">) : null;
        if (draft) {
          drafts = { ...drafts, [item.jobId]: { state: "ready", ...draft } };
          pick(item.jobId);
        } else
          drafts = {
            ...drafts,
            [item.jobId]: { state: "error", error: refusal(result, "Die Nachfrage konnte nicht entworfen werden.") },
          };
      }
    } finally {
      drafting = false;
    }
  }
  const toggle = (id: number) => (picked = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id]);

  // The tasks sheet lists the first few by name; the others ("und N weitere") are ticked off with them.
  const taskRest = $derived(feed.tasks.ids.filter((id) => !feed.tasks.items.some((item) => item.id === id)));
  const confirmIds = $derived(sheet === "tasks" ? [...picked, ...taskRest] : picked);
  const sheetText = $derived.by(() => {
    const n = confirmIds.length;
    if (sheet === "mail")
      return {
        heading: plural(feed.followUp.length, "Nachfass-E-Mail", "Nachfass-E-Mails"),
        intro:
          "jobklick hat für jede Bewerbung eine kurze Nachfrage geschrieben. Öffne sie in deinem E-Mail-Programm, sende sie dort und hake sie hier ab.",
        go: n ? `${n} als nachgefasst markieren` : "Auswählen",
        more:
          feed.followUp.length > FOLLOW_MAX
            ? `Die übrigen ${feed.followUp.length - FOLLOW_MAX} folgen, sobald diese erledigt sind.`
            : "",
      };
    if (sheet === "offline")
      return {
        heading: plural(feed.offline.length, "Anzeige offline", "Anzeigen offline"),
        intro:
          "Diese Anzeigen sind nicht mehr online. Archivieren behält Notizen und Dokumente; du kannst es jederzeit zurückholen.",
        go: n ? `${n} archivieren` : "Auswählen",
        more: "",
      };
    return {
      heading: plural(feed.tasks.ids.length, "alte Aufgabe", "alte Aufgaben"),
      intro: "Diese Aufgaben gehören zu Stellen mit Absage oder im Archiv. Abwählen, was du behalten möchtest.",
      go: `${n} abhaken`,
      more: taskRest.length
        ? `und ${plural(taskRest.length, "weitere ähnliche Aufgabe", "weitere ähnliche Aufgaben")}`
        : "",
    };
  });

  async function confirm() {
    const ids = confirmIds;
    if (!sheet || !ids.length) return;
    const kind = sheet;
    const n = ids.length;
    const plan = {
      mail: {
        run: { action: "followUp", fields: { ids, done: true } },
        undo: { action: "followUp", fields: { ids, done: false } },
        title: `${plural(n, "Bewerbung", "Bewerbungen")} nachgefasst`,
        sub: "Als erledigt markiert",
      },
      offline: {
        run: { action: "archive", fields: { ids } },
        undo: { action: "restore", fields: { ids } },
        title: `${plural(n, "Bewerbung", "Bewerbungen")} archiviert`,
        sub: "Unter Archiv",
      },
      tasks: {
        run: { action: "tasks", fields: { ids, done: true } },
        undo: { action: "tasks", fields: { ids, done: false } },
        title: `${plural(n, "Aufgabe", "Aufgaben")} abgehakt`,
        sub: "Nur noch, was zählt",
      },
    }[kind];
    sheetError = "";
    const result = await start.run(plan.run.action, plan.run.fields, `${plan.title}.`);
    if (!result.ok) {
      sheetError = result.message || NOT_SAVED;
      return;
    }
    done = { ...done, [kind]: { title: plan.title, sub: plan.sub, undo: plan.undo } };
    sheet = null;
  }
  async function undo(kind: FeedKind) {
    const entry = done[kind];
    if (!entry) return;
    if ((await start.run(entry.undo.action, entry.undo.fields, "Rückgängig gemacht.")).ok) {
      done = Object.fromEntries(Object.entries(done).filter(([key]) => key !== kind));
    }
  }
</script>

<section class="feed paper-card" aria-labelledby="feed-title">
  <div class="feed-head l-row">
    <h2 id="feed-title" class="title-card">Für dich erledigt</h2>
    <span class="feed-count"
      >{waiting ? `${waiting} ${waiting === 1 ? "wartet" : "warten"} auf dich` : "Alles erledigt"}</span
    >
    <AiTag title="Von jobklick vorbereitet" />
  </div>
  {#if rows.length}
    <ul class="l-list">
      {#each shown as row (row.key)}
        {@const finished = row.finished}
        <li class="feed-row" class:done={finished} data-kind={row.kind}>
          <span class="feed-icon" aria-hidden="true"><HeaderIcon name={finished ? "check" : row.icon} size="md" /></span
          >
          <div class="feed-text">
            <p class="feed-title title-small">{finished ? finished.title : row.title}</p>
            {#if finished || row.sub}<p class="feed-sub text-meta">{finished ? finished.sub : row.sub}</p>{/if}
          </div>
          {#if finished}<button
              type="button"
              class="feed-pill pill pill-grey"
              disabled={start.pending}
              onclick={() => void undo(row.kind)}>Rückgängig</button
            >{:else if row.href}<a class="feed-pill pill pill-grey" class:strong={row.strong} href={row.href}>Ansehen</a
            >{:else}<button
              type="button"
              class="feed-pill pill pill-grey"
              class:strong={row.strong}
              disabled={start.pending}
              onclick={() => open(row.kind)}>Prüfen</button
            >{/if}
        </li>
      {/each}
    </ul>
    {#if rows.length > ROWS_SHOWN}<button type="button" class="feed-more" onclick={() => (showAll = !showAll)}
        >{showAll ? "Weniger anzeigen" : `${rows.length - ROWS_SHOWN} weitere anzeigen`}</button
      >{/if}
  {:else}
    <p class="feed-empty">Gerade gibt es nichts aufzuräumen. Was jobklick für dich vorbereitet, steht hier.</p>
  {/if}
</section>

<EditSheet
  open={sheet !== null}
  heading={sheetText.heading}
  busy={start.pending}
  error={sheetError}
  canSave={confirmIds.length > 0}
  saveLabel={sheetText.go}
  onsave={() => void confirm()}
  onclose={() => (sheet = null)}
>
  {#snippet badge()}<AiTag />{/snippet}
  <p class="review-intro">{sheetText.intro}</p>
  <ul class="review-list l-list">
    {#if sheet === "mail"}
      {#each followItems as item (item.jobId)}
        {@const draft = drafts[item.jobId]}
        <li>
          <input
            type="checkbox"
            class="review-check"
            id="review-{item.jobId}"
            aria-label="{firm(item.company)} auswählen"
            checked={picked.includes(item.jobId)}
            disabled={!draft || draft.state === "loading"}
            onchange={() => toggle(item.jobId)}
          />
          <div class="review-text">
            <span class="review-title title-small">{firm(item.company)}</span>
            <span class="review-meta text-meta"
              >{draft?.state === "ready" && draft.to ? `An: ${draft.to}` : `Beworben vor ${item.days} Tagen`}</span
            >
            {#if draft?.state === "ready"}
              <p class="review-body callout">{draft.text}</p>
              <p class="review-links">
                <a href={mailto(draft.to, draft.subject, draft.text)}
                  ><HeaderIcon size="sm" name="mail" />Im E-Mail-Programm öffnen</a
                >
                <a href={draft.url}>Bearbeiten</a>
              </p>
            {:else if draft?.state === "error"}
              <p class="review-error" role="alert">
                {draft.error} Du kannst trotzdem selbst nachfassen und es hier abhaken.
              </p>
            {:else}
              <p class="review-meta text-meta" aria-live="polite">Wird geschrieben …</p>
            {/if}
          </div>
        </li>
      {/each}
    {:else if sheet === "offline"}
      {#each feed.offline as item (item.jobId)}
        <li>
          <input
            type="checkbox"
            class="review-check"
            id="review-{item.jobId}"
            checked={picked.includes(item.jobId)}
            onchange={() => toggle(item.jobId)}
          />
          <label class="review-text" for="review-{item.jobId}">
            <span class="review-title title-small">{item.title || firm(item.company)}</span>
            <span class="review-meta text-meta"
              >{firm(item.company)}, offline seit {item.days === 0 ? "heute" : plural(item.days, "Tag", "Tagen")}</span
            >
          </label>
        </li>
      {/each}
    {:else if sheet === "tasks"}
      {#each feed.tasks.items as item (item.id)}
        <li>
          <input
            type="checkbox"
            class="review-check"
            id="review-{item.id}"
            checked={picked.includes(item.id)}
            onchange={() => toggle(item.id)}
          />
          <label class="review-text" for="review-{item.id}">
            <span class="review-title title-small">{item.title}</span>
            <span class="review-meta text-meta">{firm(item.company)}, {STALE_REASONS[item.reason]}</span>
          </label>
        </li>
      {/each}
    {/if}
  </ul>
  {#if sheetText.more}<p class="review-more text-meta">{sheetText.more}</p>{/if}
</EditSheet>

<style>
  .feed {
    grid-area: feed;
    container: feed / inline-size;
    display: flex;
    flex-direction: column;
    padding: var(--space-6) var(--space-6) var(--space-2);
  }
  .feed-head {
    margin-bottom: var(--space-2);
  }
  .feed-count {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--grey);
    font-size: var(--text-small);
  }
  /* One clean line per kind: icon tile, title over one sub line, one pill on the right. */
  .feed-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .feed-icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-tab);
    background: var(--surface);
    color: var(--ink);
  }
  .feed-row.done .feed-icon {
    background: var(--marker);
    color: var(--on-marker);
  }
  .feed-text {
    flex: 1;
    min-width: 0;
    padding: var(--space-3) 0;
  }
  /* The divider runs under text and pill, not under the icon. */
  .feed-row:not(:last-child) {
    background: linear-gradient(var(--line-soft), var(--line-soft)) no-repeat bottom right / calc(100% - 48px) 1px;
  }
  .feed-text p {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .feed-pill {
    flex: none;
    height: var(--control-compact);
    font-weight: 600;
    text-decoration: none;
  }
  .feed-pill.strong {
    background: var(--fill);
    color: var(--on-fill);
  }
  .feed-pill.strong:hover {
    color: var(--on-fill);
    filter: brightness(1.15);
  }
  .feed-more {
    align-self: flex-start;
    height: var(--control);
    margin-left: var(--space-12);
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .feed-empty {
    margin: var(--space-2) 0 var(--space-4);
    color: var(--grey);
    font-size: var(--text-small);
  }
  /* The review sheet's list (rendered inside EditSheet). */
  .review-intro {
    color: var(--grey);
    font-size: var(--text-small);
    line-height: 1.5;
  }
  .review-list li {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-4) 0;
  }
  .review-list li + li {
    border-top: 1px solid var(--line-soft);
  }
  /* A round check: ink with a lime tick when chosen. */
  .review-check {
    appearance: none;
    display: inline-grid;
    flex: none;
    place-content: center;
    width: 24px;
    height: 24px;
    margin: 1px 0 0;
    border: 2px solid var(--hollow);
    border-radius: var(--radius-pill);
    background: var(--paper);
    cursor: pointer;
  }
  .review-check:checked {
    border-color: var(--fill);
    background: var(--fill);
  }
  .review-check:checked::after {
    content: "";
    width: 10px;
    height: 5px;
    margin-top: -2px;
    border: solid var(--marker);
    border-width: 0 0 3px 3px;
    transform: rotate(-45deg);
  }
  .review-check:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .review-check:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .review-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-half);
    min-width: 0;
    cursor: pointer;
  }
  .review-body {
    display: -webkit-box;
    margin-top: var(--space-3);
    overflow: hidden;
    color: var(--ink-soft);
    font-size: var(--text-small);
    line-height: 1.5;
    white-space: pre-line;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 6;
    line-clamp: 6;
  }
  .review-links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    margin-top: var(--space-2);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .review-links a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    text-underline-offset: 3px;
  }
  .review-error {
    color: var(--danger);
    font-size: var(--text-meta);
  }
  .review-more {
    margin-left: var(--space-8);
  }
  @media (max-width: 760px) {
    .feed {
      padding: var(--space-5) var(--space-5) var(--space-1);
    }
  }
</style>
