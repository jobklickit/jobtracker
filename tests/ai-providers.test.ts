// The AI layer without a database:
// providers' request shapes through a recording
// fetch, the endpoint allow-list, Fernet compatibility with the old app, week boundaries and labels.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ACTION_LABELS, TASK_GROUP_LABELS, usageLabel } from "../src/lib/copy/ai.ts";
import { TASK_GROUPS as FORM_TASK_GROUPS } from "../src/lib/schemas/ai.ts";
import { ACTION_GROUPS } from "../src/lib/server/ai/actions.ts";
import { berlinMidnight, resetsAt, weekStart } from "../src/lib/server/ai/budget.ts";
import { decryptSecret, encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { removeFakeModel, useFakeModel } from "../src/lib/server/ai/fake.ts";
import {
  buildModel,
  ENDPOINT_NOT_ALLOWED,
  endpointProblem,
  languageModel,
  ping,
  structuredCall,
  type ModelConfig,
} from "../src/lib/server/ai/providers.ts";
import { TASK_GROUPS } from "../src/lib/server/db/schema/ai.ts";
import vectors from "./fixtures/fernet.json" with { type: "json" };

const Ping = z.object({ ok: z.boolean() });
const CHAT = (usage: object | undefined) => ({
  id: "x",
  object: "chat.completion",
  created: 1,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: '{"ok":true}' }, finish_reason: "stop" }],
  ...(usage ? { usage } : {}),
});
const ANSWERS: Record<string, object> = {
  openai: CHAT({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }),
  mistral: CHAT({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }),
  openrouter: CHAT({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }),
  vllm: CHAT({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }),
  anthropic: {
    id: "x",
    type: "message",
    role: "assistant",
    model: "m",
    content: [{ type: "text", text: '{"ok":true}' }],
    stop_reason: "end_turn",
    usage: { input_tokens: 7, output_tokens: 3 },
  },
  gemini: {
    candidates: [{ content: { parts: [{ text: '{"ok":true}' }], role: "model" }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 },
  },
  ollama: {
    model: "m",
    created_at: "2026-01-01T00:00:00Z",
    message: { role: "assistant", content: '{"ok":true}' },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 7,
    eval_count: 3,
  },
};

/** A fetch that records each request and answers `answer` (no network). */
function recorder(answer: object) {
  const requests: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    requests.push({
      url: String(url),
      body: JSON.parse(String(init.body)),
      headers: Object.fromEntries(new Headers(init.headers as HeadersInit)),
    });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
}

async function call(config: ModelConfig, answer = ANSWERS[config.provider] ?? ANSWERS.openai!) {
  const { fetch, requests } = recorder(answer);
  const result = await structuredCall(
    config,
    { name: "Ping", schema: Ping, prompt: "Frage" },
    buildModel(config, fetch),
  );
  return { result, requests };
}

const config = (provider: string, apiBase = ""): ModelConfig => ({ provider, model: "m", apiKey: "k", apiBase });

describe("providers", () => {
  it.each([
    ["openai", "", "https://api.openai.com/v1/chat/completions"],
    ["openai", "http://trusted-model:8000/v1", "http://trusted-model:8000/v1/chat/completions"],
    ["anthropic", "", "https://api.anthropic.com/v1/messages"],
    ["anthropic", "https://proxy.example", "https://proxy.example/v1/messages"],
    ["gemini", "", "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent"],
    ["mistral", "", "https://api.mistral.ai/v1/chat/completions"],
    ["mistral", "https://mistral.internal/", "https://mistral.internal/v1/chat/completions"],
    ["ollama", "http://ollama:11434", "http://ollama:11434/api/chat"],
    ["openrouter", "", "https://openrouter.ai/api/v1/chat/completions"],
    ["vllm", "http://vllm:8000/v1", "http://vllm:8000/v1/chat/completions"],
  ])("%s with base %j calls %s with the schema and reports tokens", async (provider, apiBase, url) => {
    const { result, requests } = await call(config(provider, apiBase));
    expect(requests).toHaveLength(1); // one attempt
    expect(requests[0]!.url).toBe(url);
    expect(JSON.stringify(requests[0]!.body)).toContain('"properties":{"ok":{"type":"boolean"}}');
    expect(JSON.stringify(requests[0]!.body)).toContain("Frage");
    expect(result).toEqual({
      output: { ok: true },
      usage: { task: "Ping", provider, model: "m", promptTokens: 7, completionTokens: 3, usageEstimated: false },
    });
  });

  it("sends the key the configuration holds, and none at all for a keyless compatible endpoint", async () => {
    const auth = async (cfg: ModelConfig) => {
      const { headers } = (await call(cfg)).requests[0]!;
      return headers.authorization ?? headers["x-api-key"] ?? headers["x-goog-api-key"];
    };
    expect(await auth(config("openai"))).toBe("Bearer k");
    expect(await auth(config("anthropic"))).toBe("k");
    expect(await auth(config("gemini"))).toBe("k");
    expect(await auth({ ...config("vllm", "http://vllm:8000/v1"), apiKey: "" })).toBeUndefined();
  });

  it("estimates missing usage conservatively and flags it; reported zeros stay", async () => {
    const missing = await call(config("vllm", "http://vllm:8000/v1"), CHAT(undefined));
    expect(missing.result.usage.usageEstimated).toBe(true);
    expect(missing.result.usage.promptTokens).toBeGreaterThan(Buffer.byteLength("Frage") + 64);
    expect(missing.result.usage.completionTokens).toBe(Buffer.byteLength('{"ok":true}'));
    const zero = await call(config("openai"), CHAT({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }));
    expect(zero.result.usage).toMatchObject({ promptTokens: 0, completionTokens: 0, usageEstimated: false });
  });

  it("fails on an answer that does not match the schema", async () => {
    const wrong = { ...CHAT({ prompt_tokens: 1, completion_tokens: 1 }) };
    wrong.choices = [
      { index: 0, message: { role: "assistant", content: '{"wrong":"schema"}' }, finish_reason: "stop" },
    ];
    await expect(call(config("openai"), wrong)).rejects.toThrow();
  });

  it("never reaches a real provider in tests", () => {
    removeFakeModel();
    expect(() => languageModel(config("openai"))).toThrow(/No real AI provider in tests/);
  });
});

describe("fake model", () => {
  afterEach(removeFakeModel);

  it("only passes the connection test when the selected model returns the expected answer", async () => {
    const fake = useFakeModel().answer({ ok: false }).raw("not JSON").answer({ ok: true });
    const target = { ...config("openrouter"), model: "anthropic/claude-haiku-5.5" };
    await expect(ping(target)).rejects.toThrow();
    await expect(ping(target)).rejects.toThrow();
    await expect(ping(target)).resolves.toBeGreaterThanOrEqual(0);
    expect(fake.calls).toHaveLength(3);
    for (const call of fake.calls) expect(call).toMatchObject({ name: "Ping", config: target });
  });

  it("answers in order, records the routed configuration, and reports or omits usage", async () => {
    const fake = useFakeModel().answer({ ok: true }, { input: 3, output: 2 }).answer({ ok: false }, null);
    const first = await structuredCall(config("mistral"), { name: "Ping", schema: Ping, prompt: "eins" });
    const second = await structuredCall(config("mistral"), { name: "Ping", schema: Ping, prompt: "zwei" });
    expect(first.output).toEqual({ ok: true });
    expect(first.usage).toMatchObject({ promptTokens: 3, completionTokens: 2, usageEstimated: false });
    expect(second.usage.usageEstimated).toBe(true);
    expect(fake.calls.map((c) => [c.name, c.prompt, c.config.apiKey])).toEqual([
      ["Ping", "eins", "k"],
      ["Ping", "zwei", "k"],
    ]);
    await expect(structuredCall(config("mistral"), { name: "Ping", schema: Ping, prompt: "drei" })).rejects.toThrow(
      /no answer programmed/,
    );
  });

  it("estimates only the part the provider omitted", async () => {
    useFakeModel().answer({ ok: true }, { input: 0 });
    const { usage } = await structuredCall(config("mistral"), { name: "Ping", schema: Ping, prompt: "x" });
    expect(usage).toMatchObject({ promptTokens: 0, usageEstimated: true });
    expect(usage.completionTokens).toBeGreaterThan(0);
  });
});

describe("endpoint allow-list", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.LLM_ALLOWED_ENDPOINTS;
    delete process.env.LLM_ALLOWED_ENDPOINTS;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.LLM_ALLOWED_ENDPOINTS;
    else process.env.LLM_ALLOWED_ENDPOINTS = saved;
  });

  it("refuses arbitrary destinations and implicit local providers", () => {
    for (const [provider, endpoint] of [
      ["openai", "http://127.0.0.1:8000"],
      ["openai", "http://169.254.169.254"],
      ["openai", "https://attacker.example"],
      ["ollama", ""],
    ])
      expect(endpointProblem(provider!, endpoint!)).toBe(ENDPOINT_NOT_ALLOWED);
  });

  it("lets the public providers through without base URL, and an unconfigured account", () => {
    for (const provider of ["openai", "anthropic", "gemini", "mistral", "openrouter"])
      expect(endpointProblem(provider, "")).toBeNull();
    expect(endpointProblem("", "")).toBeNull();
  });

  it("allows only exact, provider-specific pairs", () => {
    process.env.LLM_ALLOWED_ENDPOINTS = '{"ollama": ["http://ollama:11434"]}';
    expect(endpointProblem("ollama", "http://ollama:11434")).toBeNull();
    for (const [provider, endpoint] of [
      ["openai", "http://ollama:11434"],
      ["ollama", "http://ollama:11434/other"],
      ["ollama", "http://ollama:11434@attacker.example"],
    ])
      expect(endpointProblem(provider!, endpoint!)).toBe(ENDPOINT_NOT_ALLOWED);
  });

  it("refuses a malformed operator setting loudly", () => {
    process.env.LLM_ALLOWED_ENDPOINTS = "ollama=http://ollama";
    expect(() => endpointProblem("ollama", "http://ollama")).toThrow(/LLM_ALLOWED_ENDPOINTS/);
  });
});

describe("keys at rest", () => {
  it.each(vectors.cases.filter((item) => item.plaintext))(
    "reads and writes the old app's Fernet tokens byte for byte ($secret)",
    (item) => {
      expect(decryptSecret(item.token, { secret: item.secret })).toBe(item.plaintext);
      const iv = Buffer.from(item.iv, "hex");
      expect(encryptSecret(item.plaintext, { secret: item.secret, time: item.time, iv })).toBe(item.token);
    },
  );

  it("round-trips with a random IV, keeps empty empty, and reads old values as the old app did", () => {
    const stored = encryptSecret("sk-1", { secret: "s" });
    expect(stored.startsWith("gAAAAA")).toBe(true);
    expect(stored).not.toContain("sk-1");
    expect(encryptSecret("sk-1", { secret: "s" })).not.toBe(stored);
    expect(decryptSecret(stored, { secret: "s" })).toBe("sk-1");
    expect(encryptSecret("")).toBe("");
    expect(decryptSecret("")).toBe("");
    // The secret changed: the user enters the key again.
    expect(decryptSecret(stored, { secret: "other" })).toBe("");
    // Stored before encryption existed.
    expect(decryptSecret("sk-plain", { secret: "s" })).toBe("sk-plain");
  });
});

describe("week boundaries", () => {
  const berlin = (iso: string) => new Date(iso);

  it("starts the week Monday 00:00 Berlin and renews after the autumn DST change at local midnight", () => {
    expect(weekStart(berlin("2026-10-25T23:59:59+01:00"))).toBe("2026-10-19");
    expect(weekStart(berlin("2026-10-26T00:00:00+01:00"))).toBe("2026-10-26");
    const reset = resetsAt(weekStart(berlin("2026-10-22T12:00:00+02:00")));
    expect(reset.toISOString()).toBe("2026-10-25T23:00:00.000Z"); // Monday 00:00 at UTC+1
  });

  it("uses the new UTC offset after the spring DST change", () => {
    const reset = resetsAt(weekStart(berlin("2026-03-27T12:00:00+01:00")));
    expect(reset.toISOString()).toBe("2026-03-29T22:00:00.000Z"); // Monday 30 March 00:00 at UTC+2
  });

  it("finds Berlin midnight on any day", () => {
    expect(berlinMidnight("2026-12-01").toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(berlinMidnight("2026-07-01").toISOString()).toBe("2026-06-30T22:00:00.000Z");
  });
});

describe("actions and labels", () => {
  it("keeps every AI feature in its stable task group", () => {
    expect(ACTION_GROUPS).toEqual({
      extract: "capture",
      extract_jobs: "capture",
      extract_cv: "profile",
      suggest_exclusions: "matching",
      learn_exclusions: "matching",
      suggest_fields: "matching",
      rank_titles: "matching",
      job_query: "matching",
      profile_fit: "matching",
      match_wishes: "matching",
      digest: "summary",
      company_brief: "summary",
      cover_letter: "writing",
      rewrite_letter: "writing",
      edit_paragraph: "writing",
      tailor_cv: "writing",
      fill_form: "writing",
      follow_up_mail: "writing",
      interview_prep: "interview",
      workspace_chat: "workspace",
    });
    for (const action of Object.keys(ACTION_GROUPS)) expect(ACTION_LABELS[action]).toBeTruthy();
  });

  it("repeats the database's task groups in the form schema and the labels", () => {
    expect(FORM_TASK_GROUPS).toEqual(TASK_GROUPS);
    expect(Object.keys(TASK_GROUP_LABELS)).toEqual([...TASK_GROUPS]);
  });

  it("labels rows by action, then by schema name, else as a plain request", () => {
    expect(usageLabel("profile_fit", "ProfileFit")).toBe("Profil-Abgleich");
    expect(usageLabel("", "JobList")).toBe("Stellen aus Datei lesen");
    expect(usageLabel("", "ChatReply")).toBe("Chat zur Stelle");
    expect(usageLabel("week_note")).toBe("Wochennotiz");
    expect(usageLabel("", "Unknown")).toBe("KI-Anfrage");
    expect(usageLabel("something_new", "JobFields")).toBe("KI-Anfrage");
  });
});
