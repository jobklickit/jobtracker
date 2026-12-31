// Page actions: read the posted form, run a command, and turn a ValidationError into the form error format.
import { fail, isActionFailure, type ActionFailure } from "@sveltejs/kit";
import { NotFoundError, ValidationError, type FieldErrors } from "../errors.ts";
import { error } from "@sveltejs/kit";

/** What a failed action returns to its page: the messages, and the submitted values (passwords removed). */
export interface FormFailure {
  errors: FieldErrors;
  values: Record<string, string>;
}

/** The posted fields as a plain object. Repeated names become arrays; files are left out. */
export async function formFields(request: Request): Promise<Record<string, string | string[]>> {
  const data = await request.formData();
  const fields: Record<string, string | string[]> = {};
  for (const [name, value] of data) {
    if (typeof value !== "string") continue;
    const previous = fields[name];
    fields[name] = previous === undefined ? value : [...(Array.isArray(previous) ? previous : [previous]), value];
  }
  return fields;
}

function echo(fields: Record<string, string | string[]>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (/password/i.test(name) || typeof value !== "string") continue;
    values[name] = value;
  }
  return values;
}

/**
 * Runs `command` with the posted fields. A ValidationError answers 400 with `{errors, values}`, a NotFoundError
 * 404; anything else (redirects included) passes through.
 */
export async function act<T>(
  request: Request,
  command: (fields: Record<string, string | string[]>) => Promise<T>,
): Promise<T | ActionFailure<FormFailure>> {
  const fields = await formFields(request);
  try {
    return await command(fields);
  } catch (err) {
    if (err instanceof ValidationError) return fail(400, { errors: err.fields, values: echo(fields) });
    if (err instanceof NotFoundError) error(404, "Nicht gefunden");
    throw err;
  }
}

/** True when `act` answered with the form errors (narrows the result for the route). */
export function failed<T>(result: T | ActionFailure<FormFailure>): result is ActionFailure<FormFailure> {
  return isActionFailure(result);
}
