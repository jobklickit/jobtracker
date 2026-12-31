import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { describeAiError } from "../src/lib/server/ai/errors.ts";

describe("describing a failed AI call", () => {
  it("names an AI SDK error and its status, never the prompt or the provider's text", () => {
    const error = new APICallError({
      message: "Incorrect API key provided: sk-abc…xyz",
      url: "https://api.example/v1/chat",
      requestBodyValues: { messages: [{ role: "user", content: "Mein Lebenslauf …" }] },
      statusCode: 401,
      responseBody: '{"error":"sk-abc…xyz"}',
    });
    expect(describeAiError(error)).toBe("AI_APICallError (HTTP 401)");
  });

  it("keeps the app's own messages", () => {
    expect(describeAiError(new TypeError("kaputt"))).toBe("kaputt");
    expect(describeAiError(new RangeError())).toBe("RangeError");
    expect(describeAiError("x")).toBe("string");
  });
});
