import { expect, it } from "vitest";
import { aiFailureMessage, describeAiError } from "../src/lib/server/ai/errors.ts";
import { modelId } from "../src/lib/server/ai/model-id.ts";

it("translates the direct Haiku ID only for the public OpenRouter endpoint", () => {
  const config = { provider: "openrouter", model: "claude-haiku-5-5", apiBase: "" };
  expect(modelId(config)).toBe("anthropic/claude-haiku-5.5");
  expect(modelId({ ...config, provider: "anthropic" })).toBe(config.model);
  expect(modelId({ ...config, apiBase: "https://proxy.example" })).toBe(config.model);
  expect(modelId({ ...config, model: "other/model" })).toBe("other/model");
});

it("reports an invalid model without exposing the provider response", () => {
  const error = Object.assign(new Error("private is not a valid model ID"), {
    name: "AI_APICallError",
    statusCode: 400,
  });
  expect(aiFailureMessage(error, "fallback")).toContain("Modell-ID");
  expect(aiFailureMessage(error, "fallback")).not.toContain("private");
  expect(describeAiError(error)).toBe("AI_APICallError (HTTP 400)");
  expect(aiFailureMessage(new Error("private"), "fallback")).toBe("fallback");
});

it("tests the draft model and keeps stored keys scoped to the saved endpoint", async () => {
  const { testTarget } = await import("../src/lib/server/ai/settings.ts");
  const saved = { provider: "openrouter", model: "saved", apiBase: "", apiKey: "stored" };
  const draft = { provider: "openrouter", model: "draft" };
  expect(testTarget(saved, draft)).toEqual({ ...saved, model: "draft" });
  expect(testTarget(saved, { ...draft, provider: "anthropic" }).apiKey).toBe("");
  expect(testTarget(saved, { ...draft, api_base: "https://proxy.example" }).apiKey).toBe("");
  expect(testTarget(saved, { ...draft, clear_key: "on" }).apiKey).toBe("");
  expect(testTarget(undefined, draft).model).toBe("draft");
  expect(saved.model).toBe("saved");
});
