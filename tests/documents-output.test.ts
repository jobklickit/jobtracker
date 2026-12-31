// The documents' output against the old code: the letter's and
// the CV's Typst data, the PDFs (page count and extracted text), the Word file's parts and the prompts, recorded from
// the old code for the same input (tests/fixtures/documents-parity.json, writing.json).
// Every letter font and CV layout renders without a Typst warning, as the old tests required.
import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import {
  followUpPrompt,
  coverLetterPrompt,
  paragraphPrompt,
  rewritePrompt,
} from "../src/lib/server/ai/tasks/writing.ts";
import { tailorPrompt } from "../src/lib/server/ai/tasks/tailor-cv.ts";
import {
  changesFor,
  clean,
  cvPayload,
  profileCv,
  rendered,
  type CvLanguage,
  type CvProfile,
} from "../src/lib/server/features/documents/cv.ts";
import { docxParts, letterDocx } from "../src/lib/server/features/documents/docx.ts";
import { letterData, type LetterData, type Sender } from "../src/lib/server/features/documents/rules.ts";
import { renderPdf } from "../src/lib/server/features/documents/typst.ts";
import type { TailoredCvChange, TailoredCvData } from "../src/lib/server/db/schema/index.ts";

interface LetterCase {
  kind: "letter";
  file: string;
  input: {
    text: string;
    job: { company: string; location: string };
    sender: Sender;
    contact: string;
    subject: string;
    today: string;
  };
  payload: LetterData;
  docx: Record<"formal" | "text", Record<string, string>>;
  warnings: string[];
  pages: number;
  text: string[];
}
interface CvCase {
  kind: "cv";
  file: string;
  input: {
    profile: CvProfile;
    stored: { data: TailoredCvData; changes: TailoredCvChange[] } | null;
    layout: string;
    length: number;
    language: CvLanguage;
  };
  content: unknown;
  warnings: string[];
  pages: number;
  text: string[];
}
const parity = JSON.parse(readFileSync(new URL("./fixtures/documents-parity.json", import.meta.url), "utf8")) as {
  base: unknown;
  clean: unknown;
  changes: TailoredCvChange[];
  tailored: { data: TailoredCvData; reasons: { part: string; id: number; why: string }[] };
  cases: (LetterCase | CvCase)[];
};
const prompts = JSON.parse(readFileSync(new URL("./fixtures/writing.json", import.meta.url), "utf8")) as Record<
  string,
  string
>;
const letters = parity.cases.filter((item): item is LetterCase => item.kind === "letter");
const cvs = parity.cases.filter((item): item is CvCase => item.kind === "cv");

async function pdfText(pdf: Uint8Array) {
  const { totalPages, text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: false });
  return { pages: totalPages, text };
}

describe("letters", () => {
  it.each(letters)("$file: the same data as before ($input.sender.letterFont)", (item) => {
    const { text, job, sender, contact, subject, today } = item.input;
    expect(letterData(text, job, sender, contact, subject, today)).toEqual(item.payload);
  });

  it.each(letters)("$file: the same PDF text and pages, no warnings", async (item) => {
    const { pdf, warnings } = await renderPdf("letter", item.payload);
    expect(warnings).toBe("");
    expect(item.warnings).toEqual([]);
    expect(await pdfText(pdf)).toEqual({ pages: item.pages, text: item.text });
  });

  it.each(letters)("$file: the same Word file parts (formal and free text)", (item) => {
    for (const formal of [true, false]) {
      const expected = item.docx[formal ? "formal" : "text"];
      expect(Object.fromEntries(docxParts(item.payload, formal))).toEqual(expected);
      const files = unzipSync(new Uint8Array(letterDocx(item.payload, formal)));
      expect(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strFromU8(data)]))).toEqual(
        expected,
      );
    }
  });
});

describe("tailored CV", () => {
  it("the plain CV, the cleaned AI answer and the changes as before", () => {
    const profile = cvs[0]!.input.profile;
    const base = profileCv(profile, "de");
    expect(base).toEqual(parity.base);
    const data = clean(parity.tailored.data, base);
    expect(data).toEqual(parity.clean);
    // The fixture's last change was switched off after it was recorded.
    const changes = parity.changes.map((change, i, all) =>
      i === all.length - 1 ? { ...change, applied: true } : change,
    );
    expect(changesFor(data, base, parity.tailored.reasons)).toEqual(changes);
  });

  it.each(cvs)("$file: the same content, PDF text and pages ($input.layout, $input.language)", async (item) => {
    const { profile, stored, layout, length, language } = item.input;
    const content = rendered(profileCv(profile, stored ? language : "de"), stored);
    expect(content).toEqual(item.content);
    const { pdf, warnings } = await renderPdf(
      "cv",
      cvPayload(content, stored ? { layout, length, language } : { layout: "klassisch", length: 1, language: "de" }),
    );
    expect(warnings).toBe("");
    expect(await pdfText(pdf)).toEqual({ pages: item.pages, text: item.text });
  });
});

describe("prompts", () => {
  const context = {
    title: "Data {Engineer}",
    company: "Erbe",
    posting: "Ad text {x}",
    experience: "- A, B (01/2020 bis 02/2021): d",
    skills: "Python, SQL",
    style: "locker",
    styleNotes: "kurz halten",
  };
  it("cover letter", () => {
    expect(
      coverLetterPrompt({
        jobId: 1,
        context,
        language: "en",
        words: 250,
        name: "[[NAME]]",
        contact: "Frau Eva Schmidt, HR",
      }),
    ).toBe(prompts.letter);
    const empty = {
      title: "T",
      company: "C",
      posting: "P",
      experience: "",
      skills: "",
      style: "sachlich",
      styleNotes: "",
    };
    expect(coverLetterPrompt({ jobId: 1, context: empty, language: "", words: null, name: "", contact: "" })).toBe(
      prompts.letter_defaults,
    );
  });
  it("rewrite and rewrite of a selection", () => {
    const settings = { title: "T", company: "C", style: "enthusiastisch", styleNotes: "n", language: "de", words: 200 };
    expect(rewritePrompt("Liebe {x}", settings)).toBe(prompts.rewrite);
    expect(
      rewritePrompt("Passage", {
        ...settings,
        style: "sachlich",
        styleNotes: "",
        language: "",
        words: null,
        selection: true,
        instruction: "kürzer",
      }),
    ).toBe(prompts.rewrite_selection);
  });
  it("paragraph", () => {
    const base = { title: "T", company: "C", style: "formell", styleNotes: "" };
    expect(
      paragraphPrompt({
        jobId: 1,
        context: { ...base, posting: "P".repeat(20010), experience: "", skills: "S" },
        language: "fr",
        words: 300,
        task: "Do it",
        paragraphs: ["Eins", "Zwei"],
      }),
    ).toBe(prompts.paragraph);
    expect(
      paragraphPrompt({
        jobId: 1,
        context: { ...base, style: "sachlich", posting: "P", experience: "E", skills: "" },
        language: "",
        words: null,
        task: "Do it",
        paragraphs: [],
      }),
    ).toBe(prompts.paragraph_empty);
  });
  it("follow-up mail", () => {
    expect(
      followUpPrompt({
        title: "Data Engineer",
        company: "Erbe",
        applied: "01.12.2026",
        contact: "Frau Eva Schmidt, HR",
        name: "Max Muster",
        style: "locker",
        styleNotes: "du",
      }),
    ).toBe(prompts.follow_up);
    expect(
      followUpPrompt({ title: "", company: "", applied: "", contact: "", name: "", style: "sachlich", styleNotes: "" }),
    ).toBe(prompts.follow_up_defaults);
  });
  it("CV tailoring", () => {
    expect(
      tailorPrompt({
        jobId: 1,
        title: "T",
        company: "C",
        posting: "P",
        material: [
          ["experience-1", "M {x}"],
          ["skills", "Python"],
        ],
        language: "en",
        length: 2,
      }),
    ).toBe(prompts.tailor);
  });
});
