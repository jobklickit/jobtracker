// One error shape (brief rule 10). Commands throw these; page actions turn them into the form error format, the
// public API and MCP into their own documented shapes.
import type { z } from "zod";

/** Field name → messages. `__all__` holds messages that belong to no single field. */
export type FieldErrors = Record<string, string[]>;

export class ValidationError extends Error {
  constructor(readonly fields: FieldErrors) {
    super(Object.values(fields).flat().join(" "));
    this.name = "ValidationError";
  }

  /** One message for one field (`__all__` for the whole form). */
  static of(field: string, message: string): ValidationError {
    return new ValidationError({ [field]: [message] });
  }
}

/** The object does not exist or belongs to someone else: the two are indistinguishable (brief rule 3). */
export class NotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "NotFoundError";
  }
}

/** Parses `input` with `schema`; a failure becomes a ValidationError keyed by the first path segment. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fields: FieldErrors = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "__all__";
    (fields[key] ??= []).push(issue.message);
  }
  throw new ValidationError(fields);
}
