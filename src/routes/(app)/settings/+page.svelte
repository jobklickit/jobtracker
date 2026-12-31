<script lang="ts">
  /* Einstellungen: a vertical tab list, one panel per tab. The hash picks the tab: choosing a tab writes `#<tab>`,
     and a hash naming anything inside a panel (#invite, #ai-own, #tokens, …) opens that panel. */
  import { onMount } from "svelte";
  import { replaceState } from "$app/navigation";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import AccountPanel from "#lib/features/settings/AccountPanel.svelte";
  import AiPanel from "#lib/features/settings/AiPanel.svelte";
  import RemindersPanel from "#lib/features/settings/RemindersPanel.svelte";
  import AccessPanel from "#lib/features/settings/AccessPanel.svelte";
  import DataPanel from "#lib/features/settings/DataPanel.svelte";
  import type { SettingsResult } from "#lib/features/settings/form.svelte.ts";
  import "#lib/features/settings/settings.css";

  let { data, form } = $props();
  const result = $derived(form as SettingsResult);

  const tabs = [
    { id: "konto", label: "Konto" },
    { id: "ki", label: "KI" },
    { id: "kalender", label: "Erinnerungen und Kalender" },
    { id: "zugaenge", label: "Erweiterung und Zugänge" },
    { id: "daten", label: "Deine Daten" },
  ];
  // A failed save without JS re-renders the page: open the tab of the form that failed.
  const failedTab: Record<string, string> = {
    email: "konto",
    password: "konto",
    own: "ki",
    token: "zugaenge",
    delete: "daten",
  };
  // svelte-ignore state_referenced_locally
  let active = $state(failedTab[result?.values?.op ?? ""] ?? "konto");

  function fromHash() {
    let hash = "";
    try {
      hash = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      return;
    }
    const panel = hash ? document.getElementById(hash)?.closest<HTMLElement>("[data-settings-panel]") : null;
    if (panel) active = panel.id;
  }

  function pick(id: string) {
    active = id;
    replaceState(`#${id}`, {});
  }

  /** The tab pattern's keys (vertical): arrows, Home and End move to a tab and open it (roving tabindex). */
  function keys(event: KeyboardEvent, index: number) {
    const last = tabs.length - 1;
    const next = ({ ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: last } as Record<string, number>)[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length]!;
    pick(tab.id);
    document.getElementById(`settings-tab-${tab.id}`)?.focus();
  }

  onMount(() => {
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  });
</script>

<svelte:head><title>Einstellungen</title></svelte:head>

<div class="wrap settings-page labels-above">
  <PageHeader title="Einstellungen" />
  <div class="settings-layout">
    <nav class="section-nav paper-card" aria-label="Bereiche der Einstellungen">
      <div role="tablist" aria-orientation="vertical">
        {#each tabs as tab, index (tab.id)}<button
            type="button"
            role="tab"
            id="settings-tab-{tab.id}"
            aria-controls={tab.id}
            aria-selected={active === tab.id}
            tabindex={active === tab.id ? 0 : -1}
            onclick={() => pick(tab.id)}
            onkeydown={(event) => keys(event, index)}>{tab.label}</button
          >{/each}
      </div>
    </nav>
    <div class="panels l-stack">
      <div
        id="konto"
        class="panel l-stack"
        role="tabpanel"
        aria-labelledby="settings-tab-konto"
        data-settings-panel
        hidden={active !== "konto"}
      >
        <AccountPanel
          email={data.email}
          inviteUrl={data.inviteUrl}
          invitees={data.invitees}
          passwordRules={data.passwordRules}
          form={result}
        />
      </div>
      <div
        id="ki"
        class="panel l-stack"
        role="tabpanel"
        aria-labelledby="settings-tab-ki"
        data-settings-panel
        hidden={active !== "ki"}
      >
        <AiPanel preferences={data.preferences} ai={data.ai} form={result} />
      </div>
      <div
        id="kalender"
        class="panel l-stack"
        role="tabpanel"
        aria-labelledby="settings-tab-kalender"
        data-settings-panel
        hidden={active !== "kalender"}
      >
        <RemindersPanel
          preferences={data.preferences}
          mailReady={data.mailReady}
          feedUrl={data.feedUrl}
          webcalUrl={data.webcalUrl}
        />
      </div>
      <div
        id="zugaenge"
        class="panel l-stack"
        role="tabpanel"
        aria-labelledby="settings-tab-zugaenge"
        data-settings-panel
        hidden={active !== "zugaenge"}
      >
        <AccessPanel tokens={data.tokens} mcpUrl={data.mcpUrl} docsUrl={data.docsUrl} form={result} />
      </div>
      <div
        id="daten"
        class="panel l-stack"
        role="tabpanel"
        aria-labelledby="settings-tab-daten"
        data-settings-panel
        hidden={active !== "daten"}
      >
        <DataPanel form={result} />
      </div>
    </div>
  </div>
</div>
