// Third-party HTML (a listing's description) reduced to harmless markup, on every render, whoever wrote the value.
// sanitize-html parses with htmlparser2, so
// it needs no DOM on the server; the allowlist below is ammonia's default set.
import sanitizeHtml from "sanitize-html";

// ammonia's default tags, without <img> (no remote loads, no tracking pixels).
const TAGS = [
  "a",
  "abbr",
  "acronym",
  "area",
  "article",
  "aside",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "data",
  "dd",
  "del",
  "details",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "i",
  "ins",
  "kbd",
  "li",
  "map",
  "mark",
  "nav",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "rtc",
  "ruby",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "time",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "wbr",
];

const ALIGN = ["align", "char", "charoff"];

// ammonia's default attributes.
const ATTRIBUTES: Record<string, string[]> = {
  "*": ["lang", "title"],
  a: ["href", "hreflang", "rel"],
  bdo: ["dir"],
  blockquote: ["cite"],
  col: [...ALIGN, "span"],
  colgroup: [...ALIGN, "span"],
  del: ["cite", "datetime"],
  hr: ["align", "size", "width"],
  ins: ["cite", "datetime"],
  ol: ["start"],
  q: ["cite"],
  table: [...ALIGN, "summary"],
  tbody: ALIGN,
  td: [...ALIGN, "colspan", "headers", "rowspan"],
  tfoot: ALIGN,
  th: [...ALIGN, "abbr", "colspan", "headers", "rowspan", "scope"],
  thead: ALIGN,
  tr: ALIGN,
  ul: ["type"],
};

// ammonia's default URL schemes.
const SCHEMES = [
  "bitcoin",
  "ftp",
  "ftps",
  "geo",
  "http",
  "https",
  "im",
  "irc",
  "ircs",
  "magnet",
  "mailto",
  "mms",
  "mx",
  "news",
  "nntp",
  "openpgp4fpr",
  "sip",
  "sms",
  "smsto",
  "ssh",
  "tel",
  "url",
  "webcal",
  "wtai",
  "xmpp",
];

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: TAGS,
  allowedAttributes: ATTRIBUTES,
  allowedSchemes: SCHEMES,
  allowedSchemesAppliedToAttributes: ["href", "cite"],
  allowProtocolRelative: false,
  // Script and style contents go with their tags (ammonia's clean_content_tags); other unknown tags keep their text.
  nonTextTags: ["script", "style", "textarea", "option", "noscript", "title"],
  disallowedTagsMode: "discard",
  // Every link opens away from the app and tells the target nothing (ammonia's link_rel default).
  transformTags: { a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }) },
};

/** The description's HTML, safe to render with {@html}. */
export function sanitizeDescription(html: string | null | undefined): string {
  return html ? sanitizeHtml(html, OPTIONS) : "";
}

// The markup features/analysis/digest.ts wraps around text of a sanitised description, nothing else.
const MARKED: sanitizeHtml.IOptions = {
  ...OPTIONS,
  allowedTags: [...TAGS, "button"],
  allowedAttributes: {
    ...ATTRIBUTES,
    button: [{ name: "type", multiple: false, values: ["button"] }, "data-term"],
  },
  allowedClasses: { span: ["key", "boiler"], mark: ["skill"], button: ["term"] },
};

/** The final pass after marking a sanitised description, so a marking bug can never emit live markup. */
export function sanitizeMarked(html: string): string {
  return html ? sanitizeHtml(html, MARKED) : "";
}
