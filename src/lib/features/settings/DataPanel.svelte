<script lang="ts">
  /* Einstellungen → Deine Daten: the ZIP export and deleting the account (password confirmed). */
  import { enhance } from "$app/forms";
  import Button from "../../ui/Button.svelte";
  import Field from "../../ui/Field.svelte";
  import HeaderIcon from "../../ui/HeaderIcon.svelte";
  import { errorsFor, SettingsForm, type SettingsResult } from "./form.svelte.ts";

  let { form }: { form: SettingsResult } = $props();

  const deleteForm = new SettingsForm({ confirm: "Dein Konto und alle Daten endgültig löschen?" });
  const errors = $derived(errorsFor(form, "delete"));
</script>

<section class="box rows l-stack paper-card" id="data" aria-label="Deine Daten">
  <div class="lrow l-row-between">
    <span
      ><strong>Daten herunterladen</strong><span class="sub text-meta"
        >Alles, was jobklick über dich gespeichert hat, als ZIP</span
      ></span
    ><Button variant="soft" size="small" href="/settings/export" data-sveltekit-reload>Herunterladen</Button>
  </div>
  <a class="lrow link-row l-row-between" href="/datenschutz" target="_blank" rel="noopener"><span>Datenschutz</span></a>
</section>

<section class="box danger l-stack paper-card" id="delete" aria-labelledby="delete-title">
  <h2 class="title-card" id="delete-title">Konto löschen</h2>
  <p class="text-meta">
    Löscht alle Bewerbungen, Notizen und Unterlagen endgültig. Das lässt sich nicht rückgängig machen.
  </p>
  <form class="settings-form" method="post" action="?/delete" use:enhance={deleteForm.submit}>
    <input type="hidden" name="op" value="delete" />
    <Field id="settings-delete-password" label="Passwort zur Bestätigung" errors={errors.password}>
      <input
        id="settings-delete-password"
        name="password"
        type="password"
        autocomplete="current-password"
        required
        aria-invalid={Boolean(errors.password)}
      />
    </Field>
    <div class="actions">
      <Button type="submit" variant="danger" busy={deleteForm.pending}
        ><HeaderIcon name="trash-2" />{deleteForm.pending ? "Wird gespeichert …" : "Konto endgültig löschen"}</Button
      >
    </div>
  </form>
</section>
