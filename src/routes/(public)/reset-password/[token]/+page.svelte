<script lang="ts">
  /* Neues Passwort, from the link in the reset mail: the new password twice, with the registration's rules. A used or
     expired link (also one spent in another tab meanwhile: the load runs again after the action) shows the way to a
     new one instead of the form. */
  import AuthForm from "#lib/features/auth/AuthForm.svelte";
  import Notices from "#lib/features/auth/Notices.svelte";
  import { resetPasswordSchema } from "#lib/schemas/auth.ts";
  import { maxLength } from "#lib/schemas/fields.ts";
  import Button from "#lib/ui/Button.svelte";
  import Field from "#lib/ui/Field.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data, form } = $props();
  const errors = $derived(form?.errors ?? {});
</script>

<svelte:head>
  <title>Neues Passwort – jobklick.it</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="wrap">
  {#if !data.invalid}
    <PageHeader title="Neues Passwort" subtitle="Leg ein neues Passwort für dein Konto fest." />
    <AuthForm {errors} submit="Passwort speichern" icon="key-round">
      <Field id="auth-new_password1" label="Neues Passwort" help={data.passwordRules} errors={errors.new_password1}>
        <input
          id="auth-new_password1"
          name="new_password1"
          type="password"
          autocomplete="new-password"
          maxlength={maxLength(resetPasswordSchema.shape.new_password1)}
          required
          placeholder=" "
          aria-invalid={Boolean(errors.new_password1)}
        />
      </Field>
      <Field id="auth-new_password2" label="Neues Passwort wiederholen" errors={errors.new_password2}>
        <input
          id="auth-new_password2"
          name="new_password2"
          type="password"
          autocomplete="new-password"
          maxlength={maxLength(resetPasswordSchema.shape.new_password2)}
          required
          placeholder=" "
          aria-invalid={Boolean(errors.new_password2)}
        />
      </Field>
    </AuthForm>
  {:else}
    <PageHeader title="Link abgelaufen" />
    <Notices notices={[{ text: data.invalid, kind: "error" }]} />
    <div class="actions">
      <Button variant="primary" href="/forgot-password"><HeaderIcon name="send" />Neuen Link anfordern</Button>
    </div>
  {/if}
</div>
