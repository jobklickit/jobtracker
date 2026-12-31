<script lang="ts">
  /* What an account offers, for people who don't have one yet (linked from the login and from the public job search,
     which needs no account). */
  import AiTag from "#lib/ui/AiTag.svelte";
  import Card from "#lib/ui/Card.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";

  let { data } = $props();
  const help = $derived(`${data.site.publicSiteUrl}/docs`);

  // [title, text, uses AI]
  const sections: { title: string; items: [string, string, boolean?][] }[] = [
    {
      title: "Finden",
      items: [
        ["Vorschläge für dich", "Passend zu Profil und Pendelweg. Du merkst oder verwirfst."],
        ["Suchagenten", "Suchen im Hintergrund weiter und melden sich ab der Passung, die du festlegst.", true],
      ],
    },
    {
      title: "Speichern",
      items: [
        ["Per Rechtsklick", "Mit der Browser-Erweiterung auf jeder Stellenseite, auch StepStone, Indeed und LinkedIn."],
        ["Per Link oder Text", "Ohne Erweiterung: Link oder Anzeigentext einfügen."],
        ["Ohne Abtippen", "Firma, Ort, Gehalt und Anforderungen werden aus der Anzeige ausgelesen."],
        ["Bleibt erhalten", "Die Originalanzeige bleibt lesbar, auch wenn sie offline geht."],
      ],
    },
    {
      title: "Bewerben",
      items: [
        ["Passung", "Jede Anforderung gegen dein Profil: was passt, was teilweise passt, was fehlt.", true],
        ["Anschreiben", "Abschnitt für Abschnitt, belegt mit Stationen aus deinem Profil.", true],
        ["Lebenslauf", "Für die Stelle gewichtet, nicht umgeschrieben.", true],
      ],
    },
    {
      title: "Dranbleiben",
      items: [
        ["Der nächste Schritt", "Für jede Bewerbung und für heute: was jetzt ansteht."],
        ["Status mit Datum", "Von „Gemerkt“ bis „Angebot“, mit dem Tag, an dem sich etwas geändert hat."],
        ["Erinnerungen", "Wenn Nachfassen sinnvoll ist. Auch als Kalender-Abo."],
      ],
    },
    {
      title: "Gespräch",
      items: [
        [
          "Wahrscheinliche Fragen",
          "Aus der Anzeige abgeleitet, mit Belegen aus deinem Profil und Platz für Stichpunkte.",
          true,
        ],
        ["Deine Fragen an die Firma", "Eigene sammeln oder Vorschläge übernehmen.", true],
        ["Spickzettel", "Die Rolle, deine stärksten Belege und die offene Lücke auf einen Blick.", true],
        ["Notizen danach", "Wie es lief und was du beim nächsten Mal anders machst."],
      ],
    },
    {
      title: "KI und Daten",
      items: [
        ["Aus deinen Angaben", "Texte entstehen aus deinem Profil. Lücken werden benannt, nicht überspielt."],
        ["Du hast das letzte Wort", "KI macht Fehler. Darum prüfst du alles, bevor es verschickt oder geändert wird."],
        ["Nur das Nötige", "An die KI geht nur, was die jeweilige Funktion braucht."],
        ["Deine Daten bleiben deine", "Alles herunterladen oder das Konto löschen, jederzeit."],
      ],
    },
  ];
</script>

<svelte:head>
  <title>Funktionen – jobklick.it</title>
  <meta
    name="description"
    content="Was ein Konto bei jobklick.it kann: Stellen speichern, dich bewerben, dranbleiben."
  />
  <link rel="canonical" href="{data.site.appSiteUrl}/funktionen" />
</svelte:head>

<div class="wrap">
  {#snippet subtitle()}
    Was dein Konto für deine Bewerbungen tut. Mit <AiTag /> markiert: nutzt künstliche Intelligenz.
  {/snippet}
  <PageHeader title="Funktionen" {subtitle} />
  <div class="sections">
    {#each sections as section (section.title)}
      <Card title={section.title}>
        <div class="items">
          {#each section.items as [title, text, ai] (title)}
            <div>
              <h3 class="title-small">
                {title}{#if ai}{" "}<AiTag />{/if}
              </h3>
              <p>{text}</p>
            </div>
          {/each}
        </div>
      </Card>
    {/each}
    <Card title="Verbinden">
      <div class="items">
        <div>
          <h3 class="title-small"><a href="{help}/erweiterung/">Browser-Erweiterung</a></h3>
          <p>Stellen per Rechtsklick speichern.</p>
        </div>
        <div>
          <h3 class="title-small"><a href="{help}/ki-assistenten/">Claude und ChatGPT</a></h3>
          <p>Dein Assistent liest und pflegt deine Bewerbungen.</p>
        </div>
        <div>
          <h3 class="title-small"><a href="{help}/api-zugang/">API</a></h3>
          <p>Für Entwickler und eigene Automationen.</p>
        </div>
      </div>
    </Card>
    <Card title="Kosten und Konto">
      <div class="items">
        <div>
          <h3 class="title-small">Kostenlos, kein Abo</h3>
          <p>Für die KI gibt es ein wöchentliches Kontingent, danach geht es mit eigenem API-Key weiter.</p>
        </div>
        <div>
          <h3 class="title-small">Mit Einladungslink</h3>
          <p>Nur damit gibt es ein Konto. Du bekommst ihn von jemandem, der jobklick.it schon nutzt.</p>
        </div>
        <div>
          <h3 class="title-small"><a href="{data.site.publicSiteUrl}/">Jobs suchen</a></h3>
          <p>Das geht auch ohne Konto.</p>
        </div>
      </div>
    </Card>
  </div>
</div>

<style>
  .sections {
    display: grid;
    gap: var(--space-4);
  }
  .items {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
    gap: var(--space-5) var(--space-8);
  }
  p {
    margin: var(--space-1) 0 0;
    color: var(--ink-soft);
    font-size: var(--text-ui);
  }
</style>
