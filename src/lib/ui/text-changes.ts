/** Compare captured paragraphs, ignoring Unicode composition and spacing noise. */
export function normalizedText(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function lines(text: string) {
  return text
    .split(/\r?\n+/)
    .map(normalizedText)
    .filter(Boolean);
}

function difference(source: string[], other: string[]) {
  const available = new Map<string, number>();
  for (const line of other) available.set(line, (available.get(line) ?? 0) + 1);
  return source.filter((line) => {
    const count = available.get(line) ?? 0;
    if (!count) return true;
    available.set(line, count - 1);
    return false;
  });
}

/** Linear in the captured text size, including a listing pasted as a single long line. */
export function textChanges(before: string, after: string) {
  const previous = lines(before);
  const current = lines(after);
  if (normalizedText(before) === normalizedText(after)) return { removed: [], added: [], reordered: false };
  const removed = difference(previous, current);
  const added = difference(current, previous);
  return { removed, added, reordered: !removed.length && !added.length };
}
