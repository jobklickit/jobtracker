<script lang="ts">
  /* Feedback: one text, sent with the page the form was opened from. The server flashes "Danke für dein Feedback!"
     and leads back to that page (or Start). */
  import { enhance } from "$app/forms";
  import Button from "#lib/ui/Button.svelte";
  import Field from "#lib/ui/Field.svelte";
  import HeaderIcon from "#lib/ui/HeaderIcon.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import StatusMessage from "#lib/ui/StatusMessage.svelte";
  import { FEEDBACK_MAX } from "#lib/schemas/feedback.ts";

  let { data, form } = $props();
  // The draft is the user's until it is sent; a failed send keeps it (the server echoes it back without JS).
  // svelte-ignore state_referenced_locally
  let text = $state(form?.values?.text ?? "");
  let pending = $state(false);
  let sent = $state(false);
  const errors = $derived(form?.errors ?? {});
</script>

<svelte:head><title>Feedback</title></svelte:head>
<svelte:window
  onbeforeunload={(event) => {
    if (!sent && (pending || text.trim())) {
      event.preventDefault();
      event.returnValue = "";
    }
  }}
/>

<div class="wrap">
  <PageHeader title="Feedback" subtitle="Was klappt gut, was stört, was fehlt dir?" />
  <form
    class="card pad feedback-form l-stack"
    method="post"
    aria-busy={pending}
    use:enhance={() => {
      pending = true;
      return async ({ result, update }) => {
        pending = false;
        if (result.type === "redirect") sent = true;
        await update({ reset: false });
      };
    }}
  >
    <input type="hidden" name="page" value={data.page} />
    <Field id="feedback-text" label="Dein Feedback" errors={errors.text}>
      <textarea
        id="feedback-text"
        name="text"
        rows="6"
        maxlength={FEEDBACK_MAX}
        placeholder=" "
        bind:value={text}
        aria-invalid={Boolean(errors.text)}></textarea>
    </Field>
    {#each errors.__all__ ?? [] as message, index (index)}<StatusMessage kind="error">{message}</StatusMessage>{/each}
    <div class="actions">
      <Button type="submit" variant="primary" busy={pending} disabled={!text.trim()}
        ><HeaderIcon name="send" />{pending ? "Wird gesendet …" : "Absenden"}</Button
      >{#if data.page}<Button href={data.page}><HeaderIcon name="x" />Abbrechen</Button>{/if}
    </div>
  </form>
  <p class="helptext">
    Wir speichern dein Feedback mit deinem Konto und der Seite, von der du kommst, damit wir nachfragen können.
  </p>
</div>

<style>
  .feedback-form .actions {
    margin: 0;
  }
</style>
