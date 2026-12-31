// A note's #tags and its link live in its title and text: read
// from there for the Notizen cards, the filters and the search. The edit sheet shows the tags in a "Tags" field;
// saving writes that field back into the text: new tags are appended as #words, removed ones are taken out of title
// and text.

/** "#Wort" at the start or after whitespace (so "https://x.de/a#teil" and "C#" are no tags): letters, digits, - and _. */
export const TAG = /(^|\s)#([\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?)/gu;
const WORD = /^[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?$/u;
/** A URL in a note (same rule as the server's kind "link"). */
const URL_PATTERN = /https?:\/\/[^\s<>"']+/;

/** The tags of a title and text, first spelling wins, case-insensitive. */
export function tagsOf(...values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of values)
    for (const match of value.matchAll(TAG)) {
      const word = match[2]!;
      if (!seen.has(word.toLowerCase())) seen.set(word.toLowerCase(), word);
    }
  return [...seen.values()];
}

/** The first URL in `value`, without trailing punctuation; null without one. */
export function firstLink(value: string): string | null {
  const match = value.match(URL_PATTERN);
  return match ? match[0].replace(/[.,;:!?)]+$/, "") : null;
}

/** "#Messe #Gehalt" for the Tags field. */
export const tagText = (tags: string[]) => tags.map((tag) => `#${tag}`).join(" ");

/** The words typed into the Tags field ("#Messe #Gehalt", "Messe, Gehalt"); anything that can't be a tag is left out. */
export function parseTags(value: string): string[] {
  const seen = new Map<string, string>();
  for (const part of value.split(/[\s,;]+/)) {
    const word = part.replace(/^#+/, "");
    if (WORD.test(word) && !seen.has(word.toLowerCase())) seen.set(word.toLowerCase(), word);
  }
  return [...seen.values()];
}

/** Takes the #tags in `removed` (lower case) out of `value`; a line that held only those tags goes. */
function strip(value: string, removed: Set<string>): string {
  if (!removed.size) return value;
  return value
    .split("\n")
    .flatMap((line) => {
      let hit = false;
      const stripped = line.replace(TAG, (match, before: string, word: string) => {
        if (!removed.has(word.toLowerCase())) return match;
        hit = true;
        return before;
      });
      if (!hit) return [line];
      const tidy = stripped.replace(/[ \t]{2,}/g, " ").trimEnd();
      return tidy.trim() ? [tidy.replace(/^[ \t]+/, line.match(/^[ \t]*/)?.[0] ?? "")] : [];
    })
    .join("\n");
}

/** Title and text after the Tags field changed from `before` (the tags when editing started) to `typed`. */
export function applyTags(
  title: string,
  text: string,
  before: string[],
  typed: string,
): { title: string; text: string } {
  const wanted = parseTags(typed);
  const keep = new Set(wanted.map((tag) => tag.toLowerCase()));
  const removed = new Set(before.map((tag) => tag.toLowerCase()).filter((tag) => !keep.has(tag)));
  const nextTitle = strip(title, removed);
  let nextText = strip(text, removed);
  const present = new Set(tagsOf(nextTitle, nextText).map((tag) => tag.toLowerCase()));
  const added = wanted.filter((tag) => !present.has(tag.toLowerCase()));
  if (added.length) {
    const trimmed = nextText.trimEnd();
    nextText = `${trimmed}${trimmed ? " " : ""}${tagText(added)}`;
  }
  return { title: nextTitle, text: nextText };
}

/**
 * `value` for display, without its own `tags` (they show as chips): a line of only tags goes, blank lines stay, other
 * #words (not tags of this note) stay.
 */
export function untag(value: string, tags: string[]): string {
  const own = new Set(tags.map((tag) => tag.toLowerCase()));
  return value
    .split("\n")
    .flatMap((line) => {
      const stripped = line
        .replace(TAG, (match, before: string, word: string) => (own.has(word.toLowerCase()) ? before : match))
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      return stripped || !line.trim() ? [stripped] : [];
    })
    .join("\n");
}

/** What a Notizen card shows besides the stored fields: its tags (chips) and its first link. */
export interface Tagged {
  tags: string[];
  link: string | null;
}

export function tagged<N extends { title: string; text: string }>(note: N): N & Tagged {
  return { ...note, tags: tagsOf(note.title, note.text), link: firstLink(`${note.title}\n${note.text}`) };
}
