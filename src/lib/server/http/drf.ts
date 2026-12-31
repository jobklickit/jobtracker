// The public API's contract for input and output (recorded in
// tests/fixtures/public-api.json): its field validation with the German messages (LANGUAGE_CODE "de"), its error
// shape (`{field: [messages]}`, list items keyed by index, `non_field_errors`, `{detail}`), and its JSON and date
// rendering (Europe/Berlin offsets, microseconds when there are any). Only the field types the API uses.

/** DRF's messages in German, as the old app answered them. */
export const DRF = {
  required: "Dieses Feld ist zwingend erforderlich.",
  null: "Dieses Feld darf nicht null sein.",
  blank: "Dieses Feld darf nicht leer sein.",
  string: "Kein gültiger String.",
  url: "Gib eine gültige URL ein.",
  integer: "Eine gültige Ganzzahl ist erforderlich.",
  emptyList: "Diese Liste darf nicht leer sein.",
  datetime:
    "Datums- und Zeitangabe hat das falsche Format. Nutze stattdessen eines dieser Formate: " +
    "YYYY-MM-DDThh:mm[:ss[.uuuuuu]][+HH:MM|-HH:MM|Z].",
  date: "Datum hat das falsche Format. Nutze stattdessen eines dieser Formate: YYYY-MM-DD.",
  maxLength: (n: number) => `Stelle sicher, dass dieses Feld nicht mehr als ${n} Zeichen lang ist.`,
  minValue: (n: number) => `Stelle sicher, dass dieser Wert größer oder gleich ${n} ist.`,
  choice: (input: string) => `"${input}" ist keine gültige Option.`,
  notAList: (type: string) => `Erwarte eine Liste von Elementen, erhielt aber den Typ "${type}".`,
  maxItems: (n: number) => `Dieses Feld darf nicht mehr als ${n} Einträge enthalten.`,
  notADict: (type: string) => `Ungültige Daten. Dictionary erwartet, aber ${type} erhalten.`,
  notAuthenticated: "Anmeldedaten fehlen.",
  invalidToken: "Ungültiger Token.",
  noCredentials: "Ungültiger Token Header. Keine Zugangsdaten angegeben.",
  spaces: "Ungültiger Token Header. Zugangsdaten sollen keine Leerzeichen enthalten.",
  notAcceptable: "Kann die Accept Kopfzeile der Anfrage nicht erfüllen.",
  notFound: "Nicht gefunden.",
  methodNotAllowed: (method: string) => `Methode "${method}" nicht erlaubt.`,
  unsupportedMedia: (type: string) => `Nicht unterstützter Medientyp "${type}" in der Anfrage.`,
  // This one is not translated.
  csrf: "CSRF Failed: CSRF cookie not set.",
} as const;

/** Field errors: messages, or per key (a nested object, a list's index) more errors. */
export type Detail = string[] | { [key: string]: Detail };

/** A field that did not validate. */
export class FieldError extends Error {
  constructor(readonly detail: Detail) {
    super("invalid field");
  }
}

/** A finished answer other than 200 (a 400 with the serializer's errors, a 404, a 502 `{detail}`). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`api ${status}`);
  }

  static detail(status: number, detail: string): ApiError {
    return new ApiError(status, { detail });
  }
}

/** Python's `type(value).__name__` for a JSON value. */
export function pyType(value: unknown): string {
  if (value === null || value === undefined) return "NoneType";
  if (typeof value === "string") return "str";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  return Array.isArray(value) ? "list" : "dict";
}

/** Python's `str()` of a JSON scalar. */
function pyStr(value: unknown): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null) return "None";
  return String(value);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Python's str.isspace() characters (JavaScript's \s also has U+FEFF, Python's has U+001C–U+001F and U+0085).
const SPACE = "[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const STRIP = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
/** Python's `str.strip()`. */
export const pyStrip = (text: string) => text.replace(STRIP, "");
const length = (text: string) => [...text].length;

export interface Field<T = unknown> {
  /** Required unless it has a default or is optional. */
  optional?: boolean;
  default?: () => unknown;
  allowNull?: boolean;
  /** Validates a present, non-null value. Throws FieldError. */
  run(value: unknown): T;
}

/** A value of a field: null handling, then the field's own checks (DRF `run_validation`). */
function runField(field: Field, value: unknown): unknown {
  if (value === null) {
    if (field.allowNull) return null;
    throw new FieldError([DRF.null]);
  }
  return field.run(value);
}

/** CharField: numbers become text, whitespace is trimmed (unless `trim` is false), then the length is checked. */
export function char(
  options: { max?: number; blank?: boolean; trim?: boolean; default?: string; optional?: boolean } = {},
): Field<string> {
  const { max, blank = false, trim = true } = options;
  return {
    optional: options.optional,
    default: options.default === undefined ? undefined : () => options.default,
    run(value) {
      if (typeof value === "boolean" || (typeof value !== "string" && typeof value !== "number"))
        throw new FieldError([DRF.string]);
      let text = pyStr(value);
      if (text === "" || (trim && pyStrip(text) === "")) {
        if (!blank) throw new FieldError([DRF.blank]);
        return "";
      }
      if (trim) text = pyStrip(text);
      if (max !== undefined && length(text) > max) throw new FieldError([DRF.maxLength(max)]);
      return text;
    },
  };
}

// A valid URL: http(s) or ftp(s), a host name with a top-level domain, localhost or an IP address.
const HOST = String.raw`(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|(?:[a-z0-9\u00a1-\uffff](?:[a-z0-9\u00a1-\uffff-]{0,61}[a-z0-9\u00a1-\uffff])?\.)+(?:[a-z\u00a1-\uffff-]{2,63}|xn--[a-z0-9]{1,59})\.?)`;
const URL_PATTERN = new RegExp(
  String.raw`^(?:http|ftp)s?://(?:[^\s:@/]+(?::[^\s:@/]*)?@)?${HOST}(?::\d{1,5})?(?:[/?#][^\s]*)?$`,
  "iu",
);

/** URLField: a CharField that must hold a valid URL (URL_PATTERN); it reports a too long URL's other faults too. */
export function url(
  options: { max?: number; blank?: boolean; default?: string; optional?: boolean } = {},
): Field<string> {
  return {
    optional: options.optional,
    default: options.default === undefined ? undefined : () => options.default,
    run(value) {
      if (typeof value === "boolean" || (typeof value !== "string" && typeof value !== "number"))
        throw new FieldError([DRF.string]);
      const text = pyStrip(pyStr(value));
      if (text === "") {
        if (!options.blank) throw new FieldError([DRF.blank]);
        return "";
      }
      const errors: string[] = [];
      if (options.max !== undefined && length(text) > options.max) errors.push(DRF.maxLength(options.max));
      if (!URL_PATTERN.test(text) || length(text) > 2048) errors.push(DRF.url);
      if (errors.length) throw new FieldError(errors);
      return text;
    },
  };
}

/** ChoiceField: the value's text must name a choice; the choice itself is returned (`"-1"` → -1). */
export function choice<T extends string | number>(
  choices: readonly T[],
  options: { default?: T; optional?: boolean } = {},
): Field<T> {
  return {
    optional: options.optional,
    default: options.default === undefined ? undefined : () => options.default,
    run(value) {
      const key = pyStr(value);
      const found = choices.find((option) => String(option) === key);
      if (found === undefined) throw new FieldError([DRF.choice(key)]);
      return found;
    },
  };
}

/** IntegerField: integers, also as text ("7", "7.0"). */
export function integer(options: { min?: number; optional?: boolean } = {}): Field<number> {
  return {
    optional: options.optional,
    run(value) {
      const text = pyStr(value).replace(/\.0*\s*$/, "");
      if (typeof value === "boolean" || !/^\s*[+-]?\d+\s*$/.test(text)) throw new FieldError([DRF.integer]);
      const number = Number(text);
      if (options.min !== undefined && number < options.min) throw new FieldError([DRF.minValue(options.min)]);
      return number;
    },
  };
}

/** JSONField: any value. */
export function json(options: { default?: unknown; allowNull?: boolean; optional?: boolean } = {}): Field {
  return {
    optional: options.optional,
    allowNull: options.allowNull,
    default: "default" in options ? () => options.default : undefined,
    run: (value) => value,
  };
}

/** DateField: "YYYY-MM-DD", a real date. */
export function date(options: { allowNull?: boolean; optional?: boolean } = {}): Field<string> {
  return {
    optional: options.optional,
    allowNull: options.allowNull,
    run(value) {
      const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
      if (!match) throw new FieldError([DRF.date]);
      const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
      const day = new Date(Date.UTC(y, m - 1, d));
      if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d)
        throw new FieldError([DRF.date]);
      return value as string;
    },
  };
}

const DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6})\d*)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** DateTimeField: ISO 8601; without an offset the time is Europe/Berlin (TIME_ZONE). */
export function datetime(options: { optional?: boolean } = {}): Field<Date> {
  return {
    optional: options.optional,
    run(value) {
      const match = typeof value === "string" ? DATETIME.exec(value) : null;
      if (!match) throw new FieldError([DRF.datetime]);
      const [, y, mo, d, h, mi, s = "0", fraction = "0", zone] = match;
      const ms = Number(fraction.padEnd(3, "0").slice(0, 3));
      const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms);
      const parsed = new Date(utc);
      if (parsed.getUTCDate() !== Number(d) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59)
        throw new FieldError([DRF.datetime]);
      if (zone === "Z") return parsed;
      if (zone) {
        const sign = zone[0] === "-" ? -1 : 1;
        const digits = zone.slice(1).replace(":", "");
        const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || "0");
        return new Date(utc - sign * offset * 60_000);
      }
      return new Date(utc - berlinOffsetMinutes(parsed) * 60_000);
    },
  };
}

/** ListField: a JSON array whose items are each validated by `child`. */
export function list<T>(
  child: Field<T>,
  options: { max?: number; allowEmpty?: boolean; optional?: boolean; default?: () => unknown } = {},
): Field<T[]> {
  return {
    optional: options.optional,
    default: options.default,
    run(value) {
      if (!Array.isArray(value)) throw new FieldError([DRF.notAList(pyType(value))]);
      if (options.allowEmpty === false && value.length === 0) throw new FieldError([DRF.emptyList]);
      const errors: Record<string, Detail> = {};
      const out = value.map((item, index) => {
        try {
          return runField(child, item) as T;
        } catch (error) {
          if (!(error instanceof FieldError)) throw error;
          errors[String(index)] = error.detail;
          return undefined as T;
        }
      });
      if (Object.keys(errors).length) throw new FieldError(errors);
      if (options.max !== undefined && out.length > options.max) throw new FieldError([DRF.maxItems(options.max)]);
      return out;
    },
  };
}

export type Fields = Record<string, Field>;

/**
 * A serializer: every declared field in order; absent ones get their default, are skipped (optional, or `partial`)
 * or are an error; unknown keys are ignored. Returns the validated values or throws FieldError with the errors.
 */
export function validate(
  fields: Fields,
  data: unknown,
  { partial = false } = {},
): { values: Record<string, unknown>; present: Set<string> } {
  if (!isObject(data)) throw new FieldError({ non_field_errors: [DRF.notADict(pyType(data))] });
  const errors: Record<string, Detail> = {};
  const values: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!Object.hasOwn(data, name)) {
      if (partial) continue;
      if (field.default) values[name] = field.default();
      else if (!field.optional) errors[name] = [DRF.required];
      continue;
    }
    try {
      values[name] = runField(field, data[name]);
    } catch (error) {
      if (!(error instanceof FieldError)) throw error;
      errors[name] = error.detail;
    }
  }
  if (Object.keys(errors).length) throw new FieldError(errors);
  return { values, present: new Set(Object.keys(data)) };
}

/** A nested serializer as a field. */
export function object(fields: Fields, options: { optional?: boolean } = {}): Field<Record<string, unknown>> {
  return { optional: options.optional, run: (value) => validate(fields, value).values };
}

/** `many=True`: a list of nested objects, its own errors under `non_field_errors`. */
export function many(fields: Fields, options: { max: number; allowEmpty?: boolean }): Field<Record<string, unknown>[]> {
  const item = object(fields);
  return {
    run(value) {
      if (!Array.isArray(value)) throw new FieldError({ non_field_errors: [DRF.notAList(pyType(value))] });
      if (options.allowEmpty === false && value.length === 0)
        throw new FieldError({ non_field_errors: [DRF.emptyList] });
      if (value.length > options.max) throw new FieldError({ non_field_errors: [DRF.maxItems(options.max)] });
      return list(item).run(value);
    },
  };
}

// ---- Rendering ----

/** The Europe/Berlin offset at `at`, in minutes. */
function berlinOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Berlin",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)!.value);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** DRF's DateTimeField output: Berlin time with its offset; ".ffffff" only when there is a fraction. */
export function drfDateTime(at: Date | null): string | null {
  if (!at) return null;
  const offset = berlinOffsetMinutes(at);
  const local = new Date(at.getTime() + offset * 60_000);
  const iso = local.toISOString();
  const ms = local.getUTCMilliseconds();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const zone = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return `${iso.slice(0, 19)}${ms ? `.${String(ms).padStart(3, "0")}000` : ""}${zone}`;
}

/** A float Python would print with a fraction ("50.0", not "50"). */
export class PyFloat {
  constructor(readonly value: number) {}
}

/** A number that Python stored as a float, or null. */
export const pyFloat = (value: number | null) => (value === null ? null : new PyFloat(value));

/**
 * DRF's JSONRenderer: compact, non-ASCII as is, U+2028/U+2029 escaped; PyFloat values keep their ".0", bigints
 * are written as numbers.
 */
export function drfJson(value: unknown): string {
  const marker = `\u0000f${Math.random().toString(36).slice(2)}:`;
  let text = JSON.stringify(value, (_key, item: unknown) =>
    item instanceof PyFloat
      ? `${marker}${Number.isInteger(item.value) ? `${item.value}.0` : item.value}`
      : typeof item === "bigint"
        ? `${marker}${item}`
        : item,
  );
  if (text.includes("\\u0000f")) {
    const escaped = JSON.stringify(marker)
      .slice(1, -1)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`"${escaped}([^"]*)"`, "g"), "$1");
  }
  return text.replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

// ---- Parsing ----

/**
 * Python's json.loads error for `text` as DRF reports it ("JSON parse error - Expecting value: line 1 column 1
 * (char 0)"), or null when the text is valid JSON. Mirrors the json module's scanner for the usual faults.
 */
export function pyJsonError(text: string): string | null {
  const fail = (message: string, at: number): never => {
    const line = text.slice(0, at).split("\n").length;
    const column = at - (text.lastIndexOf("\n", at - 1) + 1) + 1;
    throw new SyntaxError(`${message}: line ${line} column ${column} (char ${at})`);
  };
  const ws = (at: number) => {
    while (at < text.length && " \t\n\r".includes(text[at]!)) at++;
    return at;
  };
  const string = (start: number): number => {
    // `start` is just after the opening quote.
    let at = start;
    for (;;) {
      if (at >= text.length) fail("Unterminated string starting at", start - 1);
      const c = text[at]!;
      if (c === '"') return at + 1;
      if (c === "\\") {
        const escape = text[at + 1];
        if (escape === undefined) fail("Unterminated string starting at", start - 1);
        if (escape === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) fail("Invalid \\uXXXX escape", at + 1);
          at += 6;
        } else if ('"\\/bfnrt'.includes(escape!)) at += 2;
        else fail("Invalid \\escape", at);
      } else if (c < " ") fail("Invalid control character at", at);
      else at++;
    }
  };
  const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/y;
  const value = (at: number): number => {
    const c = text[at];
    if (c === '"') return string(at + 1);
    if (c === "{") {
      at = ws(at + 1);
      if (text[at] === "}") return at + 1;
      for (;;) {
        if (text[at] !== '"') fail("Expecting property name enclosed in double quotes", at);
        at = ws(string(at + 1));
        if (text[at] !== ":") fail("Expecting ':' delimiter", at);
        at = ws(at + 1);
        at = ws(expect(at));
        if (text[at] === "}") return at + 1;
        if (text[at] !== ",") fail("Expecting ',' delimiter", at);
        at = ws(at + 1);
      }
    }
    if (c === "[") {
      at = ws(at + 1);
      if (text[at] === "]") return at + 1;
      for (;;) {
        at = ws(expect(at));
        if (text[at] === "]") return at + 1;
        if (text[at] !== ",") fail("Expecting ',' delimiter", at);
        at = ws(at + 1);
      }
    }
    for (const word of ["null", "true", "false"]) if (text.startsWith(word, at)) return at + word.length;
    NUMBER.lastIndex = at;
    if (NUMBER.test(text)) return NUMBER.lastIndex;
    return -1;
  };
  const expect = (at: number) => {
    const end = value(at);
    if (end < 0) fail("Expecting value", at);
    return end;
  };
  try {
    if (text.startsWith("﻿")) fail("Unexpected UTF-8 BOM (decode using utf-8-sig)", 0);
    const start = ws(0);
    const end = ws(expect(start));
    if (end !== text.length) fail("Extra data", end);
    return null;
  } catch (error) {
    if (error instanceof SyntaxError) return `JSON parse error - ${error.message}`;
    throw error;
  }
}
