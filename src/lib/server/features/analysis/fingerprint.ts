// A result's input fingerprint: a stable hash of what it was built from plus its version constant.
import { createHash } from "node:crypto";

/** A stable hash of `parts`, joined unambiguously. */
export function fingerprint(...parts: (string | number)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
