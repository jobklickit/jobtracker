<script lang="ts">
  /* The Details card's "Anfahrt" row: the travel time (computed for one
     mode) with an ÖPNV/Auto switch, and a chevron that opens a small map with "In Karten öffnen". Without a computed
     time the profile's "Unterwegs mit" picks the mode shown first. Geocoding and the estimate are the worker's
     (server/features/jobs/geo.ts); this shows what is stored, and why there is no time yet. */
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { IconName } from "../../ui/icons.ts";
  import { formatDate } from "../../ui/dates.ts";
  import { COMMUTE_MODE_LABELS } from "../../copy/job-page.ts";
  import type { JobPage } from "../../server/features/jobs/page.ts";
  import JobMap from "./JobMap.svelte";
  import { duration, routes } from "./present.ts";

  let {
    job,
  }: {
    job: Pick<
      JobPage,
      | "id"
      | "company"
      | "title"
      | "closed"
      | "position"
      | "place"
      | "placeLookedUp"
      | "home"
      | "preferredMode"
      | "commute"
    >;
  } = $props();

  const SHOWN = ["transit", "car"];
  const ICONS: Record<string, IconName> = { transit: "train-front", car: "car" };
  const all = $derived(routes(job));
  const modes = $derived(all.filter((route) => SHOWN.includes(route.key)));

  function fallback(): string {
    if (job.commute.current && modes.some((route) => route.key === job.commute.mode)) return job.commute.mode;
    return modes.find((route) => route.key === job.preferredMode)?.key ?? modes[0]?.key ?? "";
  }
  // svelte-ignore state_referenced_locally
  let chosen = $state(fallback());
  // A refresh that drops the chosen mode falls back; otherwise the user's choice stays.
  const selected = $derived(modes.some((route) => route.key === chosen) ? chosen : fallback());
  const mode = $derived(modes.find((route) => route.key === selected));
  // Minutes exist only for the computed mode.
  const minutes = $derived(job.commute.current && selected === job.commute.mode ? job.commute.minutes : null);
  let open = $state(false);

  const homeMarker = $derived(
    job.home.lat !== null && job.home.lon !== null ? { lat: job.home.lat, lon: job.home.lon } : null,
  );
  const points = $derived(
    job.position
      ? [
          {
            id: job.id,
            ...job.position,
            company: job.company || "Firma unbekannt",
            title: job.title,
            closed: job.closed,
            links: all
              .filter((route) => route.key === "transit" || route.key === "bike")
              .map((route) => ({
                label: `${route.label} (${route.provider === "Google Maps" ? "Google Maps" : "OSM"})`,
                url: route.url,
              })),
          },
        ]
      : [],
  );
  // Why there is no map: the place was not found, is still being looked up, or there is none.
  const message = $derived.by(() => {
    if (!job.position)
      return job.placeLookedUp
        ? `„${job.place}“ wurde auf der Karte nicht gefunden. Trag einen genaueren Ort ein, z. B. mit Stadt.`
        : job.place
          ? "Der Ort wird im Hintergrund gesucht. Die Karte erscheint nach der Verarbeitung."
          : "Kein Stellenort angegeben.";
    if (!homeMarker)
      return "Ohne Heimatadresse startet Google Maps an deinem Standort, OpenStreetMap zeigt nur den Ort.";
    return "";
  });
  // Why there is no travel time; "needs_address" links to the profile.
  const ESTIMATE_MESSAGES: Record<string, string> = {
    needs_location: "Trag unter Angaben den Stellenort ein, um die Fahrzeit zu berechnen.",
    failed: "Die Fahrzeit ist aktuell nicht verfügbar. Wir versuchen es später erneut.",
    pending: "Die Fahrzeit wird im Hintergrund berechnet.",
  };
</script>

<div class="detail-row">
  <button
    type="button"
    class="commute-toggle"
    aria-expanded={open}
    aria-controls="commute-more"
    onclick={() => (open = !open)}>Anfahrt<HeaderIcon name="chevron-down" size="sm" /></button
  >
  <span class="commute-value l-row">
    {#if minutes}<strong>{duration(minutes)}</strong>{/if}
    {#if modes.length}<span class="modes" role="group" aria-label="Verkehrsmittel"
        >{#each modes as route (route.key)}<button
            type="button"
            aria-pressed={selected === route.key}
            aria-label={route.label}
            title={route.label}
            onclick={() => (chosen = route.key)}><HeaderIcon size="md" name={ICONS[route.key] ?? "car"} /></button
          >{/each}</span
      >{:else}<span class="muted">Kein Ort bekannt</span>{/if}
  </span>
</div>
<div class="commute-more" id="commute-more" hidden={!open}>
  {#if open && points.length}<div class="commute-map"><JobMap {points} home={homeMarker} /></div>{/if}
  <div class="commute-line l-row-between text-meta">
    <span
      >{#if minutes && job.home.city}ab {job.home.city}{:else if job.commute.current && mode}Fahrzeit berechnet für
        {COMMUTE_MODE_LABELS[job.commute.mode] ??
          "ein anderes Verkehrsmittel"}{:else if job.commute.estimate === "needs_address"}<a href="/profile"
          >Heimatadresse ergänzen</a
        >, um die Fahrzeit zu berechnen{:else}{ESTIMATE_MESSAGES[job.commute.estimate] || message}{/if}</span
    >
    {#if mode}<a href={mode.url} target="_blank" rel="noopener" title="In {mode.provider} öffnen">In Karten öffnen</a
      >{/if}
  </div>
  {#if minutes && job.commute.checkedAt}<p class="attribution">
      Schätzung ohne Live-Verkehr, Stand <time datetime={job.commute.checkedAt.toISOString()}
        >{formatDate(job.commute.checkedAt)}</time
      >. ©
      <a href="https://openrouteservice.org/" target="_blank" rel="noopener noreferrer">openrouteservice.org</a>
      by HeiGIT, © OpenStreetMap-Mitwirkende
    </p>{/if}
</div>

<style>
  .commute-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--grey);
    font-size: var(--text-small);
  }
  .commute-toggle :global(svg.lucide) {
    color: var(--hollow-strong);
    transition: transform 0.15s;
  }
  .commute-toggle[aria-expanded="true"] :global(svg.lucide) {
    transform: rotate(180deg);
  }
  .muted {
    color: var(--grey);
  }
  .modes {
    display: inline-flex;
    gap: var(--space-half);
    padding: var(--space-half);
    border-radius: var(--radius-pill);
    background: var(--chip);
  }
  .modes button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 28px;
    border-radius: var(--radius-pill);
    color: var(--ink);
  }
  .modes button[aria-pressed="true"] {
    background: var(--paper);
    box-shadow: 0 1px 2px rgb(12 13 11 / 0.15);
  }
  .modes button:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  .commute-more {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 0 0 var(--space-4);
  }
  .commute-more[hidden] {
    display: none;
  }
  .commute-line a {
    flex: none;
    color: var(--ink);
    font-weight: 600;
    text-underline-offset: 3px;
  }
  .attribution {
    font-size: var(--text-caption);
    color: var(--grey);
  }
  .attribution a {
    color: inherit;
  }
  @media (prefers-reduced-motion: reduce) {
    .commute-toggle :global(svg.lucide) {
      transition: none;
    }
  }
  @media (max-width: 760px) {
    .modes button {
      width: 40px;
      height: var(--control-compact);
    }
  }
</style>
