<script lang="ts">
  /* The KI tag: marks what the AI wrote, found or will do (a button that costs AI quota). One look, the lime pill;
     .ai-tag adapts it on dark (.on-fill) and lime (.callout.lime, .on-marker) surfaces. */
  import HeaderIcon from "./HeaderIcon.svelte";

  let { title }: { title?: string } = $props();
</script>

<span class="ai-tag" {title}><HeaderIcon name="sparkles" />KI</span>
