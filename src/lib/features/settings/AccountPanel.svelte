<script lang="ts">
  /* Einstellungen → Konto: the login address, e-mail and password changes, Darstellung, the invite link, Abmelden. */
  import { enhance } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { INVITE_SHARE } from "../../copy/invite.ts";
  import { maxLength } from "../../schemas/fields.ts";
  import { emailChange } from "../../schemas/settings.ts";
  import { copyText, errorsFor, SettingsForm, type SettingsResult } from "./form.svelte.ts";
  import ThemeChoice from "./ThemeChoice.svelte";

  let {
    email,
    inviteUrl,
    invitees,
    passwordRules,
    form,
  }: { email: string; inviteUrl: string; invitees: number; passwordRules: string; form: SettingsResult } = $props();

  const emailForm = new SettingsForm();
  const passwordForm = new SettingsForm();
  const inviteForm = new SettingsForm({
    confirm: "Neuen Einladungslink erstellen? Der bisherige gilt dann nicht mehr.",
  });
  const emailErrors = $derived(errorsFor(form, "email"));
  const passwordErrors = $derived(errorsFor(form, "password"));
  const number = (value: number) => new Intl.NumberFormat("de-DE").format(value);

  let inviteInput = $state<HTMLInputElement>();
  // Phones: the system's share sheet (Messenger, Mail, …); elsewhere only Kopieren. Known in the browser only.
  let canShare = $state(false);
  $effect(() => {
    canShare = "share" in navigator;
  });

  async function share() {
    try {
      await navigator.share({ ...INVITE_SHARE, url: inviteUrl });
    } catch {
      // closed the share sheet: nothing to do
    }
  }
</script>

<section class="box rows l-stack paper-card" id="account" aria-label="Konto">
  <div class="lrow l-row-between">
    <span class="muted">Angemeldet als</span><strong class="value">{email}</strong>
  </div>
  <details class="lrow-more" open={Object.keys(emailErrors).length > 0}>
    <summary class="lrow l-row-between"><span>E-Mail ändern</span><HeaderIcon size="md" name="chevron-right" /></summary
    >
    <form class="more settings-form" method="post" action="?/email" use:enhance={emailForm.submit}>
      <input type="hidden" name="op" value="email" />
      <Field id="settings-email-email" label="Neue E-Mail" errors={emailErrors.email}>
        <input
          id="settings-email-email"
          name="email"
          type="email"
          autocomplete="email"
          maxlength={maxLength(emailChange.shape.email)}
          required
          value={form?.values?.op === "email" ? (form.values.email ?? "") : email}
          aria-invalid={Boolean(emailErrors.email)}
        />
      </Field>
      <Field id="settings-email-password" label="Aktuelles Passwort" errors={emailErrors.password}>
        <input
          id="settings-email-password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          aria-invalid={Boolean(emailErrors.password)}
        />
      </Field>
      <div class="actions">
        <Button type="submit" size="small" busy={emailForm.pending}
          ><HeaderIcon name="mail" />{emailForm.pending ? "Wird gespeichert …" : "E-Mail speichern"}</Button
        >
      </div>
    </form>
  </details>
  <details class="lrow-more" open={Object.keys(passwordErrors).length > 0}>
    <summary class="lrow l-row-between"
      ><span>Passwort ändern</span><HeaderIcon size="md" name="chevron-right" /></summary
    >
    <form class="more settings-form" method="post" action="?/password" use:enhance={passwordForm.submit}>
      <input type="hidden" name="op" value="password" />
      <Field id="settings-password-old_password" label="Aktuelles Passwort" errors={passwordErrors.old_password}>
        <input
          id="settings-password-old_password"
          name="old_password"
          type="password"
          autocomplete="current-password"
          required
          aria-invalid={Boolean(passwordErrors.old_password)}
        />
      </Field>
      <Field
        id="settings-password-new_password1"
        label="Neues Passwort"
        help={passwordRules}
        errors={passwordErrors.new_password1}
      >
        <input
          id="settings-password-new_password1"
          name="new_password1"
          type="password"
          autocomplete="new-password"
          required
          aria-invalid={Boolean(passwordErrors.new_password1)}
        />
      </Field>
      <Field
        id="settings-password-new_password2"
        label="Neues Passwort wiederholen"
        errors={passwordErrors.new_password2}
      >
        <input
          id="settings-password-new_password2"
          name="new_password2"
          type="password"
          autocomplete="new-password"
          required
          aria-invalid={Boolean(passwordErrors.new_password2)}
        />
      </Field>
      <div class="actions">
        <Button type="submit" size="small" busy={passwordForm.pending}
          ><HeaderIcon name="key-round" />{passwordForm.pending ? "Wird gespeichert …" : "Passwort speichern"}</Button
        >
      </div>
    </form>
  </details>
  <div class="lrow l-row-between theme-row" id="theme">
    <span id="theme-title">Darstellung</span>
    <ThemeChoice />
  </div>
</section>

<section class="box l-stack paper-card" id="invite" aria-labelledby="invite-title">
  <h2 class="title-card" id="invite-title">Freunde einladen</h2>
  <p class="text-meta">
    Ein neues Konto gibt es nur über einen Einladungslink wie deinen.
    {#if invitees === 1}Eine Person ist schon dabei.{:else if invitees}{number(invitees)} Personen sind schon dabei.{/if}
  </p>
  <div class="copy-row">
    <label class="field"
      ><span class="visually-hidden">Dein Einladungslink</span><input
        id="settings-invite"
        readonly
        value={inviteUrl}
        bind:this={inviteInput}
        onfocus={(event) => event.currentTarget.select()}
      /></label
    >{#if canShare}<Button onclick={() => void share()}>Teilen</Button>{/if}<Button
      variant="ink"
      onclick={() => void copyText(inviteUrl, inviteInput)}>Kopieren</Button
    >
  </div>
  <form class="actions" method="post" action="?/rotateInvite" use:enhance={inviteForm.submit}>
    <input type="hidden" name="op" value="rotateInvite" />
    <Button type="submit" variant="quiet" size="small" disabled={inviteForm.pending}
      ><HeaderIcon name="refresh-cw" />Link erneuern</Button
    >
  </form>
</section>

<!-- /logout (POST) flashes "Du bist abgemeldet." and goes to /login. -->
<form class="logout" method="post" action="/logout">
  <Button type="submit" variant="paper"><HeaderIcon name="log-out" />Abmelden</Button>
</form>

<style>
  .logout {
    align-self: flex-start;
  }
  @media (max-width: 760px) {
    .theme-row {
      flex-wrap: wrap;
    }
  }
</style>
