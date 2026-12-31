/**
 * The test double for every AI call (no test calls a real model). Built on the AI SDK's
 * MockLanguageModelV4, so the real path runs: structured output parsing, token usage, usage rows, budgets.
 *
 * ```ts
 * const fake = useFakeModel(); // in beforeEach; removeFakeModel() in afterEach
 * fake.answer({ role: "Du entwickelst …", key_passages: [] }, { input: 20, output: 5 });
 * fake.fail(new Error("provider down"));            // the next call throws this
 * fake.raw('{"wrong": "schema"}');                   // an answer that does not match the schema
 * await digest(ctx, job);
 * expect(fake.calls[0]).toMatchObject({ name: "Digest", config: { provider: "mistral", model: "shared" } });
 * ```
 *
 * Answers are used in order, one per call; `respond` answers calls when none is queued. A call with nothing queued
 * and no responder fails the test.
 */
import { MockLanguageModelV4 } from "ai/test";
import { setModelFactoryForTests, type ModelConfig } from "./providers.ts";

/** Tokens the fake provider reports; `null` = it reports none (the layer then estimates). */
export type FakeUsage = { input?: number; output?: number } | null;

/** One call the code under test made. */
export interface FakeCall {
  /** The configuration it was routed to, key decrypted. */
  config: ModelConfig;
  /** The schema's name (usage `task`). */
  name: string | undefined;
  /** The JSON schema sent to the provider. */
  schema: unknown;
  /** The user prompt. */
  prompt: string;
}

type Step = { text: string; usage: FakeUsage } | { error: unknown };

export class FakeModel {
  readonly calls: FakeCall[] = [];
  private readonly steps: Step[] = [];
  private responder: ((call: FakeCall) => unknown) | undefined;

  /** The next call answers `output` (as JSON), reporting `usage` (default 10 prompt, 5 completion tokens). */
  answer(output: unknown, usage: FakeUsage = { input: 10, output: 5 }): this {
    this.steps.push({ text: JSON.stringify(output), usage });
    return this;
  }

  /** The next call answers this text as it is (invalid JSON, a schema mismatch). */
  raw(text: string, usage: FakeUsage = { input: 10, output: 5 }): this {
    this.steps.push({ text, usage });
    return this;
  }

  /** The next call fails with `error` (a provider error, a timeout). */
  fail(error: unknown = new Error("provider failed")): this {
    this.steps.push({ error });
    return this;
  }

  /** Answers every call that finds nothing queued. */
  respond(handler: (call: FakeCall) => unknown): this {
    this.responder = handler;
    return this;
  }

  /** The AI SDK model for one configuration; every call is recorded on `calls`. */
  model(config: ModelConfig): MockLanguageModelV4 {
    return new MockLanguageModelV4({
      provider: config.provider,
      modelId: config.model,
      doGenerate: async (options) => {
        const format = options.responseFormat;
        const call: FakeCall = {
          config,
          name: format?.type === "json" ? format.name : undefined,
          schema: format?.type === "json" ? format.schema : undefined,
          prompt: options.prompt
            .flatMap((message) =>
              Array.isArray(message.content)
                ? message.content.map((part) => (part.type === "text" ? part.text : ""))
                : [message.content],
            )
            .join("\n"),
        };
        this.calls.push(call);
        let step = this.steps.shift();
        if (!step && this.responder)
          step = { text: JSON.stringify(this.responder(call)), usage: { input: 10, output: 5 } };
        if (!step) throw new Error(`FakeModel: no answer programmed for call ${this.calls.length} (${call.name})`);
        if ("error" in step) throw step.error;
        return {
          content: [{ type: "text", text: step.text }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: step.usage?.input, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: step.usage?.output, text: undefined, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
  }
}

/** Routes every AI call of this test process to a new fake model and returns it. */
export function useFakeModel(): FakeModel {
  const fake = new FakeModel();
  setModelFactoryForTests((config) => fake.model(config));
  return fake;
}

/** Back to "no model": a call then fails loudly instead of reaching a provider. */
export function removeFakeModel(): void {
  setModelFactoryForTests(undefined);
}
