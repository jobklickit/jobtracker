<script lang="ts">
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data } = $props();
</script>

<svelte:head>
  <title>Nutzungsbedingungen – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/nutzungsbedingungen" />
</svelte:head>

<div class="wrap prose">
  <PageHeader title="Nutzungsbedingungen" subtitle="Kurz: kostenlos, ohne Garantie, deine Daten bleiben deine." />
  <section class="card pad">
    <h2>Das Angebot</h2>
    <p>
      jobklick.it hilft dir, Stellenanzeigen zu speichern und deine Bewerbungen zu organisieren. Die Nutzung ist
      kostenlos. Es gibt keine versteckten Kosten und kein Abo. Wir entwickeln jobklick.it laufend weiter und können
      Funktionen ändern oder einstellen. Eine bestimmte Verfügbarkeit versprechen wir nicht.
    </p>
    <h2>Wer mitmachen darf</h2>
    <p>Du musst mindestens 18 Jahre alt sein. Pro Person ein Konto. Halte dein Passwort geheim.</p>
    <h2>Deine Inhalte</h2>
    <p>
      Was du speicherst, gehört dir. Wir nutzen es nur, um dir die App bereitzustellen (siehe
      <a href="/datenschutz">Datenschutz</a>). Speichere nur Inhalte, die du verwenden darfst.
    </p>
    <h2>KI-Funktionen</h2>
    <p>
      Die KI macht Fehler. Prüfe Auswertungen, Anschreiben und Gesprächsfragen, bevor du sie verwendest. Das kostenlose
      KI-Kontingent ist begrenzt. Wenn jemand es missbraucht, z. B. automatisiert, können wir das Konto sperren.
    </p>
    <h2>Haftung</h2>
    <p>
      Wir haften unbeschränkt bei Vorsatz und grober Fahrlässigkeit sowie bei Verletzung von Leben, Körper oder
      Gesundheit. Ansonsten haften wir nur, wie es das Gesetz für unentgeltliche Leistungen vorsieht (§§ 521, 599 BGB).
    </p>
    <h2>Kündigung</h2>
    <p>
      Du kannst dein Konto jederzeit unter Einstellungen → Deine Daten löschen. Konten, die 18 Monate lang nicht genutzt
      wurden, löschen wir automatisch mit allen Daten (siehe <a href="/datenschutz">Datenschutz</a>). Wenn wir
      jobklick.it einstellen, sagen wir dir vorher Bescheid, damit du deine Daten herunterladen kannst.
    </p>
    <h2>Recht</h2>
    <p>Es gilt deutsches Recht. Zwingende Verbraucherschutzvorschriften deines Wohnsitzlandes bleiben unberührt.</p>
  </section>
</div>
