// JSON as the old MCP server wrote it (Python's json.dumps with its default separators ", " and ": "): the text a tool
// result carries and the assistant's prompt. Timestamps as Python's isoformat() of a UTC datetime.

/** Python's `json.dumps(value, ensure_ascii=ascii)`: `{"a": 1, "b": [1, 2]}`. Keys keep their insertion order. */
export function pyDumps(value: unknown, { ascii = false } = {}): string {
  const text = (item: string) => {
    const quoted = JSON.stringify(item);
    // JSON.stringify leaves non-ASCII as it is, like ensure_ascii=False; ensure_ascii=True writes \uXXXX (UTF-16).
    return ascii ? quoted.replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) : quoted;
  };
  const dump = (item: unknown): string => {
    if (item === null || item === undefined) return "null";
    if (typeof item === "string") return text(item);
    if (typeof item === "number") return Number.isFinite(item) ? String(item) : "null";
    if (typeof item === "boolean") return item ? "true" : "false";
    if (item instanceof Date) return text(pyIso(item));
    if (Array.isArray(item)) return `[${item.map(dump).join(", ")}]`;
    return `{${Object.entries(item as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${text(k)}: ${dump(v)}`)
      .join(", ")}}`;
  };
  return dump(value);
}

/** Python's `datetime.isoformat()` of an aware UTC datetime: `2026-11-01T12:00:00+00:00` (microseconds if any). */
export function pyIso(at: Date): string {
  const iso = at.toISOString();
  const ms = at.getUTCMilliseconds();
  return `${iso.slice(0, 19)}${ms ? `.${String(ms * 1000).padStart(6, "0")}` : ""}+00:00`;
}

/** `pyIso` of a nullable timestamp. */
export const pyIsoOrNull = (at: Date | null | undefined): string | null => (at ? pyIso(at) : null);
