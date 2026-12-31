<script lang="ts">
  /* The profile's Suchwünsche: toggle chips for job types and fields,
     Ort und Pendeln, exclusions and notes, saved together with one button (`preferences`). The draft is local:
     suggestions, dismissals and other profile saves never overwrite it. A term both sought and excluded is a conflict
     the user resolves here. "Bereiche vorschlagen" and "Daraus lernen" run as tasks: the button stays busy until the
     run ends (a live update re-runs the load), then its notice or error shows. */
  import { onMount, untrack } from "svelte";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import StatusMessage from "../../ui/StatusMessage.svelte";
  import { WISH_CHOICES } from "../../copy/profile.ts";
  import { SEARCH_NOTES_MAX } from "../../schemas/profile.ts";
  import type { ProfilePage } from "../../server/features/profile/queries.ts";
  import { ProfileForm } from "./profile-form.svelte.ts";
  import { RunWatch } from "./run-watch.svelte.ts";
  import { countQuery, fromServer, has, preferenceFields, split, without } from "./wishes.ts";

  let {
    profile,
    editHome = () => {},
    active = false,
  }: {
    profile: ProfilePage;
    editHome?: () => void;
    /** The tab is shown: only then is the match count asked for. */
    active?: boolean;
  } = $props();

  const form = new ProfileForm();
  const search = $derived(profile.search);

  let draft = $state(untrack(() => fromServer(profile.search)));
  let baseline = $state(untrack(() => JSON.stringify(draft)));
  const dirty = $derived(JSON.stringify(draft) !== baseline);
  let ownField = $state("");
  let ownExclusion = $state("");

  const conflicts = $derived([...draft.types, ...draft.fields].filter((term) => has(draft.excluded, term)));
  const suggestions = $derived(profile.suggestions.filter((item) => !has(draft.fields, item.term)));

  function toggle(group: "types" | "fields", term: string) {
    draft[group] = has(draft[group], term) ? without(draft[group], term) : [...draft[group], term];
  }
  function addField(text: string) {
    for (const term of split(text)) {
      if (!has(draft.fieldOptions, term)) draft.fieldOptions = [...draft.fieldOptions, term];
      if (!has(draft.fields, term)) draft.fields = [...draft.fields, term];
    }
  }
  function addExclusion(text: string) {
    for (const term of split(text)) if (!has(draft.excluded, term)) draft.excluded = [...draft.excluded, term];
  }
  function resolve(term: string, keep: "wanted" | "excluded") {
    if (keep === "wanted") draft.excluded = without(draft.excluded, term);
    else {
      draft.types = without(draft.types, term);
      draft.fields = without(draft.fields, term);
    }
  }

  async function save() {
    const sent = $state.snapshot(draft);
    if (!(await form.send("preferences", preferenceFields(sent, search)))) return false;
    // The saved state, as the server normalized it, unless the user kept editing meanwhile.
    if (JSON.stringify(draft) === JSON.stringify(sent)) draft = fromServer(profile.search);
    baseline = JSON.stringify(fromServer(profile.search));
    return true;
  }

  // ---- The AI runs ----

  const discover = new RunWatch(() => profile.discover);
  const learn = new RunWatch(() => profile.search.learned.run);

  // ---- "ca. N passende Stellen" ----

  // The job database's count for the draft (no AI), a moment after the last change. null: no answer (no job database
  // here, or it couldn't place the city), so nothing is claimed.
  let count = $state<number | null>(null);
  let fetching = $state(false);
  let countVersion = 0;

  async function recount() {
    const version = ++countVersion;
    try {
      const response = await fetch(`/profile/search-count?${countQuery(draft, search)}`, {
        headers: { accept: "application/json" },
      });
      const result = (await response.json()) as { count?: unknown };
      if (version === countVersion) count = typeof result.count === "number" ? result.count : null;
    } catch {
      if (version === countVersion) count = null;
    }
  }

  let mounted = $state(false);
  onMount(() => {
    mounted = true;
  });
  $effect(() => {
    if (!mounted || !active) return;
    JSON.stringify([draft.fields, draft.types, draft.excluded, draft.work, draft.radius]);
    void search.learned.terms.length;
    void search.city;
    const timer = window.setTimeout(() => void recount(), 500);
    return () => window.clearTimeout(timer);
  });

  /** "(Speichern und) Vorschläge holen": the finder's search with the saved wishes, then Entdecken. */
  async function saveAndFetch() {
    if (dirty && !(await save())) return;
    fetching = true;
    try {
      await form.send("fetchSuggestions");
    } finally {
      fetching = false;
    }
  }

  const learnedLabel = $derived(
    search.learned.terms.length
      ? `Gelernt aus ${search.learned.from} verworfenen Stellen`
      : `Aus ${search.learned.dismissed} verworfenen Stellen`,
  );
  const error = $derived([form.rest(), discover.error, learn.error].filter(Boolean).join(" "));
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (dirty || form.pending) event.preventDefault();
  }}
/>
{#snippet chip(group: "types" | "fields", term: string)}
  {@const on = has(draft[group], term)}<button
    type="button"
    class="wish pill pill-grey"
    class:clash={on && has(draft.excluded, term)}
    aria-pressed={on}
    onclick={() => toggle(group, term)}
    >{#if on}<HeaderIcon size="sm" name="check" />{/if}{term}</button
  >
{/snippet}
{#snippet segments(
  label: string,
  choices: { value: string; label: string }[],
  value: string,
  set: (next: string) => void,
  disabled = false,
)}
  <div class="segmented-tabs seg" role="group" aria-label={label}>
    {#each choices as choice (choice.value)}<button
        type="button"
        aria-pressed={value === choice.value}
        {disabled}
        onclick={() => set(choice.value)}>{choice.label}</button
      >{/each}
  </div>
{/snippet}
<form
  class="wishes l-stack"
  aria-busy={form.pending}
  onsubmit={(event) => {
    event.preventDefault();
    void save();
  }}
>
  {#if conflicts.length}<div class="conflict l-cluster-center" role="alert">
      <span><strong>{conflicts[0]}</strong> ist gleichzeitig gesucht und ausgeschlossen. Was gilt?</span>
      <div class="conflict-actions l-cluster">
        <Button variant="ink" size="small" onclick={() => resolve(conflicts[0]!, "wanted")}>Suchen</Button>
        <Button variant="paper" size="small" onclick={() => resolve(conflicts[0]!, "excluded")}>Ausschließen</Button>
      </div>
    </div>{/if}
  {#if error}<StatusMessage kind="error">{error}</StatusMessage>{/if}

  <div class="columns">
    <div class="column l-stack">
      <section class="wish-card l-stack paper-card" aria-labelledby="wish-types">
        <h2 class="title-card" id="wish-types">Was suchst du?</h2>
        <div class="chips l-cluster-center">
          {#each draft.typeOptions as term (term)}{@render chip("types", term)}{/each}
        </div>
        <h2 class="title-card second" id="wish-fields">Welche Bereiche?</h2>
        <div class="chips l-cluster-center" role="group" aria-labelledby="wish-fields">
          {#each draft.fieldOptions as term (term)}{@render chip("fields", term)}{/each}
          <label class="own pill"
            ><span class="visually-hidden">Eigener Bereich</span><input
              bind:value={ownField}
              placeholder="+ eigener Begriff"
              maxlength="80"
              autocomplete="off"
              onkeydown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addField(ownField);
                  ownField = "";
                }
              }}
              onblur={() => {
                addField(ownField);
                ownField = "";
              }}
            /></label
          >
        </div>
        {#if suggestions.length || profile.canUseAi}<div class="suggested">
            <div class="sub-head l-row-between">
              <span class="label">Vorschläge aus deinen Skills und Bewerbungen</span>
              <AiTag />
            </div>
            <ul class="chips l-list l-cluster-center">
              {#each suggestions as suggestion (suggestion.term)}<li class="suggestion pill">
                  <button
                    type="button"
                    class="add"
                    title={[suggestion.reason, ...suggestion.examples].filter(Boolean).join("\n") || undefined}
                    onclick={() => addField(suggestion.term)}
                    ><HeaderIcon size="sm" name="plus" />{suggestion.term}{#if suggestion.count}<span
                        class="num"
                        title="{suggestion.count} von {profile.savedJobCount} gespeicherten Bewerbungen"
                        >{suggestion.count}×</span
                      >{/if}</button
                  ><button
                    type="button"
                    class="btn-remove small"
                    aria-label="{suggestion.term} ausblenden"
                    title="Ausblenden"
                    disabled={form.pending}
                    onclick={() => void form.send("suggestionDismiss", { term: suggestion.term })}
                    ><HeaderIcon name="x" /></button
                  >
                </li>{/each}
              {#if profile.canUseAi}<li>
                  <Button
                    ai
                    size="small"
                    busy={discover.busy}
                    disabled={form.pending || discover.busy}
                    onclick={() => void discover.start(form, "discover")}
                    >{suggestions.length ? "Mehr vorschlagen" : "Bereiche vorschlagen"}</Button
                  >
                </li>{/if}
            </ul>
          </div>{/if}
      </section>

      <section class="wish-card l-stack paper-card" aria-labelledby="wish-place">
        <h2 class="title-card" id="wish-place">Ort und Pendeln</h2>
        <div class="field home">
          <span class="label" id="wish-home">Startort</span>
          <p class="l-cluster-center" aria-labelledby="wish-home">
            {#if search.home}<span>{search.home}</span>{:else}<span class="missing">fehlt</span>{/if}
            <button type="button" class="link" onclick={editHome}>{search.home ? "Ändern" : "Ergänzen"}</button>
          </p>
        </div>
        <div class="field">
          <span class="label">Höchstens unterwegs</span>
          {@render segments(
            "Pendelzeit",
            WISH_CHOICES.maxCommuteMinutes,
            draft.commute,
            (next) => (draft.commute = next),
          )}
        </div>
        <div class="field">
          <span class="label">Unterwegs mit</span>
          {@render segments("Verkehrsmittel", WISH_CHOICES.commuteMode, draft.mode, (next) => (draft.mode = next))}
        </div>
        <div class="field">
          <span class="label">Arbeitsmodell</span>
          {@render segments(
            "Arbeitsmodell",
            WISH_CHOICES.workModePreference,
            draft.work,
            (next) => (draft.work = next),
          )}
        </div>
        <div class="field">
          <span class="label">Umkreis</span>
          {@render segments(
            "Umkreis",
            WISH_CHOICES.searchRadiusKm,
            draft.radius,
            (next) => (draft.radius = next),
            draft.work === "remote",
          )}
        </div>
      </section>

      <section class="wish-card l-stack paper-card" aria-labelledby="wish-exclude">
        <h2 class="title-card" id="wish-exclude">Ausschließen</h2>
        <div class="field">
          <span class="label">Von dir</span>
          <div class="chips l-cluster-center">
            {#each draft.excluded as term (term)}<button
                type="button"
                class="wish excluded pill pill-grey"
                class:clash={has([...draft.types, ...draft.fields], term)}
                aria-label="{term} entfernen"
                onclick={() => (draft.excluded = without(draft.excluded, term))}
                >{term}<HeaderIcon size="sm" name="x" /></button
              >{/each}
            <label class="own pill"
              ><span class="visually-hidden">Begriff ausschließen</span><input
                bind:value={ownExclusion}
                placeholder="+ Begriff ausschließen"
                maxlength="80"
                autocomplete="off"
                onkeydown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addExclusion(ownExclusion);
                    ownExclusion = "";
                  }
                }}
                onblur={() => {
                  addExclusion(ownExclusion);
                  ownExclusion = "";
                }}
              /></label
            >
          </div>
        </div>
        {#if search.learned.terms.length || (search.learned.canLearn && profile.canUseAi)}<div class="field">
            <div class="sub-head l-row-between">
              <span class="label">{learnedLabel}</span>
              <AiTag />
            </div>
            <div class="chips l-cluster-center">
              {#each search.learned.terms as term (term)}<button
                  type="button"
                  class="wish learned pill pill-grey"
                  aria-label="{term} nicht mehr ausschließen"
                  disabled={form.pending}
                  onclick={() => void form.send("learnedRemove", { term })}
                  >{term}<HeaderIcon size="sm" name="x" /></button
                >{/each}
              {#if search.learned.canLearn && profile.canUseAi}<Button
                  ai
                  size="small"
                  busy={learn.busy}
                  disabled={form.pending || learn.busy}
                  title="Die KI sucht in den Titeln deiner verworfenen Vorschläge nach Mustern und schließt sie aus."
                  onclick={() => void learn.start(form, "learn")}
                  >{search.learned.terms.length ? "Weiter lernen" : "Daraus lernen"}</Button
                >{/if}
            </div>
          </div>{/if}
      </section>

      <section class="wish-card l-stack paper-card" aria-labelledby="wish-notes">
        <h2 class="title-card" id="wish-notes">Sonst noch wichtig?</h2>
        <textarea
          rows="3"
          aria-labelledby="wish-notes"
          bind:value={draft.notes}
          maxlength={SEARCH_NOTES_MAX}
          placeholder="In deinen Worten, z. B. lieber kleine Teams, kein Schichtdienst, Forschung mit Praxisbezug"
        ></textarea>
      </section>
    </div>

    <aside class="preview footer l-stack ink-card" aria-label="Vorschau">
      <span class="preview-label">Vorschau</span>
      <p class="preview-count" role="status">
        {#if count !== null}<strong>ca. {count}</strong><span
            >{count === 1 ? "passende Stelle" : "passende Stellen"}</span
          >{:else}<span>Noch keine Zahl</span>{/if}
      </p>
      <p class="preview-text">
        {#if count !== null}So viele Stellen in der Jobdatenbank passen gerade zu deinen Wünschen.{:else}Vorschläge für
          dich findest du unter <a href="/entdecken">Jobs</a>.{/if}{#if dirty}{" "}Noch nicht gespeichert.{/if}
      </p>
      {#if count !== null}<Button
          variant="lime"
          busy={form.pending || fetching}
          disabled={form.pending || fetching}
          onclick={() => void saveAndFetch()}>{dirty ? "Speichern und Vorschläge holen" : "Vorschläge holen"}</Button
        >{:else}<Button type="submit" variant="lime" busy={form.pending} disabled={!dirty}>Speichern</Button>{/if}
    </aside>
  </div>
</form>

<style>
  .wishes {
    container: wishes / inline-size;
  }
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
    gap: var(--space-4);
    align-items: start;
  }
  .wish-card {
    padding: var(--card-padding);
  }
  h2.second {
    margin-top: var(--space-2);
  }
  .label {
    font-size: var(--text-meta);
    font-weight: 600;
    color: var(--grey);
  }
  .sub-head .label {
    font-size: var(--text-caption);
  }
  .field {
    gap: var(--space-2);
  }
  .wish,
  .suggestion,
  .own {
    gap: var(--space-2);
    min-height: var(--control-compact);
    color: var(--ink);
    white-space: nowrap;
  }
  .wish[aria-pressed="true"] {
    background: var(--ink);
    color: var(--paper);
  }
  .wish.excluded {
    background: var(--paper);
    box-shadow: inset 0 0 0 1.5px var(--ink);
  }
  /* Both sought and excluded: amber until the user decides. */
  .wish.clash,
  .wish.clash[aria-pressed="true"] {
    background: var(--warn-soft);
    box-shadow: inset 0 0 0 1.5px var(--warn);
    color: var(--ink);
  }
  .suggestion,
  .own {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--hollow);
  }
  .own {
    box-shadow: none;
    outline: 1.5px dashed var(--hollow-strong);
    outline-offset: -1.5px;
  }
  .suggestion {
    padding-right: var(--space-2);
  }
  .suggestion .add {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--control-compact);
  }
  .num {
    color: var(--grey);
    font-weight: 400;
  }
  .suggested {
    display: grid;
    gap: var(--space-2);
  }
  .own input {
    width: 150px;
    min-height: 0;
    padding: 0 2px; /* room for the caret */
    border: 0;
    outline: none;
    background: transparent;
    box-shadow: none;
    font-size: var(--text-meta);
  }
  .own:focus-within {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .conflict {
    padding: var(--space-4) var(--space-4) var(--space-4) var(--space-5);
    border-radius: var(--radius-lg);
    background: var(--warn-soft);
    color: var(--ink);
    font-size: var(--text-ui);
  }
  .conflict > span {
    flex: 1 1 280px;
  }
  .seg {
    flex-wrap: wrap;
    align-self: flex-start;
    border-radius: var(--radius-lg);
  }
  .seg > button:disabled {
    color: var(--grey);
    cursor: not-allowed;
  }
  .home p {
    min-height: 48px;
    padding: 0 var(--space-4);
    border-radius: var(--radius);
    background: var(--surface);
    font-size: var(--text-ui);
    font-weight: 500;
  }
  .home p > span {
    flex: 1;
  }
  .missing {
    color: var(--warn);
  }
  .link {
    margin: 0;
    font-size: var(--text-small);
    font-weight: 600;
    text-decoration: underline;
  }
  textarea {
    width: 100%;
    border: 0;
    border-radius: var(--radius);
    background: var(--surface);
    resize: vertical;
  }
  /* The ink Vorschau card beside the wishes, sticky on desktop. */
  .preview {
    position: sticky;
    top: var(--space-6);
    padding: var(--card-padding);
  }
  .preview-label {
    color: var(--marker);
    font-size: var(--text-meta);
    font-weight: 600;
  }
  .preview-count {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
  }
  .preview-count strong {
    font-size: 48px;
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1;
  }
  .preview-count span,
  .preview-text {
    color: var(--on-fill-soft);
    font-size: var(--text-ui);
  }
  .preview-text {
    font-size: var(--text-small);
    line-height: 1.5;
  }
  .preview-text a {
    color: var(--on-fill);
  }
  .preview :global(.btn-lime) {
    width: 100%;
  }
  /* Nothing changed yet, so there is nothing to save: the button stays inactive but keeps its full colour. */
  .preview :global(.btn-lime:disabled:not([aria-busy="true"])) {
    background: var(--marker);
    color: var(--on-marker);
    opacity: 1;
    cursor: default;
  }
  @container wishes (max-width: 760px) {
    .columns {
      grid-template-columns: minmax(0, 1fr);
    }
    .preview {
      position: static;
    }
  }
  @media (max-width: 760px) {
    .wish,
    .suggestion .add {
      min-height: var(--control-small);
    }
    .conflict-actions {
      width: 100%;
    }
    .conflict-actions > :global(.btn) {
      flex: 1;
    }
  }
</style>
