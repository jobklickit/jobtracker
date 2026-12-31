// Provider plumbing: which destinations are allowed, how a configured
// provider becomes an AI SDK model, and one structured call with its token accounting. No database here.
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, Output, type LanguageModel } from "ai";
import { createOllama } from "ollama-ai-provider-v2";
import { z } from "zod";
import { env } from "../env.ts";
import { taskSignal } from "../queue/signal.ts";

/** A provider, model, key and base URL as stored, the key decrypted. */
export interface ModelConfig {
  provider: string;
  model: string;
  apiKey: string;
  apiBase: string;
}

/** Providers that may be called without an allow-listed base URL, at their public API. */
export const PUBLIC_PROVIDERS: ReadonlySet<string> = new Set([
  "openai",
  "anthropic",
  "gemini",
  "mistral",
  "openrouter",
]);

/** What the provider field suggests. Any other name works with an allow-listed base URL. */
export const PROVIDER_SUGGESTIONS = ["openai", "anthropic", "gemini", "mistral", "openrouter", "ollama"] as const;

export const ENDPOINT_NOT_ALLOWED =
  "Dieser KI-Anbieter oder diese Basis-URL ist nicht freigegeben. Bitte kontaktiere die Administration.";

/**
 * Users must not make the server call arbitrary URLs (SSRF). Checked when settings are saved and again before every
 * call: nothing configured is fine; a public provider without base URL is fine; any base URL, and any other provider
 * (ollama included), only as an exact (provider, URL) pair from LLM_ALLOWED_ENDPOINTS. Returns the message, or null.
 */
export function endpointProblem(provider: string, apiBase: string): string | null {
  if (!provider && !apiBase) return null;
  if (!apiBase && PUBLIC_PROVIDERS.has(provider)) return null;
  // Exact matches only: no hostname suffixes, arbitrary paths, or implicit localhost defaults.
  if (apiBase && (env.llmAllowedEndpoints[provider] ?? []).includes(apiBase)) return null;
  return ENDPOINT_NOT_ALLOWED;
}

/** One attempt per call (`maxRetries: 0`), at most this long. */
export const TIMEOUT_MS = 120_000;

type ModelFactory = (config: ModelConfig) => LanguageModel;
let testFactory: ModelFactory | undefined;

const inTests = () => Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";

/** Test-only hook (ai/fake.ts): every call goes to `factory`'s model instead of a provider. Refused outside tests. */
export function setModelFactoryForTests(factory: ModelFactory | undefined): void {
  if (!inTests()) throw new Error("setModelFactoryForTests is for tests only");
  testFactory = factory;
}

const trim = (url: string) => url.replace(/\/+$/, "");

/** The AI SDK model for a configuration; in tests the fake one (see `setModelFactoryForTests`). */
export function languageModel(config: ModelConfig): LanguageModel {
  if (testFactory) return testFactory(config);
  if (inTests()) throw new Error("No real AI provider in tests: install the fake model from ai/fake.ts");
  return buildModel(config);
}

/**
 * The provider's model, without any network access until it is called. A base URL is the one the old SDKs took
 * (any-llm passed it on): the host root for Anthropic, Mistral, Gemini and Ollama, so the path their API lives under
 * is appended; for OpenAI and every OpenAI-compatible endpoint the URL as entered. A missing key stays empty: no
 * fallback to the server's environment. `fetch` replaces the HTTP client (tests of the request shape).
 */
export function buildModel(config: ModelConfig, fetch?: typeof globalThis.fetch): LanguageModel {
  const { provider, model, apiKey, apiBase } = config;
  const base = trim(apiBase);
  const transport = fetch ? { fetch } : {};
  switch (provider) {
    case "openai":
      return createOpenAI({ apiKey, ...(base ? { baseURL: base } : {}), ...transport }).chat(model);
    case "anthropic":
      return createAnthropic({ apiKey, ...(base ? { baseURL: `${base}/v1` } : {}), ...transport })(model);
    case "gemini":
      return createGoogle({ apiKey, ...(base ? { baseURL: `${base}/v1beta` } : {}), ...transport })(model);
    case "mistral":
      return createMistral({ apiKey, ...(base ? { baseURL: `${base}/v1` } : {}), ...transport })(model);
    case "ollama":
      return createOllama({
        baseURL: `${base}/api`,
        ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
        ...transport,
      })(model);
    default:
      // OpenRouter and every other provider name: an OpenAI-compatible endpoint (allow-listed unless OpenRouter).
      return createOpenAICompatible({
        name: provider,
        baseURL: base || (provider === "openrouter" ? "https://openrouter.ai/api/v1" : ""),
        ...(apiKey ? { apiKey } : {}),
        supportsStructuredOutputs: true,
        includeUsage: true,
        ...transport,
      }).chatModel(model);
  }
}

/** One LLM call as recorded on its usage row. */
export interface CallUsage {
  /** The output schema's name (`JobFields`, …). */
  task: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** The provider reported no usage (or only part of it); the missing part is a byte-based estimate. */
  usageEstimated: boolean;
}

/** One structured request: a single-turn user prompt and the Zod schema its answer must match. */
export interface StructuredCall<S extends z.ZodType> {
  /** The schema's name, recorded as the usage row's `task` (the old Pydantic class name, e.g. `Digest`). */
  name: string;
  schema: S;
  prompt: string;
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function jsonSchema(schema: z.ZodType): unknown {
  try {
    return z.toJSONSchema(schema, { unrepresentable: "any" });
  } catch {
    return {};
  }
}

/**
 * One structured call: one attempt, TIMEOUT_MS at most (less when the running task is cancelled), the answer validated against the schema. Tokens come from the
 * provider; a part it omits is estimated conservatively (prompt: bytes of message and schema + 64; answer: bytes of
 * the result, at least 1) and flagged. Logs provider:model, schema name, duration and prompt length, never prompt
 * text, answer or key. Errors propagate unchanged (provider, timeout, schema mismatch).
 */
export async function structuredCall<S extends z.ZodType>(
  config: ModelConfig,
  call: StructuredCall<S>,
  model: LanguageModel = languageModel(config),
): Promise<{ output: z.output<S>; usage: CallUsage }> {
  const label = `${config.provider}:${config.model} ${call.name}`;
  const started = performance.now();
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1);
  let result;
  try {
    result = await generateText({
      model,
      prompt: call.prompt,
      output: Output.object({ schema: call.schema, name: call.name }),
      maxRetries: 0,
      timeout: TIMEOUT_MS,
      // A cancelled task (its job archived or deleted) stops waiting for the provider.
      abortSignal: taskSignal(),
    });
  } catch (error) {
    console.warn(`llm ${label} failed after ${seconds()}s: ${(error as Error)?.name ?? typeof error}`);
    throw error;
  }
  const output = result.output as z.output<S>;
  console.info(`llm ${label} ${seconds()}s, ${call.prompt.length} prompt chars`);
  let promptTokens = result.usage.inputTokens;
  let completionTokens = result.usage.outputTokens;
  const usageEstimated = promptTokens === undefined || completionTokens === undefined;
  promptTokens ??= bytes({ messages: [{ role: "user", content: call.prompt }], schema: jsonSchema(call.schema) }) + 64;
  completionTokens ??= Math.max(1, bytes(output));
  if (usageEstimated) console.info(`llm ${label} token usage estimated: provider omitted usage`);
  return {
    output,
    usage: {
      task: call.name,
      provider: config.provider,
      model: config.model,
      promptTokens,
      completionTokens,
      usageEstimated,
    },
  };
}

/** The connection test: the smallest real call through the same path. Returns the seconds it took. */
export async function ping(config: ModelConfig): Promise<number> {
  const started = performance.now();
  const { output } = await structuredCall(config, {
    name: "Ping",
    schema: z.object({ ok: z.boolean() }),
    prompt: 'Reply with {"ok": true}.',
  });
  if (!output.ok) throw new Error("Model did not confirm the test");
  return (performance.now() - started) / 1000;
}
