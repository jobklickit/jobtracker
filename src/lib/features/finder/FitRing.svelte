<script lang="ts">
  // One segment per point: ink = met, lime = partly met, grey = open. `showTotal` (the job page's Passung, design
  // Bewerbung): continuous round-capped arcs, lime for met plus partly met under ink for met, and "x/y" inside.
  let {
    have,
    part = 0,
    total,
    label,
    showTotal = false,
  }: { have: number; part?: number; total: number; label: string; showTotal?: boolean } = $props();
  const C = 2 * Math.PI * 14;
  let gap = $derived(total > 1 ? Math.min(2, C / total / 3) : 0);
  let seg = $derived(C / Math.max(total, 1) - gap);
  // A dasharray drawing `count` segments starting at segment `from`.
  function dash(from: number, count: number) {
    if (count <= 0) return "0 100";
    const parts = Array.from({ length: count }, () => `${seg} ${gap}`).join(" ");
    return from ? `0 ${from * (seg + gap)} ${parts} 0 100` : `${parts} 0 100`;
  }
  const R = 15;
  const CC = 2 * Math.PI * R;
  const arc = (count: number) => `${(Math.min(count, total) / Math.max(total, 1)) * CC} ${CC}`;
</script>

<span class="fit-ring" class:big={showTotal} role="img" aria-label={label}>
  <svg viewBox="0 0 36 36" aria-hidden="true">
    {#if showTotal}
      <circle class="open" r={R} cx="18" cy="18" />
      {#if have + part}<circle class="part" r={R} cx="18" cy="18" stroke-dasharray={arc(have + part)} />{/if}
      {#if have}<circle class="have" r={R} cx="18" cy="18" stroke-dasharray={arc(have)} />{/if}
    {:else}
      <circle class="open" r="14" cx="18" cy="18" stroke-dasharray={dash(0, total)} />
      <circle class="part" r="14" cx="18" cy="18" stroke-dasharray={dash(have, part)} />
      <circle class="have" r="14" cx="18" cy="18" stroke-dasharray={dash(0, have)} />
    {/if}
  </svg>
  <span class="fit-num"
    >{have}{#if showTotal}<span class="fit-total">/{total}</span>{/if}</span
  >
</span>

<style>
  .fit-ring {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
  }
  .big {
    width: 76px;
    height: 76px;
  }
  .big circle {
    stroke-width: 4;
    stroke-linecap: round;
  }
  .big .open {
    stroke: var(--line-soft);
    stroke-linecap: butt;
  }
  .big .fit-num {
    font-size: var(--text-section);
  }
  .fit-total {
    font-size: var(--text-meta);
    font-weight: 500;
    color: var(--grey);
  }
  svg {
    position: absolute;
    inset: 0;
    transform: rotate(-90deg);
  }
  circle {
    fill: none;
    stroke-width: 5;
  }
  .open {
    stroke: var(--line);
  }
  .part {
    stroke: var(--marker-edge);
  }
  .have {
    stroke: var(--ink);
  }
  .fit-num {
    position: relative;
    font-size: var(--text-subtitle);
    font-weight: 700;
    line-height: 1;
  }
</style>
