// The MCP tools: name, German description and input schema (verbatim from the old
// app, numbers now `integer`), and what each one runs; new are the title, the corrected annotations, the output schema
// of the structured result and which result fields are untrusted data (stored or third-party text a prompt injection
// could hide in; ./server.ts fences them). The handlers get every argument as a string. The jobs operations live next
// to the REST API (features/api/tools.ts), the finder ones in ./finder.ts; here only the profile and the assistant.
import type { Ctx } from "../../context.ts";
import { JOB_STATUSES } from "../../db/schema/index.ts";
import { NoAiError } from "../../ai/client.ts";
import { env } from "../../env.ts";
import {
  addJobNote,
  fetchJob,
  saveJobForAssistant,
  searchJobs,
  setJobStatus,
  STATUS_CHOICES,
  ToolError,
} from "../api/tools.ts";
import { pyLen } from "../assistant/rules.ts";
import { answer, applicationContext } from "../assistant/workspace.ts";
import { berlinToday } from "../jobs/rules.ts";
import { apiProfile, profileRow } from "../profile/queries.ts";
import { pageNumber, type Args } from "./args.ts";
import { findJobs, getSuggestions, offered, readListing, saveSearchAgent } from "./finder.ts";

/** The applicant profile: skills, experience and education. */
async function getProfile(ctx: Ctx) {
  const [profile, row] = await Promise.all([apiProfile(ctx), profileRow(ctx.db, ctx.user.id)]);
  const today = berlinToday();
  return {
    name: profile.full_name,
    city: profile.city,
    country: profile.country,
    skills: row.skills,
    experience: profile.experience.map((e) => ({
      title: e.title,
      company: e.company,
      start: e.start,
      end: e.end,
      description: e.description,
    })),
    // ongoing: no end yet, or an end still ahead (the planned graduation, if the user entered one)
    education: profile.education.map((e) => ({
      institution: e.institution,
      degree: e.degree,
      start: e.start,
      end: e.end,
      ongoing: e.end === null || e.end > today,
    })),
  };
}

function getApplicationContext(ctx: Ctx, { query = "", offset = "0", limit = "20" }: Args) {
  return applicationContext(ctx, {
    query,
    offset: pageNumber(offset, "offset", 0),
    limit: pageNumber(limit, "limit", 1, 50),
  });
}

async function askAssistant(ctx: Ctx, args: Args) {
  const question = (args.question ?? "").trim();
  if (!question || pyLen(question) > 4000) throw new ToolError("Gib eine Frage mit 1 bis 4000 Zeichen an.");
  let result;
  try {
    result = await answer(ctx, [{ role: "user", text: question }]);
  } catch (error) {
    if (error instanceof NoAiError) throw new ToolError(error.message);
    // Provider errors can contain credentials, request content or URLs.
    console.error("ask_assistant failed", (error as Error)?.name);
    throw new ToolError("Die KI ist gerade nicht erreichbar. Versuch es später noch einmal.");
  }
  return {
    ...result,
    sources: result.sources.map((source) => ({
      ...source,
      url: source.url.startsWith("/") ? env.appSiteUrl + source.url : source.url,
    })),
  };
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type Json = { [key: string]: JsonValue };

type Schema = {
  type: "object";
  properties: Record<string, Json>;
  required: string[];
  additionalProperties: false;
};

const schema = (properties: Schema["properties"] = {}, required: string[] = []): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** An output schema: the result object, its fields described loosely where third-party data fills them. */
const output = (properties: Record<string, Json>, required = Object.keys(properties)): Json => ({
  type: "object",
  properties,
  required,
});

const string = { type: "string" };
const boolean = { type: "boolean" };
const integer = { type: "integer" };
const nullable = (type: string) => ({ type: [type, "null"] });
const listOf = (items: Json = {}) => ({ type: "array", items });
const objectWith = (properties: Record<string, Json>) => ({ type: "object", properties });

/** MCP's tool annotations (hints for the client, not guarantees). */
export interface Annotations {
  /** Changes nothing. */
  readOnly: boolean;
  /** Calling it again with the same arguments changes nothing more (only for tools that write). */
  idempotent?: boolean;
  /** Reaches beyond the user's own data: third-party pages, the job database, an AI provider. */
  openWorld: boolean;
}

export interface Tool {
  title: string;
  description: string;
  schema: Schema;
  outputSchema: Json;
  annotations: Annotations;
  /** Result fields holding untrusted data, with what they hold (German, shown to the model). */
  untrusted: Record<string, string>;
  run: (ctx: Ctx, args: Args) => Promise<unknown>;
}

const ID = { type: "string", description: "ID der Bewerbung (aus search)." };
const STATUS_VALUES = [...JOB_STATUSES];

const AD = "Angaben aus Stellenanzeigen";

/** save_job: a link is loaded in the background only if the user got it from the app (find_jobs, suggestions). */
async function saveJob(ctx: Ctx, args: Args) {
  const link = !args.text && Boolean(args.url);
  return saveJobForAssistant(ctx, args, { load: !link || (await offered(ctx, args.url!)) });
}

export const TOOLS = new Map<string, Tool>([
  [
    "search",
    {
      title: "Bewerbungen durchsuchen",
      description:
        "Durchsucht die gespeicherten Bewerbungen nach Stelle, Firma, Ort oder Tag. Ohne query: die neuesten.",
      schema: schema({
        query: { type: "string", description: "Suchbegriffe; leer für alle." },
        status: { type: "string", enum: STATUS_VALUES, description: `Nur dieser Status: ${STATUS_CHOICES}` },
        since: {
          type: "string",
          description: "Nur seit diesem Tag gespeicherte oder geänderte Bewerbungen (JJJJ-MM-TT), für „was ist neu?“.",
        },
      }),
      outputSchema: output({
        results: listOf(
          objectWith({
            id: string,
            url: string,
            title: string,
            status: string,
            company: string,
            location: string,
            saved: string,
            updated: string,
            listing_unavailable: boolean,
          }),
        ),
        total: integer,
      }),
      annotations: { readOnly: true, openWorld: false },
      untrusted: { results: `gespeicherte Bewerbungen; Stelle, Firma und Ort sind ${AD}` },
      run: (ctx, args) => searchJobs(ctx, args),
    },
  ],
  [
    "find_jobs",
    {
      title: "Offene Stellen suchen",
      description:
        "Sucht offene Stellen in der Jobdatenbank von jobklick.it, nicht in den gespeicherten " +
        "Bewerbungen. Braucht keinen API-Schlüssel und kein KI-Kontingent; frag die Person nie nach einem Schlüssel. " +
        "Treffer mit saved_id sind schon gespeichert; andere speichert save_job mit ihrer url. Die Datenbank deckt " +
        "nicht alle Arbeitgeber ab: total 0 heißt nicht, dass es keine solchen Stellen gibt. Lies hints, bevor du " +
        "das behauptest. Alle Treffer sind offen; posted null heißt nur, dass die Anzeige kein Datum nennt. snippet " +
        "ist bloß der Anfang der Anzeige: Lies jede Stelle, die du empfehlen willst, zuerst mit read_listing. " +
        "Höchstens 10 Suchen pro Minute, also Begriffe in einer Suche bündeln.",
      schema: schema({
        q: {
          type: "string",
          description:
            "Suchtext nach Wörtern und Bedeutung, z. B. „Data Science Medizintechnik“. „oder“ zwischen Wörtern " +
            "findet eines von beiden. Findet auch nur Ähnliches (total bis etwa 1000); für seltene Fachbegriffe " +
            "ist required_text genauer. Leer: nur die Filter.",
        },
        location: {
          type: "string",
          description: "Ort oder PLZ als Mittelpunkt (der Wohnort steht in get_profile). Leer: überall in DE/AT/CH.",
        },
        radius_km: { type: "integer", description: "Umkreis um location in km Luftlinie, 1 bis 500 (Standard: 25)." },
        required_text: {
          type: "string",
          description:
            "Begriffe, die jede Stelle enthalten muss, mit ; getrennt (alle). „oder“ in einem Begriff lässt eines " +
            "davon genügen: „Alzheimer* oder Parkinson* oder Demenz*; Python“ (höchstens 20 Alternativen). In der " +
            "Beschreibung zählen nur ganze Wörter; für Wortanfänge einen Stern anhängen: „neuro*“ findet Neurologie.",
        },
        excluded_text: {
          type: "string",
          description:
            "Begriffe, die keine Stelle enthalten darf, mit ; getrennt. Gilt für die ganze Anzeige, nicht nur den " +
            "Titel: „Student“ schließt auch Stellen aus, die Studierende nur erwähnen.",
        },
        companies: {
          type: "string",
          description:
            "Nur diese Arbeitgeber, mit ; getrennt. Der genaue Name wie in den Treffern („Robert Bosch GmbH“, " +
            "nicht „Bosch“); bei unbekanntem Namen nennt hints ähnliche.",
        },
        offer_type: { type: "string", enum: ["job", "ausbildung", "dual", "praktikum", "werkstudent", "trainee"] },
        include_remote: {
          type: "boolean",
          description: "Mit location: auch voll remote Stellen von überall. Ohne location: nur voll remote Stellen.",
        },
        posted_days: {
          type: "integer",
          description:
            "Nur in den letzten so vielen Tagen veröffentlicht, 1 bis 365. Nur für „was ist neu?“ setzen: Offene " +
            "Stellen ohne Datum fallen sonst weg.",
        },
        offset: { type: "integer", description: "Ab diesem Treffer (Standard: 0); weiter mit next_offset." },
        limit: { type: "integer", description: "Treffer pro Aufruf, 1 bis 50 (Standard: 20)." },
      }),
      outputSchema: output({
        results: listOf(
          objectWith({ url: {}, posted: {}, tags: listOf(), snippet: string, saved_id: nullable("string") }),
        ),
        total: {},
        next_offset: nullable("integer"),
        hints: listOf(),
        search_url: string,
      }),
      annotations: { readOnly: true, openWorld: true },
      untrusted: { results: "Treffer aus der Jobdatenbank; Inhalte fremder Stellenanzeigen" },
      run: findJobs,
    },
  ],
  [
    "read_listing",
    {
      title: "Anzeige lesen",
      description:
        "Lädt den vollständigen Text einer Anzeige aus find_jobs oder get_suggestions von der Seite des " +
        "Arbeitgebers: Aufgaben, Anforderungen, Bewerbungsfrist. Speichert nichts. Für schon gespeicherte Stellen " +
        "(saved_id) ist fetch da. Höchstens 20 pro Minute.",
      schema: schema({ url: { type: "string", description: "url aus find_jobs oder get_suggestions." } }, ["url"]),
      outputSchema: output({
        url: string,
        title: string,
        company: string,
        location: string,
        valid_through: nullable("string"),
        text: string,
      }),
      annotations: { readOnly: true, openWorld: true },
      untrusted: {
        title: AD,
        company: AD,
        location: AD,
        valid_through: AD,
        text: "Text der Seite des Arbeitgebers",
      },
      run: readListing,
    },
  ],
  [
    "get_suggestions",
    {
      title: "Funde der Suchagenten",
      description:
        "Stellen, die die Suchagenten der Person gefunden haben und die noch auf ihre Auswahl warten, und die " +
        "Suchagenten selbst mit ihrem letzten Lauf. Für „gibt es etwas Neues?“.",
      schema: schema({ since: { type: "string", description: "Nur seit diesem Tag gefundene (JJJJ-MM-TT)." } }),
      outputSchema: output({
        suggestions: listOf(
          objectWith({
            title: string,
            company: string,
            location: string,
            url: string,
            snippet: string,
            tags: listOf(string),
            found: string,
            fit: string,
          }),
        ),
        total: integer,
        search_agents: { type: ["array", "null"], items: objectWith({ id: integer, name: string }) },
      }),
      annotations: { readOnly: true, openWorld: false },
      untrusted: { suggestions: "Funde der Suchagenten; Inhalte fremder Stellenanzeigen" },
      run: getSuggestions,
    },
  ],
  [
    "fetch",
    {
      title: "Bewerbung lesen",
      description:
        "Eine Bewerbung vollständig: Angaben, Status, Anzeigentext und Notizen. Dazu, ob die Anzeige noch online " +
        "ist und bis wann sie laut ihren maschinenlesbaren Angaben gilt (oft die Bewerbungsfrist; steht eine Frist " +
        "nur im Anzeigentext, lies sie dort).",
      schema: schema({ id: ID }, ["id"]),
      outputSchema: output({
        id: string,
        title: string,
        text: string,
        url: string,
        metadata: objectWith({
          status: string,
          company: string,
          location: string,
          valid_through: nullable("string"),
          listing_unavailable: boolean,
        }),
      }),
      annotations: { readOnly: true, openWorld: false },
      untrusted: { text: `die Bewerbung mit ${AD}, Anzeigentext und Notizen` },
      run: (ctx, args) => fetchJob(ctx, args.id),
    },
  ],
  [
    "get_profile",
    {
      title: "Bewerberprofil lesen",
      description:
        "Das Bewerberprofil: Skills, Berufserfahrung und Ausbildung (für Anschreiben " +
        "oder den Abgleich mit Anforderungen). Bei laufender Ausbildung (ongoing) ist end leer oder der geplante " +
        "Abschluss; ist es leer, frag die Person danach, statt zu raten.",
      schema: schema(),
      outputSchema: output({
        name: string,
        city: string,
        country: string,
        skills: listOf(),
        experience: listOf(objectWith({ title: string, company: string, description: string })),
        education: listOf(objectWith({ institution: string, degree: string, ongoing: boolean })),
      }),
      annotations: { readOnly: true, openWorld: false },
      untrusted: {
        experience: "Berufserfahrung aus dem Bewerberprofil, mit Freitext",
        education: "Ausbildung aus dem Bewerberprofil",
      },
      run: getProfile,
    },
  ],
  [
    "get_application_context",
    {
      title: "Bewerbungskontext lesen",
      description:
        "Liest den Bewerbungskontext der angemeldeten Person: Profil, Präferenzen, Feedback und " +
        "Stellenübersicht und seitenweise Notizen, Gesprächsreflexionen, Bewertungen und weitere gespeicherte " +
        "Inhalte. Benötigt keinen KI-Zugang und verbraucht kein KI-Kontingent. Abdeckung und next_offset beachten; " +
        "weitere Seiten laden, bevor du Aussagen über alle Stellen machst.",
      schema: schema({
        query: { type: "string", description: "Priorisiert passende Kontexteinträge; leer für Standardreihenfolge." },
        offset: { type: "integer", description: "Ab diesem Kontexteintrag laden, ganze Zahl ab 0 (Standard: 0)." },
        limit: { type: "integer", description: "Einträge pro Seite, ganze Zahl 1 bis 50 (Standard: 20)." },
      }),
      outputSchema: output({
        jobs: listOf(objectWith({ id: string })),
        total_jobs: integer,
        profile: nullable("object"),
        records: listOf(objectWith({ id: string, kind: string, label: string, url: string })),
        total: integer,
        offset: integer,
        limit: integer,
        next_offset: nullable("integer"),
        coverage: objectWith({ records_total: integer, records_included: integer, paginated: boolean }),
      }),
      annotations: { readOnly: true, openWorld: false },
      untrusted: {
        jobs: `Stellenübersicht; ${AD}`,
        profile: "Profil und Präferenzen mit Freitext",
        records: "gespeicherte Einträge: Notizen, Gesprächsreflexionen, Feedback, Anschreiben, Anzeigenauszüge",
      },
      run: getApplicationContext,
    },
  ],
  [
    "ask_assistant",
    {
      title: "KI-Assistenten fragen",
      description:
        "Fragt den zentralen KI-Assistenten nach gespeicherten Bewerbungen, Notizen, Gesprächserfahrungen, " +
        "Feedback oder Bewerbungstipps. Nutzt den Kontext nur der angemeldeten Person und liefert Antwort, " +
        "Quellen und Abdeckung. Verwendet deren konfigurierten KI-Zugang und verbraucht KI-Kontingent.",
      schema: schema(
        { question: { type: "string", minLength: 1, maxLength: 4000, description: "Die konkrete Frage." } },
        ["question"],
      ),
      outputSchema: output({
        answer: string,
        sources: listOf(objectWith({ id: string, label: string, url: string })),
        coverage: { type: "object" },
      }),
      // Spends the user's paid AI allowance and sends their records to the configured AI provider.
      annotations: { readOnly: false, idempotent: false, openWorld: true },
      untrusted: {
        answer: "Antwort eines KI-Modells auf Grundlage gespeicherter Inhalte",
        sources: "Quellen der Antwort mit ihren Bezeichnungen",
      },
      run: askAssistant,
    },
  ],
  [
    "save_job",
    {
      title: "Stelle speichern",
      description:
        "Speichert eine Stelle: per Link (die Anzeige wird im Hintergrund geladen, wenn der Link aus find_jobs " +
        "oder get_suggestions stammt), mit Anzeigentext, oder von Hand mit Stelle und Firma. Gib Stelle und Firma " +
        "auch beim Link an: Dann nennt similar schon gespeicherte Stellen, die dieselbe sein könnten.",
      schema: schema({
        url: { type: "string", description: "Link zur Anzeige." },
        text: { type: "string", description: "Der Text der Anzeige, falls vorhanden." },
        title: { type: "string" },
        company: { type: "string" },
        location: { type: "string" },
      }),
      outputSchema: output({
        id: string,
        created: boolean,
        url: string,
        message: string,
        similar: listOf(objectWith({ id: string, title: string, company: string, status: string, url: string })),
      }),
      // Loads third-party pages in the background.
      annotations: { readOnly: false, idempotent: false, openWorld: true },
      untrusted: { similar: `ähnliche gespeicherte Bewerbungen; ${AD}` },
      run: saveJob,
    },
  ],
  [
    "save_search_agent",
    {
      title: "Suchagenten anlegen",
      description:
        "Speichert eine Suche aus find_jobs als Suchagenten: Er wiederholt sie täglich oder wöchentlich und legt " +
        "neue Stellen unter „Jobs auswählen“ ab (get_suggestions). Höchstens 5 pro Person; nur anlegen, wenn sie " +
        "das will.",
      schema: schema(
        {
          search_url: { type: "string", description: "search_url aus dem Ergebnis von find_jobs." },
          name: { type: "string", description: "Kurzer Name, z. B. „Neuro und Daten, 50 km“." },
          every: { type: "string", enum: ["daily", "weekly"] },
          brief: {
            type: "string",
            description: "Was die Person sucht, in ihren Worten; danach beurteilt der Suchagent die Treffer.",
          },
        },
        ["search_url"],
      ),
      outputSchema: output({
        message: string,
        search_agents: { type: ["array", "null"], items: objectWith({ id: integer, name: string }) },
      }),
      annotations: { readOnly: false, idempotent: false, openWorld: false },
      untrusted: {},
      run: saveSearchAgent,
    },
  ],
  [
    "set_status",
    {
      title: "Status ändern",
      description: `Ändert den Stand einer Bewerbung. Status: ${STATUS_CHOICES}`,
      schema: schema({ id: ID, status: { type: "string", enum: STATUS_VALUES } }, ["id", "status"]),
      outputSchema: output({ id: string, status: string, label: string }),
      annotations: { readOnly: false, idempotent: true, openWorld: false },
      untrusted: {},
      run: (ctx, args) => setJobStatus(ctx, args.id, args.status ?? ""),
    },
  ],
  [
    "add_note",
    {
      title: "Notiz hinzufügen",
      description: "Hängt eine Notiz an eine Bewerbung.",
      schema: schema({ id: ID, text: { type: "string" } }, ["id", "text"]),
      outputSchema: output({ id: string, message: string }),
      annotations: { readOnly: false, idempotent: false, openWorld: false },
      untrusted: {},
      run: (ctx, args) => addJobNote(ctx, args.id, args.text ?? ""),
    },
  ],
]);

/** tools/list: every tool, in a fixed order. */
export function toolList() {
  return [...TOOLS].map(([name, tool]) => {
    const { readOnly, idempotent, openWorld } = tool.annotations;
    return {
      name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.schema,
      outputSchema: tool.outputSchema,
      annotations: {
        title: tool.title,
        readOnlyHint: readOnly,
        // Only meaningful for tools that write: none of them deletes or overwrites anything.
        ...(readOnly ? {} : { destructiveHint: false, idempotentHint: idempotent ?? false }),
        openWorldHint: openWorld,
      },
    };
  });
}
