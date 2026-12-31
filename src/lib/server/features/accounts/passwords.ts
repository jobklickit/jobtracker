import { pbkdf2 as pbkdf2Callback, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { hash, verify } from "@node-rs/argon2";
// Inlined into the server bundle as a base64 data URL, so the list ships with the build (no file next to it).
import commonPasswordsGz from "./data/common-passwords.txt.gz?inline";

// Passwords are hashed with Argon2id by a maintained library (@node-rs/argon2), with OWASP's recommended parameters,
// stored as the standard PHC string. Nothing here implements a hash: the only hand-written part verifies the
// older format (`pbkdf2_sha256$<iterations>$<salt>$<base64 hash>`) with Node's PBKDF2, so older
// accounts can sign in; a successful login re-hashes them to Argon2id.
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const CURRENT_PREFIX = `$argon2id$v=19$m=${ARGON2.memoryCost},t=${ARGON2.timeCost},p=${ARGON2.parallelism}$`;

function pbkdf2(password: string, salt: string, iterations: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    pbkdf2Callback(password, salt, iterations, 32, "sha256", (error, key) => (error ? reject(error) : resolve(key))),
  );
}

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2);
}

/** True when `password` matches `stored` (Argon2 or pbkdf2_sha256). Unknown formats never match. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (stored.startsWith("$argon2")) {
    try {
      return await verify(stored, password);
    } catch {
      return false;
    }
  }
  const parts = stored.split("$");
  if (parts[0] === "pbkdf2_sha256" && parts.length === 4) {
    const [, iterations, salt, expected] = parts as [string, string, string, string];
    const count = Number(iterations);
    if (!Number.isInteger(count) || count < 1) return false;
    const key = await pbkdf2(password, salt, count);
    const wanted = Buffer.from(expected, "base64");
    return key.length === wanted.length && timingSafeEqual(key, wanted);
  }
  return false;
}

/** An older scheme or weaker parameters: re-hash after the next successful login. */
export function needsRehash(stored: string): boolean {
  return !stored.startsWith(CURRENT_PREFIX);
}

// The password rules and their messages.
export const PASSWORD_RULES = "Mindestens 10 Zeichen, nicht nur Zahlen, kein gängiges Passwort.";
const MIN_LENGTH = 10;
const MAX_SIMILARITY = 0.7;

let common: Set<string> | undefined;
function commonPasswords(): Set<string> {
  // 20,000 common passwords, from django/contrib/auth/common-passwords.txt.gz (BSD licence, so the source stays named).
  common ??= new Set(
    gunzipSync(Buffer.from(commonPasswordsGz.slice(commonPasswordsGz.indexOf(",") + 1), "base64"))
      .toString("utf8")
      .split("\n")
      .map((line) => line.trim()),
  );
  return common;
}

/** difflib.SequenceMatcher.quick_ratio: an upper bound of the similarity from shared characters. */
function quickRatio(a: string, b: string): number {
  const counts = new Map<string, number>();
  for (const char of b) counts.set(char, (counts.get(char) ?? 0) + 1);
  let matches = 0;
  for (const char of a) {
    const left = counts.get(char) ?? 0;
    if (left > 0) {
      matches += 1;
      counts.set(char, left - 1);
    }
  }
  return a.length + b.length ? (2 * matches) / (a.length + b.length) : 1;
}

/** The user's attributes a password must not resemble. */
export interface PasswordContext {
  username?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
}

// The field names as the message shows them.
const ATTRIBUTE_NAMES: [keyof PasswordContext, string][] = [
  ["username", "Benutzername"],
  ["firstName", "Vorname"],
  ["lastName", "Nachname"],
  ["email", "E-Mail-Adresse"],
];

/** The messages of every rule `password` breaks, in a fixed order; empty when it is acceptable. */
export function passwordProblems(password: string, user: PasswordContext = {}): string[] {
  const problems: string[] = [];
  const lower = password.toLowerCase();
  similarity: for (const [key, label] of ATTRIBUTE_NAMES) {
    const value = user[key]?.toLowerCase();
    if (!value) continue;
    // Python's re.split(r"\W+") on the value, plus the whole value.
    for (const part of [...value.split(/[^\p{L}\p{N}_]+/u), value]) {
      // Parts far shorter than the password are skipped: they cannot reach the similarity bound.
      if (lower.length >= 10 * part.length && part.length < (MAX_SIMILARITY / 2) * lower.length) continue;
      if (quickRatio(lower, part) >= MAX_SIMILARITY) {
        problems.push(`Das Passwort ist zu ähnlich zu ${label}.`);
        break similarity;
      }
    }
  }
  if (password.length < MIN_LENGTH)
    problems.push(`Dieses Passwort ist zu kurz. Es muss mindestens ${MIN_LENGTH} Zeichen enthalten.`);
  if (commonPasswords().has(lower.trim())) problems.push("Dieses Passwort ist zu üblich.");
  if (/^\d+$/.test(password)) problems.push("Dieses Passwort ist komplett numerisch.");
  return problems;
}
