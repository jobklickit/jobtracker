<script lang="ts">
  /* Einstellungen → Erinnerungen und Kalender: the follow-up delay and the mail switches (saved on change), and the
     private calendar link (masked until shown; renewing it cuts off existing subscriptions). */
  import { enhance } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { FOLLOW_UP_CHOICES } from "../../schemas/settings.ts";
  import { copyText, SettingsForm } from "./form.svelte.ts";

  let {
    preferences,
    mailReady,
    feedUrl,
    webcalUrl,
  }: {
    preferences: { followUpDays: number; weeklyEmail: boolean; dailyEmail: boolean };
    mailReady: boolean;
    feedUrl: string;
    webcalUrl: string;
  } = $props();

  let values = $derived({ ...preferences });
  const saving = new SettingsForm({
    autosave: true,
    onresult: (result) => {
      if (result.type !== "success") values = { ...preferences };
    },
  });
  const feedForm = new SettingsForm({
    confirm: "Kalender-Link erneuern? Bisherige Abonnements verlieren den Zugriff.",
  });
  let formElement = $state<HTMLFormElement>();
  let feedInput = $state<HTMLInputElement>();
  let feedShown = $state(false);
  // The link's secret part (the last path segment) stays hidden until "Link anzeigen".
  const masked = $derived(feedUrl.slice(0, feedUrl.lastIndexOf("/") + 1) + "••••");

  const dayLabel = (days: number) => (days ? `${days} Tage` : "Nie");
  const mailSwitches = [
    {
      name: "weekly_email",
      key: "weeklyEmail",
      label: "Wochenrückblick per E-Mail",
      help: "Sonntags ab 18 Uhr: deine Bewerbungen der Woche und wo du nachfassen kannst.",
    },
    {
      name: "daily_email",
      key: "dailyEmail",
      label: "Tägliche Zusammenfassung",
      help: "Morgens ab 8 Uhr, nur wenn es etwas gibt.",
    },
  ] as const;
  const save = () => formElement?.requestSubmit();
</script>

<section class="box l-stack paper-card" id="reminders" aria-labelledby="reminders-title">
  <div>
    <h2 class="title-card" id="reminders-title">Erinnerungen</h2>
    <p class="text-meta">jobklick legt nur Aufgaben an, die etwas bringen.</p>
  </div>
  <form
    class="settings-form"
    method="post"
    action="?/notifications"
    aria-busy={saving.pending}
    bind:this={formElement}
    use:enhance={saving.submit}
  >
    <input type="hidden" name="op" value="notifications" />
    <div class="field">
      <div class="choice-row l-row-between">
        <span id="settings-notifications-follow_up_days-label">Nachfassen ohne Antwort nach</span>
        <div
          class="segmented-tabs choice"
          role="radiogroup"
          aria-labelledby="settings-notifications-follow_up_days-label"
        >
          {#each FOLLOW_UP_CHOICES as days (days)}<label class:checked={values.followUpDays === days}
              ><input
                class="sr-only"
                type="radio"
                name="follow_up_days"
                value={days}
                bind:group={values.followUpDays}
                onchange={save}
              />{dayLabel(days)}</label
            >{/each}
        </div>
      </div>
    </div>
    {#if mailReady}{#each mailSwitches as item (item.name)}<div class="field">
          <label class="check switch-row" for="settings-notifications-{item.name}"
            ><input
              id="settings-notifications-{item.name}"
              name={item.name}
              type="checkbox"
              class="switch"
              role="switch"
              aria-checked={values[item.key]}
              bind:checked={values[item.key]}
              onchange={save}
            /><span>{item.label}</span></label
          >
          <p class="helptext">{item.help}</p>
        </div>{/each}{/if}
    <noscript><div class="actions"><Button type="submit" variant="primary">Speichern</Button></div></noscript>
  </form>
</section>

<section class="box l-stack paper-card" id="calendar-feed" aria-labelledby="feed-title">
  <h2 class="title-card" id="feed-title">Kalender abonnieren</h2>
  <p class="text-meta">
    Gespräche, Fristen und Nachfass-Erinnerungen in Apple, Google oder Outlook. Der Link ist privat.
  </p>
  <div class="copy-row">
    <label class="field"
      ><span class="visually-hidden">Privater Kalender-Link</span><input
        id="settings-feed"
        readonly
        value={feedShown ? feedUrl : masked}
        bind:this={feedInput}
        onfocus={(event) => feedShown && event.currentTarget.select()}
      /></label
    ><Button
      aria-pressed={feedShown}
      aria-label={feedShown ? "Link verbergen" : "Link anzeigen"}
      title={feedShown ? "Verbergen" : "Anzeigen"}
      icon
      onclick={() => (feedShown = !feedShown)}><HeaderIcon name={feedShown ? "eye-off" : "eye"} /></Button
    ><Button variant="ink" onclick={() => void copyText(feedUrl, feedInput, () => (feedShown = true))}>Kopieren</Button>
  </div>
  <form class="actions" method="post" action="?/rotateFeed" use:enhance={feedForm.submit}>
    <input type="hidden" name="op" value="rotateFeed" />
    <Button size="small" href={webcalUrl}><HeaderIcon name="calendar-plus" />Im Kalender öffnen</Button>
    <Button type="submit" variant="quiet" size="small" disabled={feedForm.pending}
      ><HeaderIcon name="refresh-cw" />Link erneuern</Button
    >
  </form>
</section>

<style>
  .choice-row {
    flex-wrap: wrap;
  }
  /* The segmented track's pills (styles/components.css .segmented-tabs), as radio labels. */
  .choice > label {
    display: inline-flex;
    flex: none;
    align-items: center;
    min-height: 36px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-pill);
    color: var(--ink-soft);
    font-size: var(--text-small);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .choice > label.checked {
    color: var(--ink);
    background: var(--paper);
    box-shadow: 0 1px 3px rgb(12 13 11 / 0.1);
  }
  .choice > label:has(:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: -2px;
  }
</style>
