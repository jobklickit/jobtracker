/**
 * Text from an uploaded document (CVs; later the job lists): PDF (text layer
 * only), DOCX and ODT; bounded, and parsed in a disposable child process.
 *
 * The child (extract-child.ts) runs on Bun with an empty environment (no database URL, no keys; `--no-env-file` and a
 * neutral working directory keep Bun from loading the app's .env) and these limits:
 * - 10 s wall clock, then it is killed ("Die Verarbeitung dauert zu lange. …");
 * - 5 s CPU (`ulimit -t`) and no core dumps (`ulimit -c 0`);
 * - memory: 192 MB resident, watched from here and killed above it. The kernel's hard limit is RLIMIT_DATA at 512 MB:
 *   Bun's engine reserves about 300 MB of writable address space at start, so the old 192 MB RLIMIT_AS cannot be
 *   set on Bun; the watch enforces the old figure, the rlimit is the backstop between two looks. Both on Linux only,
 *   where production runs: macOS has no /proc and refuses to set RLIMIT_DATA, so the child would never start.
 * One parse at a time per process; a second one is refused at once, as before.
 *
 * PDF text comes from pdf.js (`unpdf`, a dependency-free build of it that runs on Bun, Node and workers); DOCX and ODT
 * are zip files whose main XML is read with fflate and stripped of tags, as before.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BROKEN, BUSY, MAX_TEXT, MAX_UPLOAD, OLD_FORMAT, TOO_LARGE, TOO_SLOW } from "./limits.ts";

export { MAX_UPLOAD } from "./limits.ts";

/** A safe, user-facing reason why a document could not be read (German, shown as it is). */
export class UnreadableDocument extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadableDocument";
  }
}

/** The formats whose text can be read; `.doc` can be stored, not read. */
export const READABLE = ["pdf", "docx", "odt"] as const;

/** The child's limits; tests shorten them. */
export const extractSettings = {
  timeoutMs: 10_000,
  cpuSeconds: 5,
  rssBytes: 192 * 1024 * 1024,
  dataBytes: 512 * 1024 * 1024,
  script: fileURLToPath(new URL("./extract-child.ts", import.meta.url)),
};

/** JSON of at most MAX_TEXT characters: escapes and multi-byte characters stay well under this. */
const MAX_OUTPUT = MAX_TEXT * 6 + 1024;

let busy = false;

/** The Bun binary: this process's own when it runs on Bun, else the first `bun` on PATH (tests run on Node). */
function bunBinary(): string {
  if (process.versions.bun) return process.execPath;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, "bun");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  throw new Error("bun not found on PATH");
}

/** Resident memory of `pid` in bytes (Linux), or 0 when it cannot be read. */
function residentBytes(pid: number): number {
  try {
    const match = /VmRSS:\s+(\d+)\s*kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
    return match ? Number(match[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

type Outcome = { kind: "done"; code: number | null; output: string } | { kind: "killed"; message: string };

function runChild(data: Uint8Array, format: string): Promise<Outcome> {
  const { timeoutMs, cpuSeconds, rssBytes, dataBytes, script } = extractSettings;
  const memory = process.platform === "linux" ? ` && ulimit -d ${Math.floor(dataBytes / 1024)}` : "";
  const limits = `ulimit -c 0 && ulimit -t ${cpuSeconds}${memory}`;
  // A fresh private folder (0700) as the working directory: Bun reads `bunfig.toml` from there, and a shared /tmp
  // could hold a planted one with a `preload`.
  const cwd = mkdtempSync(join(tmpdir(), "extract-"));
  const child = spawn("/bin/sh", ["-c", `${limits} && exec "$0" "$@"`, bunBinary(), "--no-env-file", script, format], {
    cwd,
    env: { LANG: "C.UTF-8" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  return new Promise((resolve) => {
    let killed: string | null = null;
    const chunks: Buffer[] = [];
    let size = 0;
    const kill = (message: string) => {
      if (killed !== null) return;
      killed = message;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => kill(TOO_SLOW), timeoutMs);
    const watch = setInterval(() => {
      if (child.pid && residentBytes(child.pid) > rssBytes) kill(TOO_LARGE);
    }, 25);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) kill(TOO_LARGE);
      else chunks.push(chunk);
    });
    // The child may die before it read everything (limits): the broken pipe is its exit status's business.
    child.stdin.on("error", () => {});
    child.stdin.end(data);
    const finish = (outcome: Outcome) => {
      clearTimeout(timer);
      clearInterval(watch);
      resolve(outcome);
    };
    child.on("error", () => finish({ kind: "killed", message: BROKEN }));
    child.on("close", () => rmSync(cwd, { recursive: true, force: true }));
    child.on("close", (code) =>
      finish(
        killed !== null
          ? { kind: "killed", message: killed }
          : { kind: "done", code, output: Buffer.concat(chunks).toString("utf8") },
      ),
    );
  });
}

/**
 * The document's text (whitespace runs collapsed, at least 50 characters). Throws UnreadableDocument with the
 * message to show for anything that cannot be read: an old .doc, a broken or protected file, a scan, a file over a
 * limit, a parse that takes too long, or a parse already running in this process.
 */
export async function extractText(data: Uint8Array, name: string): Promise<string> {
  const format = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (!(READABLE as readonly string[]).includes(format)) throw new UnreadableDocument(OLD_FORMAT);
  if (busy) throw new UnreadableDocument(BUSY);
  busy = true;
  try {
    if (data.length > MAX_UPLOAD) throw new UnreadableDocument(TOO_LARGE);
    const outcome = await runChild(data, format);
    if (outcome.kind === "killed") throw new UnreadableDocument(outcome.message);
    // Killed by a limit (CPU, memory) or crashed: as before, the file counts as too large.
    if (outcome.code !== 0) throw new UnreadableDocument(TOO_LARGE);
    let payload: unknown;
    try {
      payload = JSON.parse(outcome.output);
    } catch {
      throw new UnreadableDocument(BROKEN);
    }
    const { text, error } = (payload ?? {}) as { text?: unknown; error?: unknown };
    if (typeof error === "string") throw new UnreadableDocument(error);
    if (typeof text !== "string") throw new UnreadableDocument(BROKEN);
    return text;
  } finally {
    busy = false;
  }
}
