<script lang="ts" module>
  /** The live preview's lines: the saved profile with the current screen's unsaved choices (built by the page). */
  export interface Preview {
    name: string;
    headline: string;
    cv: string;
    types: string[];
    fields: string[];
    excluded: string[];
    place: string;
    percent: number;
  }
</script>

<script lang="ts">
  let { preview, hasCv }: { preview: Preview; hasCv: boolean } = $props();
</script>

<aside class="ob-side l-stack ink-card" aria-labelledby="preview-title">
  <div class="side-head l-row-between">
    <h2 id="preview-title">So sehen wir dich</h2>
    <span class="live pill">Live</span>
  </div>
  <div class="who l-row">
    <span class="initial" aria-hidden="true">{(preview.name || "?").charAt(0).toUpperCase()}</span><span
      ><strong>{preview.name || "Du"}</strong><span class="headline"
        >{preview.headline || (hasCv ? "Lebenslauf gespeichert" : "Noch kein Lebenslauf")}</span
      ></span
    >
  </div>
  <dl>
    <div>
      <dt>Lebenslauf</dt>
      <dd class:open={!preview.cv}>{preview.cv || "fehlt"}</dd>
    </div>
    <div>
      <dt>Sucht</dt>
      <dd class:open={!preview.types.length}>{preview.types.join(", ") || "noch offen"}</dd>
    </div>
    <div>
      <dt>Bereiche</dt>
      <dd class:open={!preview.fields.length}>{preview.fields.join(", ") || "noch offen"}</dd>
    </div>
    <div>
      <dt>Ort</dt>
      <dd class:open={!preview.place}>{preview.place || "noch offen"}</dd>
    </div>
    <div>
      <dt>Nicht interessiert an</dt>
      <dd class:open={!preview.excluded.length}>
        {preview.excluded.join(", ") || "nichts"}
      </dd>
    </div>
  </dl>
  <div class="meter">
    <div class="meter-head">
      <span>Profil vollständig</span><strong>{preview.percent} %</strong>
    </div>
    <div
      class="bar"
      role="progressbar"
      aria-label="Profil vollständig"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={preview.percent}
    >
      <span style:width="{preview.percent}%"></span>
    </div>
  </div>
</aside>

<style>
  /* The ink preview card (like Suchwünsche' Vorschau): --fill and --on-fill keep it readable in dark mode. */
  .ob-side {
    padding: var(--space-7);
  }
  /* An eyebrow on the ink card, not a card name (like Einstellungen' "Diesen Monat"). */
  .side-head h2 {
    color: var(--marker);
    font-family: inherit;
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .live {
    height: 24px;
    padding: 0 var(--space-3);
    background: var(--fill-track);
    color: var(--on-fill-soft);
    font-size: var(--text-caption);
    font-weight: 700;
  }
  .who strong {
    display: block;
    font-size: var(--text-section);
    font-weight: 600;
  }
  .headline {
    display: block;
    color: var(--on-fill-soft);
    font-size: var(--text-small);
  }
  .initial {
    display: grid;
    flex: none;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 50%;
    background: var(--marker);
    color: var(--on-marker);
    font-size: var(--text-section);
    font-weight: 700;
  }
  dl > div {
    display: flex;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-3) 0;
    border-top: 1px solid var(--fill-track);
    font-size: var(--text-small);
  }
  dt {
    flex: none;
    color: var(--on-fill-soft);
    font-size: inherit;
    font-weight: 400;
  }
  dd {
    text-align: right;
    overflow-wrap: anywhere;
  }
  dd.open {
    color: var(--on-fill-soft);
    opacity: 0.85; /* 0.75 gave 4.1:1 on the dark --fill; this keeps 4.8:1 (WCAG AA) */
  }
  .meter {
    margin-top: auto;
  }
  .meter-head {
    display: flex;
    justify-content: space-between;
    margin-bottom: var(--space-2);
    color: var(--on-fill-soft);
    font-size: var(--text-meta);
  }
  .meter-head strong {
    color: var(--on-fill);
    font-weight: 600;
  }
  .bar {
    height: 6px;
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--fill-track);
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--marker);
  }
  @media (max-width: 760px) {
    .ob-side {
      display: none;
    }
  }
</style>
