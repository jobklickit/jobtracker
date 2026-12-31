<script lang="ts">
  /* Einstellungen → KI: this month's usage, what runs without a click, and the own model with its write-only key and
     "Verbindung testen". #ai-own is the anchor other pages link to. */
  import { enhance } from "$app/forms";
  import type { AiSettings } from "../../server/ai/settings.ts";
  import AiTag from "../../ui/AiTag.svelte";
  import Button from "../../ui/Button.svelte";
  import FieldErrors from "../../ui/FieldErrors.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import ModelFields from "../ai/ModelFields.svelte";
  import AiUsage from "./AiUsage.svelte";
  import { errorsFor, SettingsForm, type SettingsResult } from "./form.svelte.ts";

  let {
    preferences,
    ai,
    form,
  }: {
    preferences: { aiParsing: boolean; aiMatching: boolean; detailedSteps: boolean };
    ai: AiSettings;
    form: SettingsResult;
  } = $props();

  const ownForm = new SettingsForm();
  const ownErrors = $derived(errorsFor(form, "own"));
  // After a failed save the fields show what was sent (never the key); else what is stored.
  const ownValues = $derived(
    form?.values?.op === "own"
      ? { provider: form.values.provider ?? "", model: form.values.model ?? "", apiBase: form.values.api_base ?? "" }
      : ai.own,
  );
  const status = $derived(ai.status);

  // The switches show the stored state; a change is the user's until the save answered, a failure flips it back.
  let values = $derived({ ...preferences });
  const saving = new SettingsForm({
    autosave: true,
    onresult: (result) => {
      if (result.type !== "success") values = { ...preferences };
    },
  });
  let formElement = $state<HTMLFormElement>();

  const switches = [
    {
      name: "ai_parsing",
      key: "aiParsing",
      label: "Gespeicherte Anzeigen automatisch mit KI auswerten",
      help: "Füllt Firma, Ort und Anforderungen. Nur der Anzeigentext geht an die KI.",
    },
    {
      name: "ai_matching",
      key: "aiMatching",
      label: "Stellen automatisch mit deinem Profil abgleichen",
      help: "Auch beim Scannen mit der Erweiterung. Erfahrung, Ausbildung und Skills gehen an die KI.",
    },
    {
      name: "detailed_steps",
      key: "detailedSteps",
      label: "Ausführliche Schritt-Aufgaben",
      help: "Zum Beispiel „Unterlagen prüfen“ für jede Bewerbung.",
    },
  ] as const;
</script>

<AiUsage status={ai.status} month={ai.month} />

<section class="box l-stack paper-card" aria-labelledby="automation-title">
  <div class="box-head l-row-between">
    <h2 class="title-card" id="automation-title">Automatisch</h2>
    <AiTag />
  </div>
  <p class="text-meta">Läuft von selbst für jede gespeicherte Anzeige. Buttons mit KI-Pill kosten erst beim Klick.</p>
  <form
    class="settings-form"
    method="post"
    action="?/automation"
    aria-busy={saving.pending}
    bind:this={formElement}
    use:enhance={saving.submit}
  >
    <input type="hidden" name="op" value="automation" />
    {#each switches as item (item.name)}<div class="field">
        <label class="check switch-row" for="settings-automation-{item.name}"
          ><input
            id="settings-automation-{item.name}"
            name={item.name}
            type="checkbox"
            class="switch"
            role="switch"
            aria-checked={values[item.key]}
            bind:checked={values[item.key]}
            onchange={() => formElement?.requestSubmit()}
          /><span>{item.label}</span></label
        >
        <p class="helptext">{item.help}</p>
      </div>{/each}
    <noscript><div class="actions"><Button type="submit" variant="primary">Speichern</Button></div></noscript>
  </form>
</section>

<details
  class="box rows own-model l-stack paper-card"
  id="ai-own"
  open={Object.keys(ownErrors).length > 0 || (!status.available && !("limit" in status && status.limit))}
>
  <summary class="lrow l-row-between"
    ><span
      ><strong>Eigenes KI-Modell</strong><span class="sub text-meta"
        >Eigener Anbieter und Schlüssel, zum Beispiel Mistral</span
      ></span
    ><HeaderIcon size="md" name="chevron-right" /></summary
  >
  <div class="more l-stack">
    <p class="text-meta">
      {ai.own.hasKey
        ? "Ein Key ist gespeichert. Leer lassen, um ihn zu behalten."
        : "Anbieter, Modell und gegebenenfalls deinen API-Key eintragen."}
    </p>
    <form class="settings-form" method="post" action="?/own" aria-busy={ownForm.pending} use:enhance={ownForm.submit}>
      <input type="hidden" name="op" value="own" />
      <FieldErrors messages={ownErrors.__all__} />
      <ModelFields
        id="settings-own"
        values={ownValues}
        hasKey={ai.own.hasKey}
        providers={ai.providers}
        errors={ownErrors}
      />
      <div class="actions">
        <Button type="submit" variant="primary" busy={ownForm.pending}
          ><HeaderIcon name="save" />{ownForm.pending ? "Wird gespeichert …" : "Speichern"}</Button
        ><Button type="submit" formaction="?/test" ai disabled={ownForm.pending}
          ><HeaderIcon name="plug-zap" />Verbindung testen</Button
        >
      </div>
    </form>
  </div>
</details>
