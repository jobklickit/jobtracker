<script lang="ts">
  /* The Details card's tags: grey pills with ×, a dashed "+" that turns into a
     field (Enter or leaving it saves; a leading # is optional; a tag the job already has, in any spelling, is not
     sent). The user's tags on other jobs are offered as suggestions. Saves through the header form. */
  import { enhance } from "$app/forms";
  import { tick } from "svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { maxLength } from "../../schemas/fields.ts";
  import { tagsInput } from "../../schemas/job.ts";
  import type { JobPage } from "../../server/features/jobs/page.ts";
  import type { JobForm } from "./job-form.svelte.ts";

  let { job, form }: { job: Pick<JobPage, "tags" | "knownTags">; form: JobForm } = $props();

  let editing = $state(false);
  let draft = $state("");
  let input = $state<HTMLInputElement>();
  const tagLimit = maxLength(tagsInput.shape.add_tag.unwrap());

  async function start() {
    editing = true;
    draft = "";
    await tick();
    input?.focus();
  }

  async function add() {
    if (!editing) return;
    const value = draft.trim().replace(/^#+/, "").trim();
    editing = false;
    draft = "";
    if (!value || job.tags.some((own) => own.toLowerCase() === value.toLowerCase())) return;
    await form.send("tags", { add_tag: value });
  }
</script>

<div class="tags-row">
  <span class="tags-label">Tags</span>
  <div class="tags">
    {#each job.tags as value (value)}<form
        class="tag-chip pill"
        method="post"
        action="?/tags"
        use:enhance={form.submit}
      >
        #{value}<input type="hidden" name="remove_tag" {value} /><button
          type="submit"
          disabled={form.pending}
          aria-label="Tag {value} entfernen"><HeaderIcon name="x" size="xs" /></button
        >
      </form>{/each}
    {#if editing}<form
        class="tag-new"
        onsubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          bind:this={input}
          bind:value={draft}
          aria-label="Neuer Tag"
          placeholder="Tag"
          maxlength={tagLimit}
          autocomplete="off"
          list="job-known-tags"
          onblur={() => void add()}
          onkeydown={(event) => {
            if (event.key === "Escape") {
              draft = "";
              editing = false;
            }
          }}
        />
        <datalist id="job-known-tags"
          >{#each job.knownTags as value (value)}<option {value}></option>{/each}</datalist
        >
      </form>{:else}<button
        type="button"
        class="tag-add"
        aria-label="Tag hinzufügen"
        disabled={form.pending}
        onclick={() => void start()}><HeaderIcon name="plus" size="xs" /></button
      >{/if}
  </div>
</div>

<style>
  .tags-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-3) 0;
    font-size: var(--text-small);
  }
  .tags-label {
    flex: none;
    color: var(--grey);
    line-height: 24px;
  }
  .tags {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
    min-width: 0;
  }
  .tag-chip {
    gap: var(--space-half);
    height: 24px;
    padding: 0 var(--space-half) 0 var(--space-2);
    background: var(--chip);
    font-size: var(--text-caption);
    font-weight: 600;
  }
  .tag-chip button,
  .tag-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-pill);
    color: var(--grey);
  }
  .tag-chip button {
    width: 20px;
    height: 20px;
  }
  .tag-chip button:hover:not(:disabled) {
    color: var(--danger);
  }
  .tag-add {
    width: 24px;
    height: 24px;
    border: 1.5px dashed var(--hollow-strong);
  }
  .tag-add:hover:not(:disabled) {
    border-color: var(--ink);
    color: var(--ink);
  }
  .tag-chip :global(svg.lucide) {
    stroke-width: 3;
  }
  .tag-add :global(svg.lucide) {
    stroke-width: 2.6;
  }
  .tag-new {
    display: inline-flex;
  }
  .tag-new input {
    width: 96px;
    height: 24px;
    min-height: 0;
    padding: 0 var(--space-3);
    border: 1.5px solid var(--ink);
    border-radius: var(--radius-pill);
    font-size: var(--text-caption);
    outline: none;
  }
  /* 44px touch targets on phones around the small pills. */
  @media (max-width: 760px) {
    .tag-chip button,
    .tag-add {
      position: relative;
    }
    .tag-chip button::after,
    .tag-add::after {
      content: "";
      position: absolute;
      inset: -8px;
    }
    .tag-new input {
      font-size: var(--text-body);
    }
  }
</style>
