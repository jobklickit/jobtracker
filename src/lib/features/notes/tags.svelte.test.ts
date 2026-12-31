// Note tags and links. Browser code, so it runs with the
// component tests (the file name puts it in the "client" project).
import { describe, expect, it } from "vitest";
import { applyTags, firstLink, parseTags, tagged, tagsOf, tagText, untag } from "./tags.ts";

describe("note tags", () => {
  it("the Tags field writes new tags into the text and takes removed ones out", () => {
    expect(tagsOf("Messe #Köln", "Text #messe #Gehalt and C# or x.de/a#b")).toEqual(["Köln", "messe", "Gehalt"]);
    expect(tagText(["Messe", "Gehalt"])).toBe("#Messe #Gehalt");
    expect(parseTags("#Messe, gehalt #messe ## #-x Wort")).toEqual(["Messe", "gehalt", "Wort"]);
    // Unchanged: nothing moves.
    expect(applyTags("T", "Text #A", ["A"], "#A")).toEqual({ title: "T", text: "Text #A" });
    // Added once (case-insensitive), appended to the text.
    expect(applyTags("", "Text #A", ["A"], "#a #B")).toEqual({ title: "", text: "Text #A #B" });
    expect(applyTags("", "", [], "#Neu")).toEqual({ title: "", text: "#Neu" });
    // Removed from title and text; a line of only tags goes, other lines and URLs stay.
    expect(applyTags("Messe #Alt", "Stand #Alt B4\n#Alt #Weg\nhttps://x.de/#Alt", ["Alt", "Weg"], "")).toEqual({
      title: "Messe",
      text: "Stand B4\nhttps://x.de/#Alt",
    });
    // A tag that wasn't there when editing started isn't removed (typed into the text meanwhile).
    expect(applyTags("", "Neu #Frisch", ["Alt"], "")).toEqual({ title: "", text: "Neu #Frisch" });
  });

  it("reads the first link without trailing punctuation", () => {
    expect(firstLink("Gesehen: https://example.com/job/1. Bewerben?")).toBe("https://example.com/job/1");
    expect(firstLink("(https://x.de/a), dann http://y.de")).toBe("https://x.de/a");
    expect(firstLink("x.de/a und C#")).toBeNull();
    expect(tagged({ title: "Messe #Köln", text: "Stand https://x.de/s! #köln #B4" })).toEqual({
      title: "Messe #Köln",
      text: "Stand https://x.de/s! #köln #B4",
      tags: ["Köln", "B4"],
      link: "https://x.de/s",
    });
  });

  it("shows text without its own tags; a line of only tags goes", () => {
    expect(untag("Fragen sammeln #Interview\n#Tipps\nC# und https://x.de/a#teil #nicht", ["Interview", "Tipps"])).toBe(
      "Fragen sammeln\nC# und https://x.de/a#teil #nicht",
    );
    expect(untag("eins\n\nzwei", [])).toBe("eins\n\nzwei");
  });
});
