// The document view's state: which document is open, the editor's unsaved
// fields, the autosave and the commands. Create during component init (it registers the effect that follows the
// page's data).
//
// Data flow (brief rule 6): the job page's load brings the documents (`jobDocuments`); the editor keeps local only
// what the user has not saved yet. An autosave answers the saved document, which counts until the load brings a
// newer one; a save that changes what other cards show (the Unterlagen list, "Als Nächstes") and every command
// re-run the load. While the user types, nothing from the load replaces the editor's fields.
//
// The open document is the URL's `?doc=` (`cv` = the Lebenslauf). Choosing a tab saves first, then replaces the
// URL, so the load follows; a failed save keeps the editor where it is.
import { tick, untrack } from "svelte";
import { goto, invalidate } from "$app/navigation";
import type { DocumentsData, JobDocument } from "../../server/features/documents/queries.ts";
import type { PageContact } from "../../server/features/jobs/page.ts";
import { formatDate } from "../../ui/dates.ts";
import { toast } from "../../ui/toast.svelte.ts";
import { documentAction, fileName, refusal, saveFile, type Fields } from "./actions.ts";

export const NOT_SAVED = "Nicht gespeichert. Bitte erneut versuchen.";
/** Debounce of the autosave after a change. */
export const AUTOSAVE_MS = 600;

/** What the editor holds for the open document, plus the profile-wide writing settings. */
export interface EditorState {
  text: string;
  title: string;
  language: string;
  /** A contact id, "" for none. */
  contact: string;
  outline: string[];
  wordTarget: number | null;
  style: string;
  notes: string;
  font: string;
}

/** A command's own fields (mode, paragraph, kind, copy_of, …). */
export type Extras = Record<string, string | number>;

/** A sent command, kept until it is answered so "Erneut versuchen" sends it again unchanged. */
export type Request = Fields & { op: string };

/** Commands that may cost AI quota or create: they carry a `request_id`, and a retry repeats it. */
const PAID = ["create", "generate", "rewrite", "paragraph"];
/** A retry is the same request only with the same choices (a failed "Kürzer" must not come back as "Konkreter"). */
const SAME = ["mode", "paragraph", "part", "evidence", "kind", "starter", "copy_of", "template"];

export interface EditorSource {
  jobId: number;
  data: DocumentsData;
  contacts: PageContact[];
  company: string;
}

/** The posted fields of an editor state (the schemas' names). */
export function editorFields(state: EditorState): Fields {
  return {
    text: state.text,
    title: state.title,
    language: state.language,
    contact: state.contact,
    outline: state.outline.join(","),
    word_target: state.wordTarget === null ? "" : String(state.wordTarget),
    writing_style: state.style,
    writing_notes: state.notes,
    letter_font: state.font,
  };
}

const stringify = (extras: Extras): Fields =>
  Object.fromEntries(Object.entries(extras).map(([name, value]) => [name, String(value)]));

export class DocumentEditor {
  #source: () => EditorSource;

  /** The open document; null with none (or while the Lebenslauf is open and nothing else exists). */
  selected = $state<number | null>(null);
  /** The Lebenslauf tab (`?doc=cv`). */
  cvOpen = $state(false);
  text = $state("");
  title = $state("");
  language = $state("");
  contact = $state("");
  outline = $state<string[]>([]);
  wordTarget = $state<number | null>(null);
  style = $state("");
  notes = $state("");
  font = $state("");
  /** The paragraph the caret is in ("Markierten Absatz n"). */
  caret = $state<number | null>(null);
  /** The fields as the server has them (JSON of `state()`). */
  acknowledged = $state("");
  autosaving = $state(false);
  /** A command or download is running ("Wird verarbeitet …"). */
  pending = $state(false);
  error = $state("");
  /** Unanswered paid requests by document id ("create" for creations), kept in sessionStorage. */
  retry = $state<Record<string, Request>>({});
  /** Autosave answers, by document: newer than the load's copy until the load catches up. */
  #saved = $state.raw<Record<number, JobDocument>>({});

  #loaded: number | null = null;
  #shown: JobDocument | null = null;
  #shownWriting: DocumentsData["writing"] | null = null;
  #seen: { selected: number | null; cvOpen: boolean };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #flight: Promise<boolean> | null = null;
  #live = true;

  documents = $derived.by(() =>
    this.#source().data.documents.map((document) => {
      const own = this.#saved[document.id];
      return own && own.updatedAt.getTime() > document.updatedAt.getTime() ? own : document;
    }),
  );
  current = $derived(this.documents.find((document) => document.id === this.selected) ?? null);
  dirty = $derived(this.selected !== null && JSON.stringify(this.state()) !== this.acknowledged);
  aiReady = $derived.by(() => this.#source().data.canGenerate || Boolean(this.retry[String(this.selected)]));

  constructor(source: () => EditorSource) {
    this.#source = source;
    const data = source().data;
    this.#seen = { selected: data.selected, cvOpen: data.cvOpen };
    this.selected = data.selected;
    this.cvOpen = data.cvOpen;
    this.#takeWriting(data.writing);
    this.#load(this.current);
    try {
      const stored = JSON.parse(sessionStorage.getItem(this.#storageKey) || "{}");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) this.retry = stored;
    } catch {
      // No storage (private mode): retries live as long as the page.
    }
    // Follow the page's data: a navigation the editor did not start, a newer copy of the open document, a contact
    // removed elsewhere. Never while saving or running a command; never over unsaved typing.
    $effect.pre(() => {
      const { data: next, contacts } = this.#source();
      void [next.selected, next.cvOpen, next.writing, this.current, this.autosaving, this.pending, contacts];
      untrack(() => this.#follow());
    });
  }

  get #storageKey() {
    return `document-requests:${this.#source().jobId}`;
  }

  state(): EditorState {
    return {
      text: this.text,
      title: this.title,
      language: this.language,
      contact: this.contact,
      outline: this.outline,
      wordTarget: this.wordTarget,
      style: this.style,
      notes: this.notes,
      font: this.font,
    };
  }

  #takeWriting(writing: DocumentsData["writing"]) {
    this.style = writing.style;
    this.notes = writing.notes;
    this.font = writing.font;
    this.#shownWriting = writing;
  }

  #load(document: JobDocument | null) {
    this.#loaded = document?.id ?? null;
    this.#shown = document;
    this.text = document?.text ?? "";
    this.title = document?.mailSubject ?? "";
    this.language = document?.language ?? "";
    this.contact = document?.contact ? String(document.contact) : "";
    this.outline = document?.outline ?? [];
    this.wordTarget = document?.wordTarget ?? null;
    this.caret = null;
    this.acknowledged = JSON.stringify(this.state());
  }

  #follow() {
    const { data, contacts } = this.#source();
    if (data.selected !== this.#seen.selected || data.cvOpen !== this.#seen.cvOpen) {
      this.#seen = { selected: data.selected, cvOpen: data.cvOpen };
      if (data.selected !== this.selected || data.cvOpen !== this.cvOpen)
        void this.#switchTo(data.cvOpen ? "cv" : data.selected, false);
    }
    if (this.autosaving || this.pending) return;
    if (data.writing !== this.#shownWriting && !this.dirty) {
      this.#takeWriting(data.writing);
      this.acknowledged = JSON.stringify(this.state());
    }
    const document = this.current;
    if ((document?.id ?? null) !== this.#loaded || (document !== this.#shown && !this.dirty)) this.#load(document);
    // The chosen contact was removed (side card or the settings' "Kontakte verwalten"): no recipient, saved.
    if (this.contact && !contacts.some((person) => String(person.id) === this.contact)) {
      this.contact = "";
      this.changed();
    }
  }

  /** Any edit: schedule the autosave. */
  changed() {
    this.error = "";
    clearTimeout(this.#timer);
    if (this.dirty && !this.pending) this.#timer = setTimeout(() => void this.flush(), AUTOSAVE_MS);
  }

  /** Saves what is unsaved, after the save in flight; true once nothing is left unsaved. */
  async flush(): Promise<boolean> {
    clearTimeout(this.#timer);
    if (this.#flight) return (await this.#flight) && this.#live ? this.flush() : false;
    const id = this.selected;
    if (!this.dirty || id === null) return true;
    const submitted = this.state();
    const before = this.current;
    this.autosaving = true;
    this.error = "";
    this.#flight = (async () => {
      const result = await documentAction(this.#source().jobId, "save", { id: String(id), ...editorFields(submitted) });
      if (!this.#live) return false;
      if (result.type !== "success") {
        this.error = refusal(result, NOT_SAVED);
        return false;
      }
      const { document, full } = result.data as { document: JobDocument; full: boolean };
      this.#saved = { ...this.#saved, [id]: document };
      if (this.selected === id) {
        this.#shown = document;
        this.acknowledged = JSON.stringify(submitted);
      }
      // What other cards show changed (Unterlagen, Als Nächstes): the load runs again.
      if (
        full ||
        !before ||
        before.label !== document.label ||
        before.outline.join() !== document.outline.join() ||
        !before.text.trim() !== !document.text.trim() ||
        formatDate(before.updatedAt) !== formatDate(document.updatedAt)
      )
        void invalidate(`job:${this.#source().jobId}`);
      return true;
    })().finally(() => {
      this.autosaving = false;
      this.#flight = null;
    });
    const ok = await this.#flight;
    return ok && this.#live && this.dirty ? this.flush() : ok;
  }

  /** Replaces the URL's `?doc=` (no history entry); the page's load follows. */
  async #navigate(doc: string | null) {
    const url = new URL(window.location.href);
    if (doc) url.searchParams.set("doc", doc);
    else url.searchParams.delete("doc");
    url.hash = "kommunikation";
    await goto(url, { replace: true, reset: false, invalidate: [`job:${this.#source().jobId}`] });
  }

  async #switchTo(target: number | "cv" | null, navigate: boolean): Promise<boolean> {
    if (this.pending || !(await this.flush()) || this.pending) return false;
    this.cvOpen = target === "cv";
    if (target !== "cv") this.selected = target;
    if (navigate) await this.#navigate(target === null ? null : String(target));
    return true;
  }

  /** A document tab (or a same-page `?doc=` link): saves first; a failed save keeps the editor where it is. */
  choose(id: number): Promise<boolean> {
    return this.#switchTo(id, true);
  }

  openCv(): Promise<boolean> {
    return this.#switchTo("cv", true);
  }

  #remember(retry: Record<string, Request>) {
    this.retry = retry;
    try {
      sessionStorage.setItem(this.#storageKey, JSON.stringify(retry));
    } catch {
      // See the constructor.
    }
  }

  #forget(key: string) {
    if (!(key in this.retry)) return;
    const { [key]: _done, ...rest } = this.retry;
    this.#remember(rest);
  }

  /**
   * create, delete, restore, saveTemplate, deleteTemplate, generate, rewrite, paragraph. Saves first; a paid
   * request keeps its body (and `request_id`) until answered, so "Erneut versuchen" cannot charge twice. Text typed
   * while the AI runs is kept: the AI's answer then counts as saved and the newer draft is saved over it.
   */
  async command(op: string, extras: Extras = {}): Promise<boolean> {
    if (this.pending || !(await this.flush()) || this.pending) return false;
    const key = op === "create" ? "create" : String(this.selected);
    const previous = this.retry[key];
    const same =
      previous?.op === op &&
      (!Object.keys(extras).length ||
        SAME.every((name) => previous[name] === (name in extras ? String(extras[name]) : undefined)));
    const body: Request = same
      ? previous
      : {
          op,
          ...(op === "create" ? {} : { id: String(this.selected), ...editorFields(this.state()) }),
          ...stringify(extras),
          ...(PAID.includes(op) ? { request_id: crypto.randomUUID() } : {}),
        };
    if (body.request_id) this.#remember({ ...this.retry, [key]: body });
    const live = this.state();
    this.pending = true;
    this.error = "";
    try {
      const { op: _op, ...fields } = body;
      const result = await documentAction(this.#source().jobId, op, fields);
      if (!this.#live) return false;
      if (result.type !== "success") {
        this.error = refusal(result, NOT_SAVED);
        // The server answered a paragraph request: a new click sends a new one instead of "Erneut versuchen".
        if (result.type === "failure" && op === "paragraph") this.#forget(key);
        // The draft changed since the stored request was sent: the next click sends the current text.
        const errors = result.type === "failure" ? (result.data as { errors?: object } | undefined)?.errors : undefined;
        if (errors && "draft_conflict" in errors) this.#forget(key);
        return false;
      }
      this.#forget(key);
      const outcome = result.data as { selected?: number | null; notice?: string };
      if (op === "create" || op === "delete") {
        await this.#navigate(outcome.selected ? String(outcome.selected) : null);
        this.selected = outcome.selected ?? this.#source().data.selected;
        this.cvOpen = false;
        this.#seen = { selected: this.#source().data.selected, cvOpen: this.#source().data.cvOpen };
      } else {
        await invalidate(`job:${this.#source().jobId}`);
        const saved = this.current;
        if (saved) {
          const now = this.state();
          const keptTyping =
            JSON.stringify(now) !== JSON.stringify(live) ||
            (body === previous &&
              (body.text !== now.text ||
                body.title !== now.title ||
                body.language !== now.language ||
                body.contact !== now.contact));
          if (!keptTyping) this.#load(saved);
          else {
            // The AI's text is saved; what the user typed meanwhile is newer and gets saved over it.
            this.#loaded = saved.id;
            this.#shown = saved;
            this.acknowledged = JSON.stringify({
              ...live,
              text: saved.text,
              title: saved.mailSubject,
              language: saved.language,
              contact: saved.contact ? String(saved.contact) : "",
              wordTarget: saved.wordTarget,
            });
          }
        }
      }
      if (outcome.notice) toast(outcome.notice);
      return true;
    } finally {
      this.pending = false;
      if (this.#live && this.dirty && !this.error) void this.flush();
    }
  }

  /** The Sprache row: the subject follows the language while it is still the automatic one. */
  pickLanguage(value: string) {
    const subjects = this.#source().data.subjects;
    if (this.title === (subjects[this.language] || subjects[""])) this.title = subjects[value] || subjects[""] || "";
    this.language = value;
    this.changed();
  }

  /** "PDF herunterladen" / "Als Word herunterladen": the saved document as a file. */
  async download(format: "pdf" | "docx") {
    if (this.pending || !(await this.flush()) || !this.current) return;
    const { jobId, company } = this.#source();
    const document = this.current;
    this.pending = true;
    this.error = "";
    try {
      const ok = await saveFile(
        `/jobs/${jobId}/documents/${document.id}/${format}`,
        fileName(document.kind, company, format),
      );
      if (!ok && this.#live)
        this.error =
          format === "pdf" ? "Das PDF konnte nicht erstellt werden." : "Die Word-Datei konnte nicht erstellt werden.";
    } finally {
      this.pending = false;
    }
  }

  /** After a command the editor takes the focus, unless the user put it elsewhere. */
  async focus(editor: HTMLElement | undefined) {
    await tick();
    if (this.selected && document.activeElement === document.body) editor?.focus({ preventScroll: true });
  }

  destroy() {
    this.#live = false;
    clearTimeout(this.#timer);
  }
}
