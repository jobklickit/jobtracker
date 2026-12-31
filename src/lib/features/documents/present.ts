// What the document editor derives from its text and settings:
// paragraphs, word counts and targets, which evidence the
// letter still lacks, the mail link and the version preview. Pure functions; the server's rules are the same
// (features/documents/rules.ts), so what the editor shows is what the AI is asked for.
import type { Evidence } from "../../server/features/documents/rules.ts";

export interface Block {
  start: number;
  end: number;
  text: string;
}

/** Paragraphs are blocks between blank lines, without their surrounding whitespace (server paragraphSpans). */
export function paragraphs(value: string): Block[] {
  const out: Block[] = [];
  const gaps = /\n[ \t\r]*\n/g;
  let start = 0;
  const push = (end: number) => {
    const block = value.slice(start, end);
    if (!block.trim()) return;
    const lead = block.length - block.trimStart().length;
    out.push({ start: start + lead, end: start + block.trimEnd().length, text: block.trim() });
  };
  for (let gap = gaps.exec(value); gap; gap = gaps.exec(value)) {
    push(gap.index);
    start = gap.index + gap[0].length;
  }
  push(value.length);
  return out;
}

/** The paragraph the caret at `at` is in, or null between paragraphs. */
export function paragraphAt(blocks: readonly Block[], at: number): number | null {
  const index = blocks.findIndex((block) => block.start <= at && at <= block.end);
  return index < 0 ? null : index;
}

export const countWords = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0);

/**
 * "ca. 300 Wörter": the document's own target, else a length the writing notes name (50–2000), else one page for
 * the Motivationsschreiben; 0 = no target (server wordTarget).
 */
export function wordTarget(own: number | null, notes: string, kind: string, defaultWords: number): number {
  const hinted = Number(/(\d{2,4})\s*(?:Wörter|Worte|words)/i.exec(notes)?.[1]) || 0;
  return own || (hinted >= 50 && hinted <= 2000 ? hinted : 0) || (kind === "letter" ? defaultWords : 0);
}

/** The "Länge" field: a whole number within 50–2000, else no target of its own. */
export function ownTarget(value: string): number | null {
  const number = Math.round(Number(value));
  return value && number >= 50 && number <= 2000 ? number : null;
}

const FILLERS = ["oder", "sowie", "kenntnisse", "erfahrung"];

/** A requirement counts as mentioned when one of its longer words is in the text already. */
export function mentioned(item: Pick<Evidence, "name">, text: string): boolean {
  const lower = text.toLowerCase();
  return item.name
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.]+/u)
    .filter((word) => word.length >= 4 && !FILLERS.includes(word))
    .some((word) => lower.includes(word));
}

/** "Als E-Mail öffnen": the contact's address, the subject and the text. */
export function mailto(to: string, subject: string, body: string): string {
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** One line of an earlier version in the version menu. */
export const preview = (value: string): string => (value.length > 90 ? `${value.slice(0, 89)}…` : value);

/** "31.10.2026": the letterhead's date from the server's "YYYY-MM-DD". */
export const letterDate = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
