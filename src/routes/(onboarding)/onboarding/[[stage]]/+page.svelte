<script lang="ts">
  import OnboardingPage from "#lib/features/onboarding/OnboardingPage.svelte";

  let { data, form } = $props();
</script>

<svelte:head><title>Einrichtung</title></svelte:head>

<OnboardingPage data={data.page} form={form && "errors" in form ? form : null} />
