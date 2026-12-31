// Test documents: the smallest PDFs with a real text layer and zip
// files with one member.
import { strToU8, zipSync } from "fflate";

export const LONG = "Werkstudent Data Science bei der Robert Bosch GmbH in Stuttgart seit April 2023";

/** A valid PDF of `pages` pages, each showing `text` in Helvetica. */
export function makePdf(text: string, pages = 1): Uint8Array<ArrayBuffer> {
  const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(" ");
  const font = 3 + pages * 2;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Kids[${kids}]/Count ${pages}>>`];
  for (let i = 0; i < pages; i++) {
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${4 + i * 2} 0 R/Resources<</Font<</F1 ${font} 0 R>>>>>>`,
      `<</Length ${content.length}>>stream\n${content}\nendstream`,
    );
  }
  objects.push("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>");
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(strToU8(out));
}

/** A zip with one member; `level` 0 stores it, 9 deflates it. */
export function makeZip(name: string, content: string | Uint8Array, level: 0 | 9 = 0): Uint8Array {
  return zipSync({ [name]: typeof content === "string" ? strToU8(content) : content }, { level });
}
