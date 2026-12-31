<script lang="ts">
  /* Provider, model, write-only key and base URL: the own model in the settings,
     the shared model and the task routes in the staff area. The stored key never comes back: the key field starts
     empty, empty keeps it, "Gespeicherten Key löschen" (only when one is stored) deletes it. */
  import Field from "../../ui/Field.svelte";
  import { maxLength } from "../../schemas/fields.ts";
  import { modelSettings } from "../../schemas/ai.ts";

  let {
    id,
    values,
    hasKey,
    providers,
    errors = {},
    required = false,
    keyHelp = "",
  }: {
    /** Prefix of the element ids, unique on the page. */
    id: string;
    values: { provider: string; model: string; apiBase: string };
    hasKey: boolean;
    providers: readonly string[];
    errors?: Record<string, string[]>;
    /** Provider and model required (a task route). */
    required?: boolean;
    /** Appended to the key's help text. */
    keyHelp?: string;
  } = $props();

  const stored = $derived(hasKey ? "Ein Key ist gespeichert. Leer lassen, um ihn zu behalten." : "");
</script>

<datalist id="{id}-providers">
  {#each providers as provider (provider)}<option value={provider}></option>{/each}
</datalist>
<Field id="{id}-provider" label="Anbieter" help="z. B. openai, anthropic, mistral" errors={errors.provider}>
  <input
    id="{id}-provider"
    name="provider"
    list="{id}-providers"
    autocomplete="off"
    maxlength={maxLength(modelSettings.shape.provider.unwrap())}
    {required}
    value={values.provider}
    aria-invalid={Boolean(errors.provider)}
  />
</Field>
<Field id="{id}-model" label="Modell" help="z. B. mistral-small-latest" errors={errors.model}>
  <input
    id="{id}-model"
    name="model"
    autocomplete="off"
    maxlength={maxLength(modelSettings.shape.model.unwrap())}
    {required}
    value={values.model}
    aria-invalid={Boolean(errors.model)}
  />
</Field>
<Field id="{id}-api_key" label="API-Key" help={`${stored}${keyHelp}`.trim()} errors={errors.api_key}>
  <input
    id="{id}-api_key"
    name="api_key"
    type="password"
    autocomplete="off"
    maxlength={maxLength(modelSettings.shape.api_key.unwrap())}
    aria-invalid={Boolean(errors.api_key)}
  />
</Field>
{#if hasKey}<div class="field">
    <label class="check" for="{id}-clear_key"
      ><input id="{id}-clear_key" name="clear_key" type="checkbox" /><span>Gespeicherten Key löschen</span></label
    >
  </div>{/if}
<Field id="{id}-api_base" label="Basis-URL" help="Meist leer lassen." errors={errors.api_base}>
  <input
    id="{id}-api_base"
    name="api_base"
    type="url"
    autocomplete="off"
    maxlength={maxLength(modelSettings.shape.api_base.unwrap())}
    value={values.apiBase}
    aria-invalid={Boolean(errors.api_base)}
  />
</Field>
