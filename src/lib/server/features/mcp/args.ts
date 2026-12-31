// Readers of the MCP tools' string arguments that the REST-side operations (features/api/tools.ts) don't need. Every
// argument arrives as a string; the old server's messages, verbatim. ToolError, the day argument and utcDay live in
// features/api/tools.ts.
import { ToolError } from "../api/tools.ts";

/** A tool's arguments: every value a string ("" for null). */
export type Args = Record<string, string>;

/** A page number or count: ASCII digits only, at most 10 of them, within the bounds. */
export function pageNumber(value: string, name: string, minimum: number, maximum: number | null = null): number {
  if (value.length > 10 || !/^[0-9]+$/.test(value)) throw new ToolError(`${name} muss eine ganze Zahl sein.`);
  const number = Number(value);
  if (number < minimum || (maximum !== null && number > maximum)) {
    const allowed = maximum !== null ? `${minimum} bis ${maximum}` : `mindestens ${minimum}`;
    throw new ToolError(`${name} muss ${allowed} sein.`);
  }
  return number;
}

/** A list argument: split at ";" and line breaks, blanks dropped. */
export const terms = (value: string) =>
  value
    .split(/[;\n]/)
    .map((term) => term.trim())
    .filter(Boolean);
