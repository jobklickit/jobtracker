<script lang="ts" module>
  export interface MapPoint {
    id: number;
    lat: number;
    lon: number;
    company: string;
    title: string;
    closed: boolean;
    /** Route links in the popup (label, url), opened in a new tab. */
    links: { label: string; url: string }[];
  }
</script>

<script lang="ts">
  /* A Leaflet map of job positions and the user's home.
     Leaflet 1.9.4 is loaded on first use, OpenStreetMap tiles. Open jobs are lime circles with a black ring,
     closed ones white with a grey ring; home is a house. One point at zoom 13, several fitted (max 14), none shows
     Germany. Text goes into popups as text, never as HTML. */
  import "leaflet/dist/leaflet.css";
  import "./map.css";
  import { onMount } from "svelte";
  import type * as Leaflet from "leaflet";
  import StatusMessage from "../../ui/StatusMessage.svelte";

  let { points, home }: { points: readonly MapPoint[]; home: { lat: number; lon: number } | null } = $props();

  const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  // Lucide "house", inlined: Leaflet takes the marker as an HTML string.
  const HOUSE =
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  let element = $state<HTMLDivElement>();
  let L = $state<typeof Leaflet>();
  let map: Leaflet.Map | undefined;
  let layer: Leaflet.LayerGroup | undefined;
  let error = $state("");

  const text = (tag: string, value: string) => Object.assign(document.createElement(tag), { textContent: value });

  function popup(point: MapPoint): HTMLElement {
    const box = document.createElement("div");
    box.append(text("strong", point.company), text("div", point.title));
    if (point.links.length) {
      const links = Object.assign(document.createElement("div"), { className: "map-links" });
      for (const link of point.links)
        links.append(Object.assign(text("a", link.label), { href: link.url, target: "_blank", rel: "noopener" }));
      box.append(links);
    }
    return box;
  }

  onMount(() => {
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    const resize = () => map?.invalidateSize({ pan: false });
    window.addEventListener("resize", resize);
    import("leaflet")
      .then((module) => {
        if (cancelled || !element) return;
        const leaflet = ((module as { default?: typeof Leaflet }).default ?? module) as typeof Leaflet;
        map = leaflet.map(element, { scrollWheelZoom: false });
        leaflet
          .tileLayer(TILES, {
            maxZoom: 19,
            referrerPolicy: "strict-origin-when-cross-origin",
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende',
          })
          .addTo(map);
        layer = leaflet.layerGroup().addTo(map);
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(resize);
          observer.observe(element);
        }
        L = leaflet;
      })
      .catch(() => {
        if (!cancelled) error = "Karte konnte nicht geladen werden.";
      });
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      map?.remove();
    };
  });

  $effect(() => {
    const leaflet = L;
    const current = points;
    const house = home;
    if (!leaflet || !map || !layer) return;
    layer.clearLayers();
    const bounds: [number, number][] = [];
    for (const point of current) {
      const position: [number, number] = [point.lat, point.lon];
      leaflet
        .circleMarker(position, {
          radius: 10,
          weight: 3,
          color: point.closed ? "#5f5f5f" : "#000",
          fillColor: point.closed ? "#fff" : "#c5f82a",
          fillOpacity: 1,
        })
        .addTo(layer)
        .bindPopup(popup(point))
        .bindTooltip(text("span", point.company));
      bounds.push(position);
    }
    if (house) {
      const icon = leaflet.divIcon({ className: "map-home", html: HOUSE, iconSize: [30, 30], iconAnchor: [15, 15] });
      leaflet
        .marker([house.lat, house.lon], { icon, alt: "Zuhause", keyboard: false })
        .addTo(layer)
        .bindTooltip(text("span", "Zuhause"));
      bounds.push([house.lat, house.lon]);
    }
    if (bounds.length > 1) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
    else map.setView(bounds[0] ?? [51.16, 10.45], bounds.length ? 13 : 5);
  });
</script>

<div class="map" bind:this={element} role="region" aria-label="Karte der Stellen"></div>
{#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}
