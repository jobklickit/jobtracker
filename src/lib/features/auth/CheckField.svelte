<script lang="ts">
  /* A required checkbox with its sentence (the terms); the sentence may carry links. */
  import type { Snippet } from "svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";

  let {
    id,
    name,
    checked = false,
    errors = [],
    children,
  }: { id: string; name: string; checked?: boolean; errors?: readonly string[]; children: Snippet } = $props();
</script>

<div class="field">
  <label class="check" for={id}
    ><input {id} {name} type="checkbox" {checked} required aria-invalid={errors.length > 0} /><span
      >{@render children()}</span
    ></label
  >
  <FieldErrors messages={errors} />
</div>
