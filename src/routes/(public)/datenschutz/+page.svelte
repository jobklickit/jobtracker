<script lang="ts">
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import Contact from "../Contact.svelte";

  let { data } = $props();
</script>

<svelte:head>
  <title>Datenschutz – jobklick.it</title>
  <link rel="canonical" href="{data.site.appSiteUrl}/datenschutz" />
</svelte:head>

<div class="wrap prose">
  <PageHeader
    title="Datenschutz"
    subtitle="Kurz und ehrlich: was jobklick.it speichert, wohin es geht und was du tun kannst."
  />

  <section class="card pad">
    <h2>Verantwortlich</h2>
    <p><Contact text={data.contact} /></p>

    <h2>Welche Daten wohin gehen</h2>
    <p>Markiert ist, wer eine Angabe zu sehen bekommt. Leere Felder heißen: nie.</p>
    <!-- Focusable so the wide table scrolls with the keyboard. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="datamap" role="region" aria-label="Welche Daten wohin gehen" tabindex="0">
      <table>
        <thead>
          <tr>
            <th scope="col">Angabe</th>
            <th scope="col">Unser Server</th>
            <th scope="col">KI-Anbieter</th>
            <th scope="col">Cloudflare</th>
            <th scope="col">Open&shy;Street&shy;Map</th>
            <th scope="col">open&shy;route&shy;service</th>
            <th scope="col">Google Maps</th>
            <th scope="col">Mail-Anbieter</th>
            <th scope="col">Bunny Fonts</th>
          </tr>
        </thead>
        <tbody>
          <tr
            ><th scope="row">E-Mail</th><td class="on">✓</td><td></td><td class="on">✓</td><td></td><td></td><td
            ></td><td class="on">✓</td><td></td></tr
          >
          <tr
            ><th scope="row">Passwort</th><td class="on">nur Hash</td><td></td><td class="on">✓</td><td></td><td
            ></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Name, Telefon, Website</th><td class="on">✓</td><td class="on">nur im Lebenslauf¹</td><td
              class="on">✓</td
            ><td></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Adresse</th><td class="on">✓</td><td class="on">nur im Lebenslauf¹</td><td class="on">✓</td
            ><td class="on">✓</td><td class="on">als Koordinaten</td><td class="on">bei Klick</td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Lebenslauf</th><td class="on">✓</td><td class="on">beim Einlesen</td><td class="on">✓</td
            ><td></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Berufserfahrung, Ausbildung, Skills</th><td class="on">✓</td><td class="on">✓²</td><td
              class="on">✓</td
            ><td></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Gespeicherte Stellen und Anzeigentext</th><td class="on">✓</td><td class="on">✓²</td><td
              class="on">✓</td
            ><td class="on">Ort</td><td class="on">als Koordinaten</td><td class="on">Ort, bei Klick</td><td></td><td
            ></td></tr
          >
          <tr
            ><th scope="row">Notizen, Gesprächsvorbereitung</th><td class="on">✓</td><td></td><td class="on">✓</td><td
            ></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Anschreiben, Schreibstil-Hinweise</th><td class="on">✓</td><td class="on"
              >beim Schreiben</td
            ><td class="on">✓</td><td></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Feedback</th><td class="on">✓</td><td></td><td class="on">✓</td><td></td><td></td><td
            ></td><td class:on={data.feedbackEmail}>{data.feedbackEmail ? "an uns weitergeleitet" : ""}</td><td
            ></td></tr
          >
          <tr
            ><th scope="row">Chat-Nachrichten</th><td class="on">✓</td><td class="on">✓</td><td class="on">✓</td><td
            ></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Importierte Dateien</th><td class="on">✓</td><td class="on">✓</td><td class="on">✓</td><td
            ></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">Eigener KI-Schlüssel</th><td class="on">verschlüsselt</td><td class="on">dein Anbieter</td
            ><td class="on">✓</td><td></td><td></td><td></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">KI-Nutzung und Tokens</th><td class="on">✓</td><td></td><td></td><td></td><td></td><td
            ></td><td></td><td></td></tr
          >
          <tr
            ><th scope="row">IP-Adresse</th><td class="on">Logs, 7 Tage</td><td></td><td class="on">✓</td><td class="on"
              >Kartenbilder</td
            ><td></td><td class="on">bei Klick</td><td></td><td class="on">✓</td></tr
          >
        </tbody>
      </table>
    </div>
    <p class="datamap-notes">
      ¹ Name, Adresse, E-Mail, Telefon und Website aus deinem Profil schicken wir nie an die KI: Sie bekommt
      Platzhalter, die echten Angaben setzt unser Server danach ein. Nur beim Einlesen des Lebenslaufs stehen sie im
      Text, und was du selbst in den Chat schreibst, geht so an die KI.<br />
      ² Beim Vorbereiten von Gesprächen, Anschreiben, Chat, Profil-Abgleich, Sortieren von Stellenvorschlägen und Ausfüllen
      von Bewerbungsformularen. Beim Sortieren auch die Titel deiner gespeicherten und bewerteten Stellen.
    </p>

    <h2>Speichern und Löschen</h2>
    <p>
      Wir speichern nur, was du selbst einträgst oder speicherst, damit die App funktioniert (Art. 6 Abs. 1 lit. b
      DSGVO). Die Daten liegen auf unserem Server{#if data.hoster}
        bei {data.hoster}{/if} und bleiben dort, bis du sie oder dein Konto löschst. Die KI-Nutzung zählen wir für Kosten
      und das Freikontingent.
    </p>
    <ul>
      <li>
        <strong>Inaktive Konten:</strong> 18 Monate ohne Anmeldung, gespeicherte oder geänderte Stelle und KI-Funktion → wir
        löschen das Konto mit allen Daten.
      </li>
      <li>
        <strong>Sicherungen:</strong> täglich, auf demselben Server, nach 14 Tagen gelöscht. Gelöschte Daten können so bis
        zu 14 Tage in einer Sicherung bleiben.
      </li>
      <li>
        <strong>Server-Logs:</strong> Anfragen mit IP-Adresse, um Fehler und Missbrauch zu erkennen (Art. 6 Abs. 1 lit. f
        DSGVO), nach 7 Tagen gelöscht.
      </li>
      <li>
        <strong>Cookies:</strong> nur für die Anmeldung und den Schutz von Formularen. Dein Hell/Dunkel-Design merkt sich
        nur dein Browser.
      </li>
    </ul>

    <h2>Die Empfänger</h2>
    <ul>
      <li>
        <strong>KI-Anbieter</strong>: nur wenn du eine KI-Funktion nutzt. Mit eigenem Schlüssel der Anbieter, den du
        einstellst{#if data.sharedProvider}, sonst <strong>{data.sharedProvider}</strong>{/if}. Das automatische
        Auswerten von Anzeigen und den Abgleich mit deinem Profil kannst du unter Einstellungen → KI im Hintergrund
        ausschalten; dann fragt die KI nur, wenn du selbst auf einen KI-Knopf klickst.
      </li>
      <li>
        <strong>Cloudflare (Cloudflare, Inc., USA)</strong>: Alle Anfragen laufen über Cloudflare, das Angriffe und
        automatisierte Zugriffe abwehrt (Art. 6 Abs. 1 lit. f DSGVO). Cloudflare sieht dabei den Inhalt der Anfragen,
        auch hochgeladene Lebensläufe. Zertifiziert nach dem EU-US Data Privacy Framework, mit Vertrag zur
        Auftragsverarbeitung.
      </li>
      <li>
        <strong>OpenStreetMap (Nominatim)</strong>: findet Stellenorte und deine Adresse auf der Karte und liefert die
        Kartenbilder.
      </li>
      <li>
        <strong>openrouteservice (HeiGIT gGmbH, Heidelberg)</strong>: schätzt die Fahrzeit von Zuhause zur Stelle.
      </li>
      <li>
        <strong>Google Maps</strong>: Die Links „Route ansehen“ und die Ortsangabe einer Stelle enthalten deine Adresse
        und den Ort. Google erfährt sie erst, wenn du klickst.
      </li>
      <li>
        <strong>Mail-Anbieter</strong>: erhält deine E-Mail-Adresse und den Nachrichteninhalt, zum Beispiel für die
        Begrüßung nach der Registrierung, die Bestätigung deiner Adresse und ein neues Passwort.
      </li>
      <li><strong>Bunny Fonts (BunnyWay d.o.o., Slowenien)</strong>: lädt die Schrift.</li>
    </ul>
    <p>Wir verkaufen nichts, zeigen keine Werbung und nutzen keine Tracker.</p>

    <h2>Deine Rechte</h2>
    <p>
      Du kannst jederzeit Auskunft, Berichtigung, Löschung, Einschränkung und eine Kopie deiner Daten verlangen und
      widersprechen. Das meiste geht direkt selbst: unter
      {#if data.site.signedIn}<a href="/settings#data">Einstellungen → Deine Daten</a>{:else}Einstellungen → Deine Daten{/if}
      lädst du alle Daten herunter oder löschst dein Konto. Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde
      beschweren.
    </p>
  </section>
</div>
