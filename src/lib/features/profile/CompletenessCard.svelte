<script lang="ts">
  /* Vollständigkeit (old routes/(app)/profile/CompletenessCard.svelte): the ring and the first three gaps; each gap's
     button asks the page to `jump` to the field that closes it. */
  import Button from "../../ui/Button.svelte";
  import { GAPS, gapTitle } from "../../copy/profile.ts";
  import type { Completeness } from "../../server/features/profile/rules.ts";

  let { completeness, jump }: { completeness: Completeness; jump: (target: string) => void } = $props();

  const gaps = $derived(
    completeness.gaps.slice(0, 3).map((gap) => ({ ...GAPS[gap.key]!, key: gap.key, title: gapTitle(gap) })),
  );
</script>

<section class="box completeness l-stack paper-card" aria-labelledby="completeness-title">
  <div class="meter l-row">
    <span
      class="ring"
      role="progressbar"
      aria-labelledby="completeness-title"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={completeness.percent}
      ><svg viewBox="0 0 36 36" aria-hidden="true"
        ><circle class="track" cx="18" cy="18" r="15" /><circle
          class="fill"
          cx="18"
          cy="18"
          r="15"
          stroke-dasharray="{(completeness.percent / 100) * 94.25} 94.25"
        /></svg
      ><span class="ring-num">{completeness.percent}%</span></span
    >
    <div>
      <h2 class="title-card" id="completeness-title">
        {completeness.percent >= 100
          ? "Profil vollständig"
          : completeness.percent >= 70
            ? "Profil fast fertig"
            : `Profil zu ${completeness.percent} % vollständig`}
      </h2>
      <p class="text-meta">Je vollständiger, desto genauer Passung und Vorschläge.</p>
    </div>
  </div>
  {#if gaps.length}<ul class="gaps l-list">
      {#each gaps as gap (gap.key)}<li class="l-row-between">
          <span><strong>{gap.title}</strong><span class="text-meta">{gap.hint}</span></span>
          <Button variant="ink" size="small" aria-label="{gap.action}: {gap.title}" onclick={() => jump(gap.target)}
            >{gap.action}</Button
          >
        </li>{/each}
    </ul>{:else}<p class="text-meta">Alles Wichtige ist da.</p>{/if}
</section>

<style>
  .ring {
    position: relative;
    flex: none;
    width: 64px;
    height: 64px;
  }
  .ring svg {
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }
  .ring circle {
    fill: none;
    stroke-width: 4;
  }
  .ring .track {
    stroke: var(--line-soft);
  }
  .ring .fill {
    stroke: var(--marker-strong);
    stroke-linecap: round;
  }
  .ring-num {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: var(--text-small);
    font-weight: 700;
  }
  .gaps li {
    min-height: 52px;
    padding: var(--space-2) 0;
  }
  .gaps li + li {
    border-top: 1px solid var(--line-soft);
  }
  .gaps li > span {
    min-width: 0;
  }
  .gaps li > span > * {
    display: block;
  }
  .gaps strong {
    font-size: var(--text-ui);
    font-weight: 600;
  }
  .gaps :global(.btn) {
    flex: none;
  }
</style>
