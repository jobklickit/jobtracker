<script lang="ts">
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Contact from "../Contact.svelte";

  let { data } = $props();
</script>

<svelte:head>
  <title>Impressum – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/impressum" />
</svelte:head>

<div class="wrap prose">
  <PageHeader title="Impressum" subtitle="Angaben nach § 5 DDG." />
  <section class="card pad">
    <h2>Anbieter</h2>
    <p><Contact text={data.contact} /></p>
    <h2>Verantwortlich für den Inhalt</h2>
    <p>Wie oben (§ 18 Abs. 2 MStV).</p>
    <h2>Streitbeilegung</h2>
    <p>
      Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle
      teilzunehmen.
    </p>
  </section>
</div>
