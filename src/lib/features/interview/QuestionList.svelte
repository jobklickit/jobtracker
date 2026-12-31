<script lang="ts">
  /* A question card of the Gespräch tab: "Was sie wahrscheinlich fragen" (kind
     question) or "Deine Fragen an <Firma>" (kind ask), for the round on screen. The rows, then "Eigene Frage
     hinzufügen" (Enter adds), then up to three AI suggestions to take and, with AI, "Vorschläge holen" / "Mehr
     vorschlagen": the worker prepares them and the page's load brings them (`preparing` meanwhile). */
  import type { InterviewItem } from "#lib/server/features/interview/queries.ts";
  import type { InterviewItemKind } from "../../schemas/interview.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import type { Evidence } from "./evidence.ts";
  import InterviewQuestion from "./InterviewQuestion.svelte";
  import type { InterviewWriter } from "./writer.svelte.ts";

  let {
    kind,
    id,
    heading,
    meta,
    aiTitle,
    addLabel,
    round,
    items,
    canAi,
    preparing,
    writer,
    textMax,
    evidenceOf,
  }: {
    kind: InterviewItemKind;
    id: string;
    heading: string;
    meta: string;
    aiTitle: string;
    /** The add row's accessible name. */
    addLabel: string;
    /** The round on screen (null: the Erstgespräch not saved yet). */
    round: number | null;
    /** The round's questions of this kind, taken and suggested. */
    items: InterviewItem[];
    canAi: boolean;
    preparing: boolean;
    writer: InterviewWriter;
    textMax: number;
    evidenceOf: (item: InterviewItem) => Evidence | null;
  } = $props();

  const taken = $derived(items.filter((item) => item.selected));
  const suggestions = $derived(items.filter((item) => !item.selected).slice(0, 3));

  // The new question: its draft and the key a retry sends again.
  let draft = $state("");
  let key = $state(crypto.randomUUID());

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const submitted = draft;
    if (!submitted.trim() || writer.pending) return;
    const result = await writer.run("itemCreate", { round, kind, prompt: submitted, key });
    if (!result.ok) return;
    key = crypto.randomUUID();
    if (draft === submitted) draft = "";
  }
</script>

<svelte:window
  onbeforeunload={(event) => {
    if (draft.trim()) event.preventDefault();
  }}
/>
<section class="iw-card iw-list paper-card flat" {id} aria-labelledby="{id}-title">
  <div class="iw-head l-row-between">
    <h2 class="title-card" id="{id}-title">{heading}</h2>
    <AiTag title={aiTitle} />
  </div>
  <p class="text-meta">{meta}</p>
  <div class="iw-rows">
    {#each taken as item (item.id)}<InterviewQuestion {item} evidence={evidenceOf(item)} {writer} {textMax} />{/each}
    <form class="iw-add" method="post" action={writer.url("itemCreate")} onsubmit={add}>
      <input type="hidden" name="round" value={round ?? ""} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="key" value={key} />
      <span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span><input
        id="iw-{kind}-new"
        name="prompt"
        aria-label={addLabel}
        bind:value={draft}
        maxlength={textMax}
        placeholder="Eigene Frage hinzufügen"
        autocomplete="off"
      />
    </form>
    {#if suggestions.length || canAi}<div class="iw-sugg-head text-meta">Vorschläge</div>
      {#each suggestions as item (item.id)}<button
          type="button"
          class="iw-sugg"
          aria-label="Frage übernehmen: {item.prompt}"
          disabled={writer.pending}
          onclick={() => void writer.run("itemState", { id: item.id, flag: "selected", value: true })}
          ><span class="add-plus" aria-hidden="true"><HeaderIcon name="plus" /></span><span>{item.prompt}</span></button
        >{/each}
      {#if canAi}<Button
          size="small"
          class="iw-more"
          ai
          busy={preparing}
          disabled={writer.pending || preparing}
          onclick={() => void writer.run("prepare", { kind, round })}
          >{suggestions.length ? "Mehr vorschlagen" : "Vorschläge holen"}</Button
        >{/if}
    {/if}
  </div>
</section>

<style>
  .iw-sugg-head {
    padding: var(--space-3) 0 var(--space-half);
    font-weight: 600;
  }
  .iw-sugg {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    min-height: 48px;
    color: var(--grey);
    font-size: var(--text-ui);
    font-weight: 500;
    text-align: left;
  }
  .iw-sugg:hover:not(:disabled) {
    color: var(--ink);
  }
  .iw-rows :global(.iw-more) {
    align-self: flex-start;
    margin-top: var(--space-2);
  }
</style>
