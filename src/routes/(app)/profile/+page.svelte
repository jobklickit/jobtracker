<script lang="ts">
  import PageContent from "#lib/ui/shell/PageContent.svelte";
  /* Profil: the applicant's material and the Suchwünsche (ProfilePage). */
  import ProfilePage from "#lib/features/profile/ProfilePage.svelte";

  let { data } = $props();
</script>

<svelte:head><title>Profil</title></svelte:head>

<PageContent {data} title="Profil">
  {#snippet children(content)}
    <div class="wrap">
      <ProfilePage profile={content} />
    </div>
  {/snippet}
</PageContent>
