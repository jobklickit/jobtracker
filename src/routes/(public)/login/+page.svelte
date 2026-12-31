<script lang="ts">
  /* Anmelden: e-mail and password; `next` goes along, so the user lands where they wanted to go. "Passwort
     vergessen?" leads to the reset (/forgot-password). */
  import AuthForm from "#lib/features/auth/AuthForm.svelte";
  import Notices from "#lib/features/auth/Notices.svelte";
  import { loginSchema } from "#lib/schemas/auth.ts";
  import { maxLength } from "#lib/schemas/fields.ts";
  import Field from "#lib/ui/Field.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data, form } = $props();
  const errors = $derived(form?.errors ?? {});
</script>

<svelte:head>
  <title>Anmelden – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/login" />
</svelte:head>

<div class="wrap">
  {#snippet subtitle()}
    Noch kein Konto? Das geht nur mit einem Einladungslink. <a href="/funktionen">Was ein Konto kann</a><br />
    <a href="{data.site.publicSiteUrl}/">Jobs suchen, ohne Konto</a>
  {/snippet}
  <PageHeader title="Anmelden" {subtitle} />
  <Notices notices={data.notices} />
  <AuthForm {errors} submit="Anmelden" icon="log-in">
    <!-- The field keeps the name `username`, so saved logins in password managers still match. -->
    <Field id="auth-username" label="E-Mail" errors={errors.username}>
      <input
        id="auth-username"
        name="username"
        type="email"
        autocomplete="username"
        maxlength={maxLength(loginSchema.shape.username)}
        required
        placeholder=" "
        value={form?.values?.username ?? ""}
        aria-invalid={Boolean(errors.username)}
      />
    </Field>
    <Field id="auth-password" label="Passwort" errors={errors.password}>
      <input
        id="auth-password"
        name="password"
        type="password"
        autocomplete="current-password"
        maxlength={maxLength(loginSchema.shape.password)}
        required
        placeholder=" "
        aria-invalid={Boolean(errors.password)}
      />
    </Field>
    <p class="forgot"><a href="/forgot-password">Passwort vergessen?</a></p>
    <input type="hidden" name="next" value={form?.values?.next ?? data.next} />
  </AuthForm>
</div>

<style>
  .forgot {
    margin: calc(-1 * var(--space-2)) 0 0;
    font-size: var(--text-small);
  }
</style>
