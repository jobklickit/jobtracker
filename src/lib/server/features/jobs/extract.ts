// A fetched HTML page reduced to what a capture stores: the document title,
// the readable text (the <main> region when there is one) and the JSON-LD blocks. No DOM is built.
import { Parser } from "htmlparser2";

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const BLOCK_TAGS = new Set(["p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "main"]);
const HIDDEN_TAGS = new Set(["script", "style", "noscript", "svg", "template"]);
// Python's str.splitlines boundaries.
// eslint-disable-next-line no-control-regex
const LINE_BREAKS = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

export interface Capture {
  sourceUrl: string;
  pageTitle: string;
  text: string;
  structuredData: unknown[] | null;
}

export class NoReadableText extends Error {
  constructor() {
    super("Die Seite enthält keinen lesbaren Anzeigentext. Bitte den Text einfügen.");
  }
}

/** Whitespace collapsed like Python's `" ".join(s.split())`. */
export function collapse(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

/** The first `max` characters (code points, as Python slices). */
export function cut(value: string, max: number): string {
  return value.length <= max ? value : Array.from(value).slice(0, max).join("");
}

export function extractPage(html: string, url: string): Capture {
  const title: string[] = [];
  const text: string[] = [];
  const mainText: string[] = [];
  const elements: { tag: string; main: boolean }[] = [];
  // Counted, not looked up per text: that was quadratic, 17 s for 100,000 nested tags.
  let mains = 0;
  let asides = 0;
  const count = (element: { tag: string; main: boolean }, by: 1 | -1) => {
    if (element.main) mains += by;
    if (element.tag === "nav" || element.tag === "footer") asides += by;
  };
  const structured: unknown[] = [];
  let hidden: string[] = [];
  let script: string[] | null = null;
  let inTitle = false;

  const append = (data: string) => {
    text.push(data);
    if (mains && !asides) mainText.push(data);
  };

  const parser = new Parser(
    {
      onopentag(tag, attribs) {
        if (!VOID_TAGS.has(tag)) {
          const element = { tag, main: tag === "main" || attribs.role?.toLowerCase() === "main" };
          elements.push(element);
          count(element, 1);
        }
        if (HIDDEN_TAGS.has(tag)) {
          hidden.push(tag);
          const type = (attribs.type ?? "").toLowerCase().split(";")[0]!.trim();
          if (tag === "script" && type === "application/ld+json") script = [];
        }
        // The document's own title only: SVG icons have <title> elements too ("Erbe GmbH" + "Jobs").
        if (tag === "title" && hidden.length === 0 && title.length === 0) inTitle = true;
        if (hidden.length === 0 && BLOCK_TAGS.has(tag)) append("\n");
      },
      ontext(data) {
        if (script !== null) script.push(data);
        if (inTitle) title.push(data);
        else if (hidden.length === 0) append(data);
      },
      onclosetag(tag) {
        if (tag === "script" && script !== null) {
          try {
            structured.push(JSON.parse(script.join("")));
          } catch {
            // Not strict JSON: ignored, as before.
          }
          script = null;
        }
        const at = hidden.indexOf(tag);
        if (at !== -1) hidden = hidden.slice(0, at);
        if (tag === "title") inTitle = false;
        if (hidden.length === 0 && BLOCK_TAGS.has(tag)) append("\n");
        for (let index = elements.length - 1; index >= 0; index--)
          if (elements[index]!.tag === tag) {
            for (const closed of elements.splice(index)) count(closed, -1);
            break;
          }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();

  // Semantic main regions work across sites; the whole page is the fallback for older HTML.
  const content = mainText.join("").trim() ? mainText : text;
  const lines = content.join("").split(LINE_BREAKS).map(collapse).filter(Boolean).join("\n");
  if (!lines && structured.length === 0) throw new NoReadableText();
  return {
    sourceUrl: url,
    pageTitle: cut(collapse(title.join("")), 500),
    text: lines,
    structuredData: structured.length ? structured : null,
  };
}
