<script lang="ts">
  import PageContent from "#lib/ui/shell/PageContent.svelte";
  /* "Jobs": the suggestions from the free job database, the AI search and the Suchagenten above them; more filters in
     the public job search (back with ?suche=). */
  import JobFinder from "#lib/features/finder/JobFinder.svelte";

  let { data } = $props();
</script>

<svelte:head><title>Jobs</title></svelte:head>

<PageContent {data} title="Jobs">
  {#snippet children(content)}
    <div class="wrap">
      <JobFinder finder={content} returnedSearch={data.returnedSearch} />
    </div>
  {/snippet}
</PageContent>
