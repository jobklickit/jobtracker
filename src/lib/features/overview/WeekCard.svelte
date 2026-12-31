<script lang="ts">
  /* Start's "Diese Woche": applications this ISO week against the weekly
     goal (changed in place: "Ziel ändern", saved by /start?/weeklyGoal), and the last six weeks as a small line chart
     with the goal as a dashed line. No averages (the user's call). */
  import type { Weekly } from "#lib/server/features/planner/rules.ts";
  import EditSheet from "../../ui/EditSheet.svelte";
  import Field from "../../ui/Field.svelte";
  import { weeklyLine, weeklySummary } from "./cards.ts";
  import type { StartActions } from "./start-actions.svelte.ts";

  let { weekly, start }: { weekly: Weekly; start: StartActions } = $props();

  let editing = $state(false);
  let goal = $state<number | null>(null);
  let goalError = $state("");
  async function saveGoal() {
    goalError = "";
    if (goal === null || !Number.isInteger(goal) || goal < 1 || goal > 20) {
      goalError = "Gib eine Zahl zwischen 1 und 20 an.";
      return;
    }
    const result = await start.run("weeklyGoal", { goal }, "Wochenziel gespeichert.");
    if (result.ok) editing = false;
    else goalError = result.message || "Nicht gespeichert. Bitte erneut versuchen.";
  }

  // The chart: a 320 × 100 viewBox stretched to the card (strokes keep their width); points, values and week labels
  // are HTML at the same percentages, so they stay round and line up.
  const weeks = $derived(weekly.weeks);
  const top = $derived(Math.max(weekly.goal, ...weeks.map((w) => w.count), 1));
  const y = (count: number) => 95 - (count / top) * 80;
  const points = $derived(weeks.map((w, i) => ({ ...w, x: ((i + 0.5) / weeks.length) * 320, y: y(w.count) })));
  const curve = (list: typeof points) =>
    list
      .map((p, i) => {
        const prev = list[i - 1];
        if (!prev) return `M${p.x} ${p.y}`;
        const mid = (prev.x + p.x) / 2;
        return `C${mid} ${prev.y} ${mid} ${p.y} ${p.x} ${p.y}`;
      })
      .join(" ");
  // The running week is not over: its segment is dotted.
  const past = $derived(curve(points.slice(0, -1)));
  const running = $derived(curve(points.slice(-2)));
  const area = $derived(`${curve(points)} L${points.at(-1)?.x} 95 L${points[0]?.x} 95 Z`);
  const goalY = $derived(y(weekly.goal));
  const peak = $derived(Math.max(...weeks.map((w) => w.count)));
  const pct = (value: number, of: number) => `${(value / of) * 100}%`;
</script>

<section class="wk-card paper-card" aria-labelledby="week-title">
  <div class="l-row-between">
    <h2 id="week-title" class="title-card">Diese Woche</h2>
    <button
      type="button"
      class="wk-link text-meta"
      aria-haspopup="dialog"
      onclick={() => {
        goal = weekly.goal;
        goalError = "";
        editing = true;
      }}>Ziel ändern</button
    >
  </div>
  <EditSheet
    id="goal-form"
    open={editing}
    heading="Wochenziel"
    busy={start.pending}
    error={goalError}
    canSave={goal !== null && String(goal).trim() !== ""}
    onsave={() => void saveGoal()}
    onclose={() => (editing = false)}
  >
    <Field id="weekly-goal" label="Bewerbungen pro Woche" help="Eine Zahl zwischen 1 und 20.">
      <input id="weekly-goal" type="number" min="1" max="20" bind:value={goal} />
    </Field>
  </EditSheet>
  <div class="wk-body">
    <div class="wk-num">
      <p class="wk-count">
        <span class="wk-big">{weekly.count}</span><span class="wk-of">von {weekly.goal} Bewerbungen</span>
      </p>
      <p class="wk-line">
        {weeklyLine(weekly)}{#if weekly.pick}{" "}<span class="wk-pick"
            >Die <a href="/jobs/{weekly.pick.jobId}">{weekly.pick.company}</a>-Bewerbung würde passen.</span
          >{/if}
      </p>
    </div>
    <figure class="wk-fig" role="img" aria-label={weeklySummary(weekly)}>
      <div class="chart" aria-hidden="true">
        <svg viewBox="0 0 320 100" preserveAspectRatio="none">
          <line class="goal-line" x1="0" y1={goalY} x2="320" y2={goalY} />
          <line class="axis" x1="0" y1="95" x2="320" y2="95" />
          <path class="area" d={area} />
          <path class="stroke" d={past} />
          <path class="stroke running" d={running} />
        </svg>
        <span class="goal-label" style:top={pct(goalY, 100)}>Ziel {weekly.goal}</span>
        {#each points as p (p.week)}
          <span class="dot" class:now={p.current} style:left={pct(p.x, 320)} style:top={pct(p.y, 100)}></span>
          <span
            class="value"
            class:strong={p.current || (p.count === peak && peak > 0)}
            style:left={pct(p.x, 320)}
            style:top={pct(p.y, 100)}>{p.count}</span
          >
        {/each}
      </div>
      <div class="weeks" style:grid-template-columns="repeat({weeks.length}, minmax(0, 1fr))">
        {#each weeks as w (w.week)}<span class:now={w.current}>KW {w.week}</span>{/each}
      </div>
    </figure>
  </div>
</section>

<style>
  .wk-card {
    grid-area: week;
    container: wk / inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .wk-link {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .wk-link:hover {
    color: var(--ink);
  }
  .wk-body {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: flex-end;
    align-content: space-between;
    gap: var(--space-4) var(--space-8);
  }
  .wk-num {
    display: flex;
    flex: 1 1 200px;
    flex-direction: column;
    gap: var(--space-3);
  }
  .wk-count {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }
  .wk-big {
    font-size: 56px;
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.04em;
  }
  .wk-of {
    font-size: var(--text-body);
    color: var(--grey);
  }
  .wk-line {
    font-size: var(--text-small);
    line-height: 1.5;
  }
  .wk-pick {
    color: var(--grey);
  }
  .wk-pick a {
    color: inherit;
    text-underline-offset: 3px;
  }
  .wk-fig {
    display: flex;
    flex: 1 1 260px;
    flex-direction: column;
    max-width: 480px;
  }
  .chart {
    position: relative;
    height: 110px;
    margin-top: var(--space-5);
  }
  .chart svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .chart :is(line, path) {
    vector-effect: non-scaling-stroke;
  }
  .goal-line {
    stroke: var(--hollow-strong);
    stroke-width: 1.2;
    stroke-dasharray: 4 4;
  }
  .axis {
    stroke: var(--line);
  }
  .area {
    fill: var(--marker-soft);
  }
  .stroke {
    fill: none;
    stroke: var(--ink);
    stroke-width: 2.5;
    stroke-linecap: round;
  }
  .stroke.running {
    stroke-dasharray: 1 6;
  }
  .goal-label {
    position: absolute;
    right: 0;
    transform: translateY(-17px);
    font-size: var(--text-caption);
    font-weight: 600;
    color: var(--grey);
  }
  .dot {
    position: absolute;
    width: 7px;
    height: 7px;
    border-radius: var(--radius-pill);
    background: var(--ink);
    transform: translate(-50%, -50%);
  }
  .dot.now {
    width: 12px;
    height: 12px;
    box-sizing: border-box;
    border: 2px solid var(--ink);
    background: var(--marker);
  }
  .value {
    position: absolute;
    font-size: var(--text-caption);
    line-height: 1;
    color: var(--grey);
    transform: translate(-50%, -19px);
  }
  .value.strong {
    color: var(--ink);
    font-weight: 700;
  }
  .weeks {
    display: grid;
    margin-top: var(--space-2);
    font-size: var(--text-caption);
    color: var(--grey);
    text-align: center;
  }
  .weeks .now {
    color: var(--ink);
    font-weight: 600;
  }
  /* Narrow card: number above the chart, the chart full width. */
  @container wk (max-width: 560px) {
    .wk-body {
      flex-direction: column;
      flex-wrap: nowrap;
      align-items: stretch;
      justify-content: space-between;
    }
    .wk-num,
    .wk-fig {
      flex: none;
      max-width: none;
    }
  }
  @media (max-width: 760px) {
    /* A 44px hit area without making the head taller. */
    .wk-link {
      position: relative;
    }
    .wk-link::after {
      content: "";
      position: absolute;
      inset: -12px -8px;
    }
  }
</style>
