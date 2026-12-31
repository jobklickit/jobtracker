// PDFs through the typst CLI (old: the `typst` Python binding 0.15; the CLI 0.15.1 renders the same templates).
// letter.typ and cv.typ are the old templates, unchanged. Everything reaches them as one JSON string in
// `sys.inputs.data`, never as markup. typst runs as a child process with a timeout, reads the template from stdin,
// writes the PDF to stdout, and sees only its embedded fonts plus Liberation Sans (system fonts ignored, as before).
// No package path exists for it to read and the templates import nothing, so it never goes to the network.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { env } from "../../env.ts";
import letterTemplate from "./letter.typ?raw";
import cvTemplate from "./cv.typ?raw";

export const TEMPLATES = { letter: letterTemplate, cv: cvTemplate } as const;

/** Linux's limit for one argument (MAX_ARG_STRLEN); the JSON travels as `--input data=…`. */
const MAX_ARGUMENT = 128 * 1024 - 1;

export class RenderError extends Error {}

export interface Rendered {
  pdf: Buffer;
  /** typst's warnings (an unknown font only warns and falls back). */
  warnings: string;
}

function fontPath(): string {
  if (env.typstFontPath) return resolve(env.typstFontPath);
  const candidates = [resolve("static/fonts"), resolve("build/client/fonts")];
  return candidates.find((path) => existsSync(path)) ?? candidates[0]!;
}

/** typst processes at once (each takes a core and up to its timeout); further renders wait their turn. */
export const MAX_RENDERS = 2;
/** Renders waiting beyond this are refused (RenderError), so a burst cannot pile up held connections. */
export const MAX_WAITING = 20;
let running = 0;
const waiting: (() => void)[] = [];

/** A render slot; the returned function frees it (handing it straight to the next waiting render). */
async function renderSlot(): Promise<() => void> {
  if (running < MAX_RENDERS) running += 1;
  else if (waiting.length >= MAX_WAITING) throw new RenderError("too many renders waiting");
  else await new Promise<void>((turn) => waiting.push(turn));
  return () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };
}

/** Renders `template` with `data` as `sys.inputs.data`. Throws RenderError on any failure or timeout. */
export async function renderPdf(template: keyof typeof TEMPLATES, data: unknown): Promise<Rendered> {
  const input = `data=${JSON.stringify(data)}`;
  if (Buffer.byteLength(input) > MAX_ARGUMENT) throw new RenderError("payload too large");
  const release = await renderSlot();
  try {
    return await compile(template, input);
  } finally {
    release();
  }
}

async function compile(template: keyof typeof TEMPLATES, input: string): Promise<Rendered> {
  // An empty folder as root and package path: nothing on disk is readable from the template's side.
  const root = mkdtempSync(join(tmpdir(), "typst-"));
  try {
    return await new Promise<Rendered>((done, fail) => {
      const child = spawn(
        env.typstBin,
        [
          "compile",
          "--root",
          root,
          "--font-path",
          fontPath(),
          "--ignore-system-fonts",
          "--package-path",
          join(root, "packages"),
          "--package-cache-path",
          join(root, "cache"),
          "--diagnostic-format",
          "short",
          "--input",
          input,
          "-",
          "-",
        ],
        { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: root } },
      );
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        fail(new RenderError("typst timed out"));
      }, env.typstTimeoutSeconds * 1000);
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", (error) => {
        clearTimeout(timer);
        fail(new RenderError(`typst could not start: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const pdf = Buffer.concat(out);
        const warnings = Buffer.concat(err).toString("utf8").trim();
        if (code === 0 && pdf.subarray(0, 4).toString() === "%PDF") done({ pdf, warnings });
        else fail(new RenderError(`typst failed (${code}): ${warnings}`));
      });
      child.stdin.on("error", () => {}); // a child that died early; `close` reports it
      child.stdin.end(TEMPLATES[template]);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
