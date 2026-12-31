// Document text extraction: the formats, every limit, and the child process's
// isolation (timeout, crash, memory, environment, one parse at a time).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractSettings, extractText, UnreadableDocument } from "../src/lib/server/features/documents/extract.ts";
import { MAX_PAGES, MAX_TEXT, MAX_XML } from "../src/lib/server/features/documents/limits.ts";
import { LONG, makePdf, makeZip } from "./documents.ts";

const defaults = { ...extractSettings };
afterEach(() => Object.assign(extractSettings, defaults));

async function failure(data: Uint8Array, name: string): Promise<string> {
  try {
    await extractText(data, name);
  } catch (error) {
    if (error instanceof UnreadableDocument) return error.message;
    throw error;
  }
  throw new Error(`${name} was read`);
}

/** A child script of our own in place of the parser. */
function childScript(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "extract-test-")), "child.ts");
  writeFileSync(file, source);
  return file;
}

describe("formats", () => {
  it("reads PDF, DOCX and ODT text", async () => {
    expect(await extractText(makePdf(LONG), "cv.pdf")).toBe(LONG);
    const docx = makeZip(
      "word/document.xml",
      `<w:body><w:p><w:r><w:t>Lebenslauf</w:t></w:r></w:p><w:p><w:t>${LONG} &amp; mehr</w:t></w:p></w:body>`,
    );
    expect(await extractText(docx, "cv.DOCX")).toBe(`Lebenslauf\n${LONG} & mehr`);
    const odt = makeZip(
      "content.xml",
      `<office:text><text:h>Lebenslauf</text:h><text:p>${LONG}</text:p></office:text>`,
    );
    expect(await extractText(odt, "cv.odt")).toBe(`Lebenslauf\n${LONG}`);
  });

  it("collapses spaces and tabs but keeps line breaks", async () => {
    const docx = makeZip("word/document.xml", `<w:p>  ${LONG}\t\t  Ende </w:p><w:p>zweite   Zeile</w:p>`);
    expect(await extractText(docx, "cv.docx")).toBe(`${LONG} Ende \nzweite Zeile`);
  });

  it("names the problem: old .doc, broken file, scan, missing member", async () => {
    expect(await failure(new Uint8Array([0xd0, 0xcf]), "cv.doc")).toContain("PDF");
    expect(await failure(new Uint8Array([0xd0, 0xcf]), "lebenslauf")).toContain("Alte .doc-Dateien");
    expect(await failure(new TextEncoder().encode("not a pdf"), "cv.pdf")).toContain("beschädigt");
    expect(await failure(makePdf("Hi"), "cv.pdf")).toContain("eingescannt");
    expect(await failure(makeZip("other.xml", "<w:p>x</w:p>"), "cv.docx")).toContain("beschädigt");
    expect(await failure(new TextEncoder().encode("PK not a zip"), "cv.odt")).toContain("beschädigt");
  });
});

describe("limits", () => {
  it("refuses a compressed DOCX or ODT that expands beyond 2 MB", async () => {
    for (const [format, member] of [
      ["docx", "word/document.xml"],
      ["odt", "content.xml"],
    ] as const) {
      const bomb = makeZip(member, "A".repeat(MAX_XML + 1), 9);
      expect(bomb.length).toBeLessThan(10_000);
      expect(await failure(bomb, `cv.${format}`)).toContain("zu umfangreich");
    }
  });

  it("bounds the extracted text", async () => {
    const docx = makeZip("word/document.xml", `<w:p>${"A".repeat(MAX_TEXT + 1)}</w:p>`);
    expect(await failure(docx, "cv.docx")).toContain("zu umfangreich");
  });

  it("bounds the page count", async () => {
    expect(await failure(makePdf(LONG, MAX_PAGES + 1), "cv.pdf")).toContain("zu umfangreich");
    expect(await extractText(makePdf(LONG, MAX_PAGES), "cv.pdf")).toBe(Array(MAX_PAGES).fill(LONG).join("\n"));
  });

  it("refuses files over 10 MB before starting a parser", async () => {
    extractSettings.script = "/nonexistent";
    expect(await failure(new Uint8Array(10 * 1024 * 1024 + 1), "cv.pdf")).toContain("zu umfangreich");
  });
});

describe("the child process", () => {
  it("is killed after the timeout, and a crash counts as too large; the slot is freed either way", async () => {
    extractSettings.timeoutMs = 300;
    extractSettings.script = childScript("await new Promise((resolve) => setTimeout(resolve, 60_000));");
    expect(await failure(makePdf(LONG), "cv.pdf")).toContain("dauert zu lange");
    extractSettings.script = childScript("process.exit(3);");
    expect(await failure(makePdf(LONG), "cv.pdf")).toContain("zu umfangreich");
    extractSettings.script = childScript("process.stdout.write('not json');");
    expect(await failure(makePdf(LONG), "cv.pdf")).toContain("beschädigt");
    Object.assign(extractSettings, defaults);
    expect(await extractText(makePdf(LONG), "cv.pdf")).toBe(LONG);
  });

  // The memory limits exist on Linux only (extract.ts).
  it.runIf(process.platform === "linux")("is killed when it uses more than 192 MB", async () => {
    extractSettings.script = childScript(
      "const keep = []; for (let i = 0; i < 400; i++) { keep.push(new Uint8Array(1 << 20).fill(1)); " +
        "await new Promise((resolve) => setTimeout(resolve, 2)); } process.stdout.write(JSON.stringify({ text: 'x' }));",
    );
    expect(await failure(makePdf(LONG), "cv.pdf")).toContain("zu umfangreich");
  });

  it("gets no environment from the app and runs on Bun", async () => {
    process.env.EXTRACT_TEST_SECRET = "secret";
    try {
      extractSettings.script = childScript(
        "process.stdout.write(JSON.stringify({ text: JSON.stringify({ env: process.env, bun: Boolean(process.versions.bun) }) }));",
      );
      const seen = JSON.parse(await extractText(makePdf(LONG), "cv.pdf")) as {
        env: Record<string, string>;
        bun: boolean;
      };
      expect(seen.bun).toBe(true);
      expect(seen.env.EXTRACT_TEST_SECRET).toBeUndefined();
      expect(seen.env.POSTGRES_PASSWORD).toBeUndefined();
      expect(seen.env.LANG).toBe("C.UTF-8");
    } finally {
      delete process.env.EXTRACT_TEST_SECRET;
    }
  });

  it("runs one parse at a time in a process", async () => {
    extractSettings.script = childScript(
      "await new Promise((resolve) => setTimeout(resolve, 300)); process.stdout.write(JSON.stringify({ text: 'first' }));",
    );
    const first = extractText(makePdf(LONG), "cv.pdf");
    expect(await failure(makePdf(LONG), "cv.pdf")).toContain("Gerade wird eine Datei verarbeitet");
    expect(await first).toBe("first");
  });
});
