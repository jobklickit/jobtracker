<script lang="ts">
  let { data } = $props();
</script>

<svelte:head>
  <title>API documentation | jobklick.it</title>
  <link rel="canonical" href={data.canonicalUrl} />
</svelte:head>

<article class="wrap prose">
  <h1>KI-Assistenten und API</h1>
  <p>
    Verbinde Claude, Le Chat oder eigene Programme mit deinen Bewerbungen (MCP). Den Token dafür erstellst du unter <a
      href="/settings#extension">Einstellungen → Erweiterung und Zugänge</a
    >. Wähle dort den Zugriff „Nur KI-Assistenten (MCP)“, wenn der Token nur für KI-Assistenten ist.
  </p>
  <ul>
    <li>
      <strong>Claude (claude.ai, Desktop, Mobil):</strong> unter Einstellungen → Connectors einen eigenen Connector mit
      der Adresse <code>{data.mcpUrl}</code> hinzufügen, Anmeldung „No sign-in“, und unter „Request headers“ den Header
      <code>authorization</code> mit dem Wert <code>Bearer &lt;Token&gt;</code>. Bietet der Dialog „API key“ an: dort
      den Token eintragen und als <code>Authorization: Bearer</code> senden.
    </li>
    <li>
      <strong>Claude Code:</strong>
      <code>claude mcp add --transport http jobklick {data.mcpUrl} --header "Authorization: Bearer &lt;Token&gt;"</code>
    </li>
    <li>
      <strong>Le Chat, eigene Programme:</strong> <code>{data.mcpUrl}</code> mit dem Header
      <code>Authorization: Bearer &lt;Token&gt;</code>. Bei Le Chat: Authentifizierung „API-Key“.
    </li>
    <li>
      <strong>Apps ohne Header-Feld:</strong> die Adresse <code>{data.mcpUrl}/&lt;Token&gt;</code>, nur mit einem
      MCP-Token. Ein API-Token gilt nie in einer Adresse.
    </li>
    <li>
      <strong>REST-API:</strong> <code>{data.apiUrl}jobs</code> mit dem Header
      <code>Authorization: Bearer &lt;Token&gt;</code> und einem API-Token.
    </li>
  </ul>
  <h2>API documentation</h2>
  <p>
    <a href="/docs/api.md" data-sveltekit-reload>Markdown</a>,
    <a href="/openapi.json" data-sveltekit-reload>OpenAPI</a>,
    <a href="/auth.md" data-sveltekit-reload>Authentication</a>
  </p>
  <pre>{data.documentation}</pre>
</article>

<style>
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
