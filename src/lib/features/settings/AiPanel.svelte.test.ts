// Einstellungen → KI: the usage card in each key situation, and the own model form
// with its write-only key and "Verbindung testen".
import { describe, expect, it, vi } from "vitest";
import type { AiSettings } from "../../server/ai/settings.ts";
import { all, find, render } from "../../ui/test/render.ts";
import AiPanel from "./AiPanel.svelte";

vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }) }));

const preferences = { aiParsing: true, aiMatching: false, detailedSteps: true };
const providers = ["openai", "anthropic", "gemini", "mistral", "openrouter", "ollama"] as const;
const noOwn = { enabled: false, hasKey: false, provider: "", model: "", apiBase: "" };

function settings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    own: noOwn,
    status: { available: true, own: false, left: 75_000, limit: 100_000, resetsAt: new Date("2026-10-25T23:00:00Z") },
    month: { requests: 1, top: [{ label: "Anzeige zusammenfassen", count: 1 }] },
    providers,
    ...overrides,
  };
}

const text = (selector: string) => find(selector).textContent?.replace(/\s+/g, " ").trim();

describe("usage card", () => {
  it("shows the free tokens left this week and when they renew", () => {
    render(AiPanel, { preferences, ai: settings(), form: null });
    expect([text(".usage-count strong"), text(".usage-count span")]).toEqual(["1", "KI-Anfrage"]);
    expect(text(".usage-left")).toBe(
      "Noch 75.000 von 100.000 kostenlosen KI-Tokens diese Woche. Wieder voll am 26.10.2026, 00:00.",
    );
    expect(find<HTMLProgressElement>("progress").value).toBe(75_000);
    expect(all(".usage-top li").map((item) => item.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Anzeige zusammenfassen1",
    ]);
    expect(find<HTMLDetailsElement>("#ai-own").open).toBe(false);
  });

  it("names the own key or the unlimited access instead of the allowance", () => {
    render(AiPanel, {
      preferences,
      ai: settings({ status: { available: true, own: true }, month: { requests: 3, top: [] } }),
      form: null,
    });
    expect(text(".usage-count span")).toBe("KI-Anfragen, über deinen eigenen Schlüssel");
    expect(all(".usage-left")).toEqual([]);
    expect(all(".usage-top")).toEqual([]);
    document.body.innerHTML = "";
    render(AiPanel, {
      preferences,
      ai: settings({ status: { available: true, own: false, admin: true, unlimited: true } }),
      form: null,
    });
    expect(text(".usage-count span")).toBe("KI-Anfrage, ohne Limit freigeschaltet");
  });

  it("asks for an own model when no AI is set up, with the form open", () => {
    render(AiPanel, {
      preferences,
      ai: settings({ status: { available: false, own: false, left: 0, limit: 0, resetsAt: new Date() } }),
      form: null,
    });
    expect(text(".usage-left")).toBe("Die KI ist noch nicht eingerichtet. Trag unten dein eigenes KI-Modell ein.");
    expect(find<HTMLDetailsElement>("#ai-own").open).toBe(true);
  });
});

describe("own model form", () => {
  it("never shows the stored key, offers to delete it, and offers a model test", () => {
    render(AiPanel, {
      preferences,
      ai: settings({ own: { enabled: true, hasKey: true, provider: "mistral", model: "m", apiBase: "" } }),
      form: null,
    });
    expect(find<HTMLInputElement>("#settings-own-provider").value).toBe("mistral");
    expect(find<HTMLInputElement>("#settings-own-api_key").value).toBe("");
    expect(find<HTMLInputElement>("#settings-own-api_key").type).toBe("password");
    expect(find("#settings-own-clear_key")).toBeTruthy();
    expect(all("#settings-own-providers option").map((option) => option.getAttribute("value"))).toEqual([...providers]);
    const test = all<HTMLButtonElement>("#ai-own button").find((button) => button.textContent?.includes("testen"))!;
    expect(test.getAttribute("formaction")).toBe("?/test");
    expect(test.disabled).toBe(false);
  });

  it("without a stored key: no delete box, a draft can be tested before saving", () => {
    render(AiPanel, { preferences, ai: settings(), form: null });
    expect(all("#settings-own-clear_key")).toEqual([]);
    const test = all<HTMLButtonElement>("#ai-own button").find((button) => button.textContent?.includes("testen"))!;
    expect(test.disabled).toBe(false);
    expect(text("#ai-own .more > .text-meta")).toBe("Anbieter, Modell und gegebenenfalls deinen API-Key eintragen.");
  });

  it("opens with the messages and the sent values after a failed save", () => {
    render(AiPanel, {
      preferences,
      ai: settings(),
      form: {
        errors: { __all__: ["Dieser KI-Anbieter oder diese Basis-URL ist nicht freigegeben."] },
        values: { op: "own", provider: "openai", model: "gpt", api_base: "http://x" },
      },
    });
    expect(find<HTMLDetailsElement>("#ai-own").open).toBe(true);
    expect(text("#ai-own .errorlist")).toBe("Dieser KI-Anbieter oder diese Basis-URL ist nicht freigegeben.");
    expect(find<HTMLInputElement>("#settings-own-api_base").value).toBe("http://x");
  });
});
