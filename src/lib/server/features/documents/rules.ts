// The documents' pure rules:
// default subjects and skeletons per language,
// the "Aufbau" parts, length targets, paragraphs, selections and what a letter shows besides its body. No database.
import { KIND_LABELS } from "../../../copy/documents.ts";
import { LETTER_LANGUAGES, LETTER_PARTS } from "../../db/schema/documents.ts";

export type DocumentKind = "letter" | "formal" | "text";

/** code → [subject with "{title}", subject without a job title]. */
const SUBJECTS: Record<string, readonly [string, string]> = {
  de: ["Bewerbung als {title}", "Bewerbung"],
  en: ["Application for {title}", "Job application"],
  fr: ["Candidature au poste de {title}", "Candidature"],
  es: ["Solicitud para el puesto de {title}", "Solicitud de empleo"],
  it: ["Candidatura per il ruolo di {title}", "Candidatura"],
  nl: ["Sollicitatie naar de functie van {title}", "Sollicitatie"],
  pt: ["Candidatura à vaga de {title}", "Candidatura"],
  pl: ["Aplikacja na stanowisko {title}", "Aplikacja o pracę"],
  cs: ["Žádost o pozici {title}", "Žádost o zaměstnání"],
  sv: ["Ansökan till tjänsten som {title}", "Jobbansökan"],
  da: ["Ansøgning til stillingen som {title}", "Jobansøgning"],
  no: ["Søknad på stillingen som {title}", "Jobbsøknad"],
  fi: ["Hakemus tehtävään {title}", "Työhakemus"],
};

/** Python's str.strip(): whitespace including the Unicode spaces JavaScript's trim() also removes. */
const strip = (value: string) => value.trim();

/** A known language code, else "" (automatic). */
export function normalizeLanguage(language: unknown): string {
  const code = strip(String(language ?? "")).toLowerCase();
  return (LETTER_LANGUAGES as readonly string[]).includes(code) ? code : "";
}

/** "Bewerbung als <Titel>" in the letter's language; without a title the short form. */
export function defaultSubject(jobTitle: string | null | undefined, language = ""): string {
  const [template, empty] = SUBJECTS[normalizeLanguage(language)] ?? SUBJECTS.de!;
  const title = strip(String(jobTitle ?? ""));
  return title ? template.replace("{title}", title) : empty;
}

/** The default subject per language, "" (automatic) first. */
export function subjectsFor(jobTitle: string): Record<string, string> {
  return Object.fromEntries(["", ...LETTER_LANGUAGES].map((code) => [code, defaultSubject(jobTitle, code)]));
}

/** An exact generated subject stays automatic (stored as ""), including those of other languages. */
export function normalizeSubject(subject: string, jobTitle: string): string {
  const value = strip(subject).slice(0, 200);
  const defaults = new Set(Object.values(subjectsFor(jobTitle)).map((item) => item.slice(0, 200)));
  return defaults.has(value) ? "" : value;
}

const SKELETONS: Record<string, readonly [string, string, string]> = {
  de: [
    "Sehr geehrte Damen und Herren,",
    "[Beschreibe hier deine Motivation und passende Erfahrungen.]",
    "Mit freundlichen Grüßen",
  ],
  en: ["Dear Hiring Team,", "[Describe your motivation and relevant experience here.]", "Kind regards"],
  fr: ["Madame, Monsieur,", "[Présentez ici votre motivation et votre expérience pertinente.]", "Cordialement"],
  es: ["Estimado equipo de selección:", "[Describe aquí tu motivación y experiencia relevante.]", "Atentamente"],
  it: [
    "Gentile team di selezione,",
    "[Descrivi qui la tua motivazione e le esperienze pertinenti.]",
    "Cordiali saluti",
  ],
  nl: ["Geachte heer/mevrouw,", "[Beschrijf hier je motivatie en relevante ervaring.]", "Met vriendelijke groet"],
  pt: [
    "Prezada equipa de recrutamento,",
    "[Descreva aqui a sua motivação e experiência relevante.]",
    "Com os melhores cumprimentos",
  ],
  pl: ["Szanowni Państwo,", "[Opisz tutaj swoją motywację i odpowiednie doświadczenie.]", "Z poważaniem"],
  cs: ["Vážené dámy, vážení pánové,", "[Popište zde svou motivaci a relevantní zkušenosti.]", "S pozdravem"],
  sv: ["Hej rekryteringsteamet,", "[Beskriv din motivation och relevanta erfarenhet här.]", "Med vänliga hälsningar"],
  da: ["Kære rekrutteringsteam,", "[Beskriv din motivation og relevante erfaring her.]", "Med venlig hilsen"],
  no: ["Kjære rekrutteringsteam,", "[Beskriv motivasjonen din og relevant erfaring her.]", "Med vennlig hilsen"],
  fi: ["Hyvä rekrytointitiimi,", "[Kuvaile tässä motivaatiosi ja soveltuva kokemuksesi.]", "Ystävällisin terveisin"],
};

/**
 * Editable letter skeletons per language ("" = German): greeting, placeholder body, closing, name. No AI, no claims.
 * `body` false: a neutral formal letter with "…" as its body.
 */
export function startersFor(name = "", body = true): Record<string, string> {
  const templates = Object.fromEntries(
    Object.entries(SKELETONS).map(([code, [greeting, text, closing]]) => [
      code,
      `${greeting}\n\n${body ? text : "…"}\n\n${closing}` + (strip(name) ? `\n${strip(name)}` : ""),
    ]),
  );
  return { "": templates.de!, ...templates };
}

export { LETTER_PARTS };
export type LetterPart = (typeof LETTER_PARTS)[number];

/** The editor's "Aufbau" checklist: key → [label, what the part does (for the AI that writes it)]. */
export const PARTS: Record<LetterPart, readonly [string, string]> = {
  anrede: ["Anrede & Einstieg", "the salutation and an opening paragraph on why this role, without clichés"],
  motivation: ["Motivation", "why this company and this role interest the applicant"],
  qualifikation: ["Qualifikation", "the applicant's experience and skills that match the job's requirements"],
  passung: ["Mehrwert & Passung", "what the applicant would bring to this team"],
  schluss: ["Schluss", "a closing paragraph with availability and the wish for an interview, then the closing formula"],
};

/** The ticked parts in canonical order, unknown keys dropped. */
export function canonicalOutline(outline: readonly string[]): LetterPart[] {
  return LETTER_PARTS.filter((part) => outline.includes(part));
}

/** How many Aufbau parts the user ticked: "2 von 5 Abschnitten" ("Als Nächstes", the Weitermachen card). */
export function outlineProgress(outline: unknown): { done: number; total: number } {
  const ticked = Array.isArray(outline) ? (outline as unknown[]) : [];
  return { done: LETTER_PARTS.filter((part) => ticked.includes(part)).length, total: LETTER_PARTS.length };
}

/** The document's name: its subject, else the kind. */
export function displayTitle(document: { kind: string; title: string }): string {
  return document.title || KIND_LABELS[document.kind] || document.kind;
}

/** The subject of the mail, the PDF and the Word file. */
export function mailSubject(document: { kind: string; title: string; language: string }, jobTitle: string): string {
  if (document.kind === "text") return document.title || `Bewerbung als ${jobTitle}`;
  if (document.kind === "formal") return document.title;
  return document.title || defaultSubject(jobTitle, document.language);
}

/** "ca. 300 Wörter" in the writing notes; the editor reads the same pattern. */
export const WORDS_HINT = /(\d{2,4})\s*(?:Wörter|Worte|words)/i;
/** About one page, for the Motivationsschreiben without a target of its own. */
export const LETTER_WORDS = 300;

/** The length target: the document's own, else one the writing notes name (50..2000), else one page for a letter. */
export function wordTarget(document: { kind: string; wordTarget: number | null }, writingNotes: string): number | null {
  if (document.wordTarget) return document.wordTarget;
  const hint = WORDS_HINT.exec(writingNotes ?? "");
  if (hint && Number(hint[1]) >= 50 && Number(hint[1]) <= 2000) return Number(hint[1]);
  return document.kind === "letter" ? LETTER_WORDS : null;
}

// Python's str.isspace / strip work on Unicode whitespace; JavaScript's \s and trim() cover the same characters for
// the text a letter holds.
const PARAGRAPH_GAP = /\n[ \t\r]*\n/g;

/** [start, end) of each paragraph: blocks between blank lines, without their surrounding whitespace. */
export function paragraphSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let start = 0;
  const gaps = [...text.matchAll(PARAGRAPH_GAP), null];
  for (const gap of gaps) {
    const end = gap ? gap.index : text.length;
    const block = text.slice(start, end);
    if (block.trim()) {
      const lead = block.length - block.trimStart().length;
      spans.push([start + lead, start + block.trimEnd().length]);
    }
    if (gap) start = gap.index + gap[0].length;
  }
  return spans;
}

export type ParagraphMode = "shorter" | "concrete" | "tone" | "evidence" | "part";

export const PARAGRAPH_TASKS: Record<"shorter" | "concrete" | "tone", string> = {
  shorter: "Make paragraph [{index}] shorter: the same message in fewer words.",
  concrete:
    "Make paragraph [{index}] more concrete: back its statements with specific experience, results or " +
    "skills from the applicant's material.",
  tone:
    "Rewrite paragraph [{index}] in a noticeably different tone and rhythm, following the writing style " +
    "below; keep its content.",
};

export const isParagraphTask = (mode: string): mode is keyof typeof PARAGRAPH_TASKS =>
  Object.hasOwn(PARAGRAPH_TASKS, mode);

export interface Evidence {
  name: string;
  evidence: string;
  source: string;
}

/** The task line of an "edit one paragraph" request. */
export function paragraphTask(
  mode: ParagraphMode,
  spans: number,
  { index = 0, part = "anrede" as LetterPart, evidence = null as Evidence | null } = {},
): string {
  if (isParagraphTask(mode))
    return PARAGRAPH_TASKS[mode].replace("{index}", String(index)) + ` Answer with paragraph ${index}, insert false.`;
  if (mode === "evidence") {
    if (!spans) throw new Error("Zum Einbauen braucht es erst einen Text.");
    return (
      `Weave this evidence for the job requirement "${evidence!.name}" into the paragraph where it fits ` +
      `best (usually the one about qualifications): ${evidence!.evidence} (from: ${evidence!.source}). ` +
      "Answer with that paragraph's number, insert false, and change only what is needed."
    );
  }
  const [label, about] = PARTS[part];
  return (
    `The letter is missing its part "${label}": ${about}. Write it. If a placeholder paragraph for it ` +
    "exists (for example in square brackets), answer with that paragraph's number and insert false; " +
    `otherwise with the number before which it belongs (${spans} to append it at the end, but ` +
    "before the closing formula if there is one) and insert true."
  );
}

/** A refusal shown as it is. */
export class DocumentError extends Error {}

/**
 * The letter with the AI's paragraph put in: replacing paragraph `at` or inserted before it. For shorter/concrete/tone
 * the editor's `index` wins over the model's; an index outside the letter appends, except for evidence, which fails.
 */
export function spliceParagraph(
  text: string,
  mode: ParagraphMode,
  answer: { paragraph: number; insert: boolean; text: string },
  { index = 0 } = {},
): string {
  const spans = paragraphSpans(text);
  const fresh = answer.text;
  if (!fresh) throw new DocumentError("Die KI hat keinen Absatz zurückgegeben.");
  let at: number = answer.paragraph;
  let insert = Boolean(answer.insert);
  if (isParagraphTask(mode)) [at, insert] = [index, false];
  else if (mode === "evidence") insert = false;
  if (!Number.isInteger(at) || at < 0 || at > spans.length || (!insert && at === spans.length)) {
    if (mode === "evidence")
      throw new DocumentError("Die KI hat keinen passenden Absatz gefunden. Bitte erneut versuchen.");
    [at, insert] = [spans.length, true];
  }
  if (!insert) {
    const [start, end] = spans[at]!;
    return text.slice(0, start) + fresh + text.slice(end);
  }
  if (at < spans.length) {
    const start = spans[at]![0];
    return text.slice(0, start) + fresh + "\n\n" + text.slice(start);
  }
  return text.trim() ? `${text.trimEnd()}\n\n${fresh}` : fresh;
}

/**
 * A selection in `text`, given as UTF-16 offsets (a textarea's selectionStart/End, which JavaScript strings use too)
 * and the selected text, which must still match. Returns [start, end).
 */
export function readSelection(text: string, selection: { start: number; end: number; text: string }): [number, number] {
  const { start, end } = selection;
  if (!(0 <= start && start < end && end <= text.length))
    throw new DocumentError("Bitte markiere eine Passage zum Umschreiben.");
  const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
  // A cut through a surrogate pair is not a whole character (old: a UnicodeError on decoding).
  if (isLow(text.charCodeAt(start)) || (end < text.length && isLow(text.charCodeAt(end))))
    throw new DocumentError("Bitte markiere vollständige Zeichen zum Umschreiben.");
  const selected = text.slice(start, end);
  if (!selected.trim() || selection.text !== selected)
    throw new DocumentError("Die Markierung passt nicht mehr zum Text. Bitte markiere die Passage erneut.");
  return [start, end];
}

/** "PLZ Ort" or what of it exists. */
const joined = (separator: string, parts: (string | null | undefined)[]) => parts.filter(Boolean).join(separator);

/** "YYYY-MM-DD" as "12.10.2026". */
export function formatDay(day: string): string {
  const [year, month, date] = day.split("-");
  return `${date}.${month}.${year}`;
}

export interface Sender {
  name: string;
  street: string;
  postalCode: string;
  city: string;
  email: string;
  phone: string;
  letterFont: string;
}

/** The letter's parts besides layout, for the Typst template (letter.typ) and the Word file. */
export interface LetterData {
  sender: { name: string; lines: string[] };
  return_line: string;
  recipient: string[];
  date: string;
  font: string;
  subject: string;
  paragraphs: string[][];
}

/** What the letter shows besides its body: sender, recipient, date, subject; shared by the PDF and Word. */
export function letterData(
  text: string,
  job: { company: string; location: string },
  sender: Sender,
  contact: string,
  subject: string,
  today: string,
): LetterData {
  const cityLine = joined(" ", [sender.postalCode, sender.city]);
  return {
    sender: {
      name: sender.name,
      lines: [sender.street, cityLine, joined(", ", [sender.email, sender.phone])].filter(Boolean),
    },
    return_line: joined(", ", [sender.name, sender.street, cityLine]),
    recipient: [job.company || "Firma", contact ? `z. Hd. ${contact}` : "", job.location].filter(Boolean),
    date: joined(", ", [sender.city, formatDay(today)]),
    font: sender.letterFont,
    subject,
    // Blank lines separate paragraphs; single line breaks stay (salutation, closing and name).
    paragraphs: text
      .replaceAll("\r", "")
      .split(/\n\s*\n/)
      .filter((block) => block.trim())
      .map((block) => splitLines(block.trim())),
  };
}

/** Python's str.splitlines for the separators a letter can hold. */
function splitLines(value: string): string[] {
  // oxlint-disable-next-line no-control-regex -- Python's line boundaries include the file/group/record separators.
  return value.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
}

/** A contact as the letter addresses it: "Frau Eva Schmidt". */
export function contactLabel(contact: { salutation: string; name: string }): string {
  return joined(" ", [contact.salutation, contact.name]);
}

export const FOLLOW_UP_TITLE = "Nachfrage";

export interface MailDraft {
  key: "question" | "followup";
  label: string;
  subject: string;
  body: string;
}

/**
 * Ready-to-edit mails to the company ("Oder mit Vorlage"): fixed German templates, no AI. The contact is the
 * letter's, else the first with an address, else the first.
 */
export function mailDrafts(
  job: { title: string; company: string; applicationDate: string | null },
  name: string,
  people: { salutation: string; name: string; email: string }[],
): { to: string; drafts: MailDraft[] } {
  const contact = people.find((person) => person.email) ?? people[0];
  let greeting = "Sehr geehrte Damen und Herren,";
  if (contact && contact.salutation) {
    const surname = contact.name.split(/\s+/).filter(Boolean).at(-1) ?? "";
    greeting = contact.salutation === "Frau" ? `Sehr geehrte Frau ${surname},` : `Sehr geehrter Herr ${surname},`;
  } else if (contact) greeting = `Guten Tag ${contact.name},`;
  const role = job.title ? ` als ${job.title}` : "";
  const at = job.company ? ` bei ${job.company}` : "";
  const when = job.applicationDate ? `am ${formatDay(job.applicationDate)} ` : "";
  const closing = `Mit freundlichen Grüßen\n${name}`.trimEnd();
  return {
    to: contact?.email ?? "",
    drafts: [
      {
        key: "question",
        label: "Rückfrage zur Stelle",
        subject: `Rückfrage zur Stelle${role}`,
        body:
          `${greeting}\n\nich interessiere mich für die Stelle${role}${at} und habe dazu eine Frage:\n\n…\n\n` +
          `Vielen Dank im Voraus für Ihre Rückmeldung.\n\n${closing}`,
      },
      {
        key: "followup",
        label: "Nach dem Stand fragen",
        subject: `Nachfrage zu meiner Bewerbung${role}`,
        body:
          `${greeting}\n\n${when}habe ich mich auf die Stelle${role}${at} beworben. Da ich bisher noch keine ` +
          "Rückmeldung erhalten habe, möchte ich mich nach dem aktuellen Stand meiner Bewerbung erkundigen.\n\n" +
          "Ich bin weiterhin sehr an der Stelle interessiert und stehe für Rückfragen jederzeit gern zur Verfügung." +
          `\n\n${closing}`,
      },
    ],
  };
}

/** The applicant's name in prompts; the real one is put back afterwards and never sent. */
export const NAME = "[[NAME]]";

/** Replaces the name by the placeholder (nothing to hide without a name). */
export const hideName = (text: string, name: string) => (name ? text.replaceAll(name, NAME) : text);
/** Puts the name back. */
export const fillName = (text: string, name: string) => (name ? text.replaceAll(NAME, name) : text);
