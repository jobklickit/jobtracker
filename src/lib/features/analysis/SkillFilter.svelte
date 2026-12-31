<script lang="ts">
  /* Start's callout while `?skill=` filters the list (old routes/(app)/Overview.svelte:285-289, the Lernplan's link):
     the saved and applied jobs that lack the skill, "Filter aufheben" and the way to the profile. */
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";

  let { skill }: { skill: string } = $props();
</script>

<div class="skill-filter callout">
  <p>Gespeicherte und beworbene Stellen, in denen dir <strong>{skill}</strong> fehlt</p>
  <Button size="small" href="/"><HeaderIcon name="x" />Filter aufheben</Button>
  <a href="/profile">Zum Profil</a>
</div>

<style>
  .skill-filter {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    padding: var(--space-3) var(--space-4);
  }
  .skill-filter p {
    flex: 1 1 260px;
  }
  .skill-filter > a {
    font-size: var(--text-small);
    font-weight: 600;
  }
</style>
