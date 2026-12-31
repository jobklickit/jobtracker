<script lang="ts">
  /* Passwort vergessen: the address of the account. The answer is the same whether or not it has one; the form
     stays, so a typo can be sent again. */
  import AuthForm from "#lib/features/auth/AuthForm.svelte";
  import Notices from "#lib/features/auth/Notices.svelte";
  import { forgotPasswordSchema } from "#lib/schemas/auth.ts";
  import { maxLength } from "#lib/schemas/fields.ts";
  import Field from "#lib/ui/Field.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data, form } = $props();
  const errors = $derived(form?.errors ?? {});
  const notice = $derived(form && "notice" in form ? form.notice : "");
</script>

<svelte:head>
  <title>Passwort vergessen – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/forgot-password" />
</svelte:head>

<div class="wrap">
  {#snippet subtitle()}
    Gib die E-Mail-Adresse deines Kontos ein. Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst.<br
    />
    <a href="/login">Zurück zur Anmeldung</a>
  {/snippet}
  <PageHeader title="Passwort vergessen?" {subtitle} />
  {#if notice}<Notices notices={[{ text: notice, kind: "success" }]} />{/if}
  <AuthForm {errors} submit="Link senden" icon="send">
    <Field id="auth-email" label="E-Mail" errors={errors.email}>
      <input
        id="auth-email"
        name="email"
        type="email"
        autocomplete="email"
        maxlength={maxLength(forgotPasswordSchema.shape.email)}
        required
        placeholder=" "
        value={form && "values" in form ? (form.values?.email ?? "") : ""}
        aria-invalid={Boolean(errors.email)}
      />
    </Field>
  </AuthForm>
</div>
