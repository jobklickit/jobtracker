<script lang="ts">
  import PageContent from "#lib/ui/shell/PageContent.svelte";
  /* Notizen: every note of the user (features/notes/NotesPage.svelte). */
  import NotesPage from "#lib/features/notes/NotesPage.svelte";

  let { data, form } = $props();
</script>

<svelte:head><title>Notizen</title></svelte:head>

<PageContent {data} title="Notizen">
  {#snippet children(content)}
    <div class="wrap">
      <NotesPage
        notes={content.notes}
        jobs={content.jobs}
        today={content.today}
        form={form && "errors" in form ? form : null}
      />
    </div>
  {/snippet}
</PageContent>
