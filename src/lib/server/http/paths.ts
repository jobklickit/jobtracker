// Where a form or a sign-in may send the browser back to.

/**
 * A local path (`/…`) to return to, cut to 500 characters; anything else (another host, `//host`, `/\host`, a
 * scheme) becomes "". No host is allowed, and it must start with /.
 */
export function localPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "";
  const normalised = value.replaceAll("\\", "/");
  if (normalised.startsWith("//")) return "";
  // Browsers drop tabs and line breaks from a URL, which could turn `/\t/host` into `//host`: no control characters.
  if ([...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return "";
  return value.slice(0, 500);
}
