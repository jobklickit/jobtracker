<script lang="ts">
  /* KI-Modelle (superusers): the shared model that users without their own key use within their free tokens, with
     "Verbindung testen", and the task routes that replace it for one task group. Keys are
     write-only; users' own keys never appear here. */
  import { enhance } from "$app/forms";
  import { TASK_GROUP_LABELS } from "#lib/copy/ai.ts";
  import { SettingsForm } from "#lib/features/settings/form.svelte.ts";
  import ModelFields from "#lib/features/ai/ModelFields.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Card from "#lib/ui/Card.svelte";
  import FieldErrors from "#lib/ui/FieldErrors.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Select from "#lib/ui/Select.svelte";

  let { data, form } = $props();
  const modelForm = new SettingsForm();
  const ai = $derived(data.ai);

  const failure = $derived(form && "values" in form ? form : null);

  /** The messages of the form `op`, and what it sent (never the key). */
  const errorsOf = (op: string) => (failure?.values?.op === op ? (failure.errors ?? {}) : {});
  function valuesOf(op: string, stored: { provider: string; model: string; apiBase: string }) {
    const sent = failure?.values?.op === op ? failure.values : null;
    return sent ? { provider: sent.provider ?? "", model: sent.model ?? "", apiBase: sent.api_base ?? "" } : stored;
  }

  const taskOptions = Object.entries(TASK_GROUP_LABELS).map(([value, label]) => ({ value, label }));
  const ROUTE_KEY_HELP = " Leer übernimmt den gemeinsamen Key nur bei gleichem Anbieter und gleicher Basis-URL.";
  const confirmDelete = (event: SubmitEvent) => {
    if (!window.confirm("Dieses KI-Aufgabenmodell löschen?")) event.preventDefault();
  };
</script>

<svelte:head><title>KI-Modelle · Verwaltung · jobklick.it</title></svelte:head>

<PageHeader title="KI-Modelle" subtitle="Gemeinsamer Schlüssel und Aufgabenmodelle" />

<Card title="Gemeinsamer Schlüssel">
  <p class="text-meta">
    Nutzen alle ohne eigenen Schlüssel im Rahmen ihres kostenlosen Kontingents.
    {ai.shared.enabled ? `Aktuell: ${ai.shared.provider}:${ai.shared.model}.` : "Nicht eingerichtet."}
  </p>
  {#if ai.sharedFromEnv}
    <p class="text-meta">
      Über Umgebungsvariablen gesetzt (<code>SHARED_LLM_PROVIDER</code>, <code>SHARED_LLM_MODEL</code>,
      <code>SHARED_LLM_API_KEY</code>{ai.shared.apiBase ? `, Basis-URL ${ai.shared.apiBase}` : ""}); hier nur lesbar.
      {ai.shared.hasKey ? "Ein Schlüssel ist gesetzt." : "Kein Schlüssel gesetzt."}
    </p>
    <FieldErrors messages={errorsOf("shared").__all__} />
    <form class="admin-form" method="post" action="?/test" use:enhance={modelForm.submit}>
      <input type="hidden" name="op" value="shared" />
      <div class="admin-tools">
        <Button type="submit" ai disabled={modelForm.pending}>Verbindung testen</Button>
      </div>
    </form>
  {:else}
    <form class="admin-form" method="post" action="?/shared" use:enhance={modelForm.submit}>
      <input type="hidden" name="op" value="shared" />
      <FieldErrors messages={errorsOf("shared").__all__} />
      <ModelFields
        id="admin-shared"
        values={valuesOf("shared", ai.shared)}
        hasKey={ai.shared.hasKey}
        providers={ai.providers}
        errors={errorsOf("shared")}
      />
      <div class="admin-tools">
        <Button type="submit" variant="primary">Speichern</Button>
        <Button type="submit" formaction="?/test" ai disabled={modelForm.pending}>Verbindung testen</Button>
      </div>
    </form>
  {/if}
</Card>

<Card title="KI-Aufgabenmodelle">
  <p class="text-meta">Ein aktives Aufgabenmodell ersetzt für seine Aufgabe das gemeinsame Standardmodell.</p>
  {#each ai.routes as route (route.id)}
    {@const op = `route-${route.id}`}
    <details class="route" open={failure?.values?.op === op}>
      <summary>
        <strong>{TASK_GROUP_LABELS[route.task as keyof typeof TASK_GROUP_LABELS] ?? route.task}</strong>
        <span class="text-meta">{route.provider}:{route.model} · {route.enabled ? "Aktiv" : "Inaktiv"}</span>
      </summary>
      <form class="admin-form" method="post" action="?/route" use:enhance={modelForm.submit}>
        <input type="hidden" name="op" value={op} />
        <input type="hidden" name="id" value={route.id} />
        {@render routeFields(
          op,
          failure?.values?.op === op ? (failure.values.task ?? "") : route.task,
          route.enabled,
          route,
          route.hasKey,
        )}
        <div class="admin-tools">
          <Button type="submit" variant="primary">Speichern</Button>
          <Button type="submit" formaction="?/test" ai disabled={modelForm.pending}>Verbindung testen</Button>
        </div>
      </form>
      <form method="post" action="?/deleteRoute" use:enhance onsubmit={confirmDelete}>
        <input type="hidden" name="op" value={op} />
        <input type="hidden" name="id" value={route.id} />
        <Button type="submit" variant="danger" size="small">Löschen</Button>
      </form>
    </details>
  {:else}
    <p>Noch keine Aufgabenmodelle.</p>
  {/each}
  <details class="route" open={failure?.values?.op === "route-new"}>
    <summary><strong>Aufgabenmodell hinzufügen</strong></summary>
    <form class="admin-form" method="post" action="?/route" use:enhance={modelForm.submit}>
      <input type="hidden" name="op" value="route-new" />
      {@render routeFields(
        "route-new",
        failure?.values?.op === "route-new" ? (failure.values.task ?? "") : "",
        false,
        null,
        false,
      )}
      <div class="admin-tools">
        <Button type="submit" variant="primary">Hinzufügen</Button>
        <Button type="submit" formaction="?/test" ai disabled={modelForm.pending}>Verbindung testen</Button>
      </div>
    </form>
  </details>
</Card>

{#snippet routeFields(
  op: string,
  task: string,
  enabled: boolean,
  stored: { provider: string; model: string; apiBase: string } | null,
  hasKey: boolean,
)}
  {@const errors = errorsOf(op)}
  <FieldErrors messages={errors.__all__} />
  <div class="field">
    <label for="{op}-task">Aufgabe</label>
    <Select id="{op}-task" name="task" value={task} options={[{ value: "", label: "---------" }, ...taskOptions]} />
    <FieldErrors messages={errors.task} />
  </div>
  <div class="field">
    <label class="check" for="{op}-enabled"
      ><input id="{op}-enabled" name="enabled" type="checkbox" checked={enabled} /><span>Aktiv</span></label
    >
    <p class="helptext">Standard: ersetzt für diese Aufgabe das gemeinsame Standardmodell.</p>
  </div>
  <ModelFields
    id={op}
    values={valuesOf(op, stored ?? { provider: "", model: "", apiBase: "" })}
    {hasKey}
    providers={ai.providers}
    {errors}
    required
    keyHelp={ROUTE_KEY_HELP}
  />
{/snippet}

<style>
  .admin-form {
    display: grid;
    gap: var(--space-4);
    max-width: 40rem;
  }
  .route {
    padding: var(--space-3) 0;
    border-top: 1px solid var(--line-soft);
  }
  .route summary {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: baseline;
    cursor: pointer;
  }
  .route form {
    margin-top: var(--space-3);
  }
</style>
