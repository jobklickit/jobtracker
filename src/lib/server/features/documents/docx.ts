// "Als Word herunterladen": a minimal .docx (document, styles, core
// properties) built from the same data as the PDF, as a plain editable letter without layout tricks. The XML parts
// are the old ones, character for character; the ZIP container is written here (deflate from node:zlib), as the old
// code used Python's zipfile. No library: the format needs nothing else.
import { crc32, deflateRawSync } from "node:zlib";
import type { LetterData } from "./rules.ts";

/** Word has none of the PDF fonts; these look alike and come with Word. */
const WORD_FONTS: Record<string, string> = {
  "Libertinus Serif": "Georgia",
  "Liberation Sans": "Arial",
  "New Computer Modern": "Times New Roman",
};
// Characters XML 1.0 does not allow.
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL = /[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/** Python's xml.sax.saxutils.escape: &, <, > only. */
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function run(text: string, bold = false): string {
  const props = bold ? "<w:rPr><w:b/></w:rPr>" : "";
  return `<w:r>${props}<w:t xml:space="preserve">${escape(text.replace(XML_ILLEGAL, ""))}</w:t></w:r>`;
}

function paragraph(lines: string[], { bold = false, right = false, after = 240 } = {}): string {
  const align = right ? '<w:jc w:val="right"/>' : "";
  const props = `<w:pPr><w:spacing w:after="${after}"/>${align}</w:pPr>`;
  return `<w:p>${props}${lines.map((line) => run(line, bold)).join("<w:r><w:br/></w:r>")}</w:p>`;
}

/** The parts of the package, in the old order. `formal` false: only subject and body (a free text). */
export function docxParts(data: LetterData, formal: boolean): [string, string][] {
  const body: string[] = [];
  if (formal) {
    const sender = [data.sender.name, ...data.sender.lines].filter(Boolean);
    if (sender.length) body.push(paragraph(sender, { after: 480 }));
    body.push(paragraph(data.recipient, { after: 360 }));
    if (data.date) body.push(paragraph([data.date], { right: true, after: 360 }));
  }
  if (data.subject) body.push(paragraph([data.subject], { bold: true, after: 360 }));
  body.push(...data.paragraphs.map((lines) => paragraph(lines)));
  const font = escape(WORD_FONTS[data.font] ?? "Arial");
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const document =
    `${xml}<w:document xmlns:w="${W}"><w:body>${body.join("")}` +
    // A4, DIN 5008 margins (25 mm left, 20 mm right).
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/>' +
    "</w:sectPr></w:body></w:document>";
  const styles =
    `${xml}<w:styles xmlns:w="${W}"><w:docDefaults>` +
    `<w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/>` +
    '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="240" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    "</w:docDefaults></w:styles>";
  const core =
    `${xml}<cp:coreProperties ` +
    'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    `<dc:title>${escape(data.subject.replace(XML_ILLEGAL, ""))}</dc:title>` +
    `<dc:creator>${escape(data.sender.name.replace(XML_ILLEGAL, ""))}</dc:creator></cp:coreProperties>`;
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const main = "application/vnd.openxmlformats-officedocument.wordprocessingml";
  return [
    [
      "[Content_Types].xml",
      `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${main}.styles+xml"/>` +
        '<Override PartName="/docProps/core.xml" ' +
        'ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      `${xml}<Relationships xmlns="${pkg}">` +
        `<Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="${pkg}/metadata/core-properties" Target="docProps/core.xml"/>` +
        "</Relationships>",
    ],
    [
      "word/_rels/document.xml.rels",
      `${xml}<Relationships xmlns="${pkg}">` +
        `<Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ["word/document.xml", document],
    ["word/styles.xml", styles],
    ["docProps/core.xml", core],
  ];
}

/** A ZIP archive of `files` (deflated), as Python's zipfile writes one. */
export function zip(files: [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  // 1980-01-01 00:00, the earliest DOS date: the content alone decides the bytes.
  const [time, date] = [0, (0 << 9) | (1 << 5) | 1];
  for (const [name, content] of files) {
    const raw = Buffer.from(content, "utf8");
    const packed = deflateRawSync(raw);
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4); // made by
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(date, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(head, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The document as a Word file. */
export function letterDocx(data: LetterData, formal: boolean): Buffer {
  return zip(docxParts(data, formal));
}
