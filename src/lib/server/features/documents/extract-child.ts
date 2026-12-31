// The disposable process behind extract.ts: reads one document from stdin, writes
// `{"text": …}` or `{"error": …}` as JSON to stdout. Started with the format as its only argument, in an empty
// environment and with resource limits set by the parent. No app module is imported here: no database, no secrets,
// only the three parsing libraries.
import { decodeHTML } from "entities";
import { unzipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";
import { BROKEN, MAX_PAGES, MAX_TEXT, MAX_UPLOAD, MAX_XML, SCANNED, TOO_LARGE } from "./limits.ts";

class Unreadable extends Error {}

/** Paragraph ends become newlines, every other tag goes, entities are decoded. */
function xmlText(xml: string, paragraph: RegExp): string {
  return decodeHTML(xml.replace(paragraph, "\n").replace(/<[^>]+>/g, ""));
}

async function pdfText(data: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(data);
  if (pdf.numPages > MAX_PAGES) throw new Unreadable(TOO_LARGE);
  const { text } = await extractText(pdf, { mergePages: false });
  let size = 0;
  for (const part of text) {
    size += part.length + 1;
    if (size > MAX_TEXT) throw new Unreadable(TOO_LARGE);
  }
  return text.join("\n");
}

function zippedText(data: Uint8Array, member: string, paragraph: RegExp): string {
  let declared = -1;
  const files = unzipSync(data, {
    filter(file) {
      if (file.name !== member) return false;
      declared = file.originalSize;
      return file.originalSize <= MAX_XML;
    },
  });
  if (declared > MAX_XML) throw new Unreadable(TOO_LARGE);
  const xml = files[member];
  if (!xml) throw new Unreadable(BROKEN);
  // The declared size can lie; the inflated size cannot.
  if (xml.length > MAX_XML) throw new Unreadable(TOO_LARGE);
  return xmlText(new TextDecoder("utf-8", { fatal: true }).decode(xml), paragraph);
}

async function extract(data: Uint8Array, format: string): Promise<string> {
  const text =
    format === "pdf"
      ? await pdfText(data)
      : format === "docx"
        ? zippedText(data, "word/document.xml", /<\/w:p>/g)
        : zippedText(data, "content.xml", /<\/text:[ph]>/g);
  if (text.length > MAX_TEXT) throw new Unreadable(TOO_LARGE);
  const clean = text.replace(/[ \t]+/g, " ").trim();
  if (clean.length < 50) throw new Unreadable(SCANNED);
  return clean;
}

async function main() {
  let payload: { text: string } | { error: string };
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of process.stdin as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_UPLOAD) throw new Unreadable(TOO_LARGE);
      chunks.push(chunk);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    payload = { text: await extract(data, process.argv[2] ?? "") };
  } catch (error) {
    payload = { error: error instanceof Unreadable ? error.message : BROKEN };
  }
  process.stdout.write(JSON.stringify(payload));
}

await main();
