import { env } from "#lib/server/env.ts";

/** The provider (§ 5 DDG), from the deployment's settings. */
export function load() {
  return { contact: env.privacyContact };
}
