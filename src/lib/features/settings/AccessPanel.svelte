<script lang="ts">
  /* Einstellungen → Erweiterung und Zugänge: the extension and the guide, the API tokens with their scope (a new one
     is shown once; an MCP token with its MCP address, which only MCP tokens may carry), and the MCP address. */
  import { enhance } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { EXTENSION_URL } from "../../copy/links.ts";
  import { maxLength } from "../../schemas/fields.ts";
  import { tokenCreate } from "../../schemas/settings.ts";
  import { formatDate, formatDateTime } from "../../ui/dates.ts";
  import { copyText, errorsFor, SettingsForm, type SettingsResult } from "./form.svelte.ts";

  type Scope = "api" | "mcp";
  interface Token {
    id: number;
    name: string;
    hint: string;
    scope: Scope;
    createdAt: Date;
    lastUsedAt: Date | null;
  }
  type NewToken = { id: number; name: string; scope: Scope; key: string };

  const SCOPES: { value: Scope; label: string; help: string }[] = [
    {
      value: "mcp",
      label: "Nur KI-Assistenten (MCP)",
      help: "Für Claude und andere MCP-Apps. Darf auch in der MCP-Adresse stehen.",
    },
    {
      value: "api",
      label: "API und KI-Assistenten",
      help: "Für die Browser-Erweiterung und eigene Skripte. Nur im Header Authorization, nie in einer Adresse.",
    },
  ];
  const SCOPE_LABEL: Record<Scope, string> = { mcp: "nur MCP", api: "API und MCP" };

  let { tokens, mcpUrl, docsUrl, form }: { tokens: Token[]; mcpUrl: string; docsUrl: string; form: SettingsResult } =
    $props();

  // The new token's key is shown once: from the action's answer (kept here, so later saves don't hide it) until that
  // token is revoked or the page reloads. Without JS the page's `form` carries it for one render.
  let created = $state<NewToken | undefined>();
  const visible = $derived(created ?? (form?.op === "token" ? (form.newToken as NewToken) : undefined));
  const tokenForm = new SettingsForm({
    onresult: (result) => {
      if (result.type === "success") created = result.data?.newToken as NewToken | undefined;
    },
  });
  const revokeForm = new SettingsForm({
    onresult: (result) => {
      if (result.type === "success" && result.data?.revoked === created?.id) created = undefined;
    },
  });
  const tokenErrors = $derived(errorsFor(form, "token"));

  // Kept when the form comes back with an error; MCP unless chosen otherwise.
  const scopeValue = $derived(form?.values?.op === "token" && form.values.scope === "api" ? "api" : "mcp");

  let tokenInput = $state<HTMLInputElement>();
  let mcpTokenInput = $state<HTMLInputElement>();
  let mcpInput = $state<HTMLInputElement>();
</script>

<section class="box rows l-stack paper-card" id="extension" aria-label="Erweiterung und Anleitung">
  <a class="lrow link-row l-row-between" href={EXTENSION_URL} target="_blank" rel="noopener"
    ><strong>Erweiterung für Firefox</strong></a
  >
  <a class="lrow link-row l-row-between" href={docsUrl} target="_blank" rel="noopener"
    ><strong>Anleitung: KI-Assistenten und API</strong></a
  >
</section>

<section class="box l-stack paper-card" id="tokens" aria-labelledby="tokens-title">
  <div>
    <h2 class="title-card" id="tokens-title">Zugangs-Tokens</h2>
    <p class="text-meta">Ein Token wirkt wie ein Passwort. Nimm einen pro Gerät oder Assistent.</p>
  </div>
  {#if visible}<div class="new-token" role="status">
      <strong>Jetzt kopieren: Der neue Token „{visible.name}“ wird nur einmal angezeigt.</strong><label class="field"
        >Token<input
          id="settings-new-token"
          readonly
          value={visible.key}
          bind:this={tokenInput}
          onfocus={(event) => event.currentTarget.select()}
        /></label
      ><Button onclick={() => void copyText(visible.key, tokenInput)}><HeaderIcon name="copy" />Token kopieren</Button>
      <p class="text-meta">
        Im Connector als Header <code>Authorization</code> mit dem Wert <code>Bearer</code>, Leerzeichen, Token.
      </p>
      {#if visible.scope === "mcp"}<label class="field"
          >MCP-Adresse mit diesem Token, nur für Apps ohne Header-Feld<input
            id="settings-mcp-token"
            readonly
            value="{mcpUrl}/{visible.key}"
            bind:this={mcpTokenInput}
            onfocus={(event) => event.currentTarget.select()}
          /></label
        ><Button onclick={() => void copyText(`${mcpUrl}/${visible.key}`, mcpTokenInput)}
          ><HeaderIcon name="copy" />MCP-Adresse kopieren</Button
        >
        <p class="text-meta">Enthält den Token: nicht weitergeben.</p>{/if}
    </div>{/if}
  <ul class="token-list l-list">
    {#each tokens as item (item.id)}<li class="l-row-between">
        <div>
          <strong>{item.name}</strong>
          <p class="text-meta">
            {SCOPE_LABEL[item.scope]}, endet auf {item.hint}, {#if item.lastUsedAt}zuletzt benutzt <time
                datetime={item.lastUsedAt.toISOString()}>{formatDateTime(item.lastUsedAt)}</time
              >{:else}noch nie benutzt{/if}
          </p>
          <p class="text-meta">
            erstellt <time datetime={item.createdAt.toISOString()}>{formatDate(item.createdAt)}</time>
          </p>
        </div>
        <form
          method="post"
          action="?/revoke"
          use:enhance={(input) => {
            if (!window.confirm(`Token „${item.name}“ löschen? Was ihn benutzt, hat danach keinen Zugriff mehr.`)) {
              input.cancel();
              return;
            }
            return revokeForm.submit(input);
          }}
        >
          <input type="hidden" name="op" value="revoke" /><input type="hidden" name="id" value={item.id} />
          <Button
            type="submit"
            variant="quiet"
            size="small"
            class="revoke"
            aria-label="Token „{item.name}“ widerrufen"
            disabled={revokeForm.pending}>Widerrufen</Button
          >
        </form>
      </li>{/each}
  </ul>
  <form class="token-new settings-form" method="post" action="?/token" use:enhance={tokenForm.submit}>
    <input type="hidden" name="op" value="token" />
    <fieldset class="field token-scope">
      <legend>Zugriff</legend>
      {#each SCOPES as scope (scope.value)}<label class="check" for="settings-token-scope-{scope.value}"
          ><input
            id="settings-token-scope-{scope.value}"
            type="radio"
            name="scope"
            value={scope.value}
            checked={scope.value === scopeValue}
          /><span>{scope.label}<span class="helptext">{scope.help}</span></span></label
        >{/each}
    </fieldset>
    <Field id="settings-token-name" label="Name des Tokens" errors={tokenErrors.name}>
      <input
        id="settings-token-name"
        name="name"
        maxlength={maxLength(tokenCreate.shape.name)}
        required
        placeholder="z. B. Erweiterung Laptop, Claude, eigenes Skript"
        value={form?.values?.op === "token" ? (form.values.name ?? "") : ""}
        aria-invalid={Boolean(tokenErrors.name)}
      />
    </Field>
    <div class="actions">
      <Button type="submit" variant="primary" busy={tokenForm.pending}
        ><HeaderIcon name="key-round" />{tokenForm.pending ? "Wird gespeichert …" : "Token erstellen"}</Button
      >
    </div>
  </form>
</section>

<section class="box l-stack paper-card" id="mcp" aria-labelledby="mcp-title">
  <h2 class="title-card" id="mcp-title">MCP und API</h2>
  <p class="text-meta">
    Verbinde Claude und andere KI-Assistenten über die MCP-Adresse. Den Token schickt der Connector im Header
    <code>Authorization: Bearer &lt;Token&gt;</code>.
  </p>
  <div class="copy-row">
    <label class="field"
      ><span class="visually-hidden">MCP-Adresse</span><input
        id="settings-mcp"
        readonly
        value={mcpUrl}
        bind:this={mcpInput}
      /></label
    ><Button variant="soft" onclick={() => void copyText(mcpUrl, mcpInput)}>Kopieren</Button>
  </div>
</section>
