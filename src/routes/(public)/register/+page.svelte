<script lang="ts">
  /* Registrieren: e-mail, password twice, the 18+/terms box. Only browsers that came
     through an invitation link get here; the server sends the others to /login. */
  import AuthForm from "#lib/features/auth/AuthForm.svelte";
  import CheckField from "#lib/features/auth/CheckField.svelte";
  import Notices from "#lib/features/auth/Notices.svelte";
  import { PASSWORD_RULES, registerSchema } from "#lib/schemas/auth.ts";
  import { maxLength } from "#lib/schemas/fields.ts";
  import Field from "#lib/ui/Field.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data, form } = $props();
  const errors = $derived(form?.errors ?? {});
</script>

<svelte:head>
  <title>Registrieren – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/register" />
</svelte:head>

<div class="wrap">
  {#snippet subtitle()}
    Du wurdest eingeladen. Behalte den Überblick über deine Bewerbungen. Schon ein Konto? <a href="/login">Anmelden</a>
  {/snippet}
  <PageHeader title="Registrieren" {subtitle} />
  <Notices notices={data.notices} />
  <AuthForm {errors} submit="Konto erstellen" icon="user-plus">
    <Field id="auth-email" label="E-Mail" errors={errors.email}>
      <input
        id="auth-email"
        name="email"
        type="email"
        autocomplete="email"
        maxlength={maxLength(registerSchema.shape.email)}
        required
        placeholder=" "
        value={form?.values?.email ?? ""}
        aria-invalid={Boolean(errors.email)}
      />
    </Field>
    <Field id="auth-password1" label="Passwort" help={PASSWORD_RULES} errors={errors.password1}>
      <input
        id="auth-password1"
        name="password1"
        type="password"
        autocomplete="new-password"
        maxlength={maxLength(registerSchema.shape.password1)}
        required
        placeholder=" "
        aria-invalid={Boolean(errors.password1)}
      />
    </Field>
    <Field id="auth-password2" label="Passwort wiederholen" errors={errors.password2}>
      <input
        id="auth-password2"
        name="password2"
        type="password"
        autocomplete="new-password"
        maxlength={maxLength(registerSchema.shape.password2)}
        required
        placeholder=" "
        aria-invalid={Boolean(errors.password2)}
      />
    </Field>
    <CheckField id="auth-terms" name="terms" checked={form?.values?.terms === "on"} errors={errors.terms}>
      Ich bin mindestens 18 Jahre alt und akzeptiere die
      <a href="/nutzungsbedingungen" target="_blank">Nutzungsbedingungen</a>.
      <a href="/datenschutz" target="_blank">Datenschutz</a>
    </CheckField>
  </AuthForm>
</div>
