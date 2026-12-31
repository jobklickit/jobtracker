import { describe, expect, it } from "vitest";
import Card from "./Card.svelte";
import { find, html, render } from "./test/render.ts";

describe("Card", () => {
  it("renders the head, the KI tag, pills, actions and the body on paper", () => {
    render(Card, {
      title: "Anforderungen",
      ai: "Von der KI aus der Anzeige",
      description: "Aus der Anzeige gelesen.",
      class: "fit-card",
      id: "anforderungen",
      pills: html('<span class="pill">3 offen</span>'),
      actions: html('<button type="button">Ergänzen</button>'),
      children: html("<ul><li>Python</li></ul>"),
    });
    const card = find("section.fit-card");
    expect(card.id).toBe("anforderungen");
    expect(card.classList).toContain("paper-card");
    const heading = find("h2.title-card", card);
    expect(heading.textContent).toBe("Anforderungen");
    expect(card.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(find(".ai-tag", card).getAttribute("title")).toBe("Von der KI aus der Anzeige");
    expect(find(".card-head .pill", card).textContent).toBe("3 offen");
    expect(find(".card-actions button", card).textContent).toBe("Ergänzen");
    expect(find("p.text-meta", card).textContent).toBe("Aus der Anzeige gelesen.");
    expect(find("li", card).textContent).toBe("Python");
  });

  it("keeps size and heading level apart, and offers the flat and ink surfaces", () => {
    const { target } = render(Card, { title: "Ansprechperson", size: "small", level: 3, tone: "flat" });
    expect(find("h3.title-small", target).textContent).toBe("Ansprechperson");
    expect(find("section", target).className).toMatch(/\bpaper-card\b.*\bflat\b/);
    expect(target.querySelector(".ai-tag")).toBeNull();
    expect(target.querySelector(".card-actions")).toBeNull();

    const ink = render(Card, { title: "Nutzung", tone: "ink", ai: true }).target;
    expect(find("section", ink).classList).toContain("ink-card");
    expect(find("section", ink).classList).toContain("on-fill");
    expect(find(".ai-tag", ink).hasAttribute("title")).toBe(false);
  });

  it("shows the empty state instead of the body, and the body when there is no empty state", () => {
    const empty = render(Card, {
      title: "Anforderungen",
      empty: true,
      emptyState: html("<span>Noch keine Anforderungen erkannt.</span>"),
      children: html("<ul class='list'></ul>"),
    }).target;
    expect(find(".card-empty", empty).textContent).toBe("Noch keine Anforderungen erkannt.");
    expect(empty.querySelector(".list")).toBeNull();

    // Without emptyState the body handles empty itself (e.g. an add control beside the empty text).
    const own = render(Card, { title: "Notizen", empty: true, children: html("<p class='own'>Leer</p>") }).target;
    expect(own.querySelector(".card-empty")).toBeNull();
    expect(find(".own", own).textContent).toBe("Leer");
  });
});
