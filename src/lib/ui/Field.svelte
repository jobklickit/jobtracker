<script lang="ts">
  /* One form field in the app's look (.field): label, the control, help text, and the messages for it. The control
     stays the caller's, so bind:value and its attributes stay where they are:

       <Field id="job-title" label="Stelle" errors={errors.title}>
         <input id="job-title" placeholder=" " bind:value={title} aria-invalid={Boolean(errors.title)} />
       </Field>

     Text fields take placeholder=" ", so the label floats (styles/components.css, "Floating labels"). */
  import type { Snippet } from "svelte";
  import FieldErrors from "./FieldErrors.svelte";

  let {
    id,
    label,
    help = "",
    errors = [],
    class: className = "",
    children,
  }: {
    id: string;
    label: string;
    help?: string;
    errors?: readonly string[];
    class?: string;
    children: Snippet;
  } = $props();
</script>

<div class="field {className}">
  <label for={id}>{label}</label>{@render children()}
  {#if help}<p class="helptext">{help}</p>{/if}
  <FieldErrors messages={errors} />
</div>
