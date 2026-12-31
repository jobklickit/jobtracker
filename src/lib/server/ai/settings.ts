// Einstellungen → KI: the user's own
// model with its write-only key, the connection test, and what the page shows about AI. No key value ever leaves.
import { modelSettings } from "../../schemas/ai.ts";
import type { Ctx } from "../context.ts";
import { llmSettings } from "../db/schema/index.ts";
import { parse, ValidationError } from "../errors.ts";
import { aiStatus, type AiStatus } from "./client.ts";
import { ConfigError, isEnabled, nextKey, ownSettings, settingsConfig } from "./config.ts";
import { aiFailureMessage } from "./errors.ts";
import { endpointProblem, ping, PROVIDER_SUGGESTIONS, type ModelConfig } from "./providers.ts";
import { usageMonth, type UsageMonth } from "./usage.ts";

export const MODEL_REQUIRED = "Bitte Anbieter und Modell für den Test eintragen.";

export interface OwnModel {
  enabled: boolean;
  /** A key is stored; its value never leaves the server. */
  hasKey: boolean;
  provider: string;
  model: string;
  apiBase: string;
}

export interface AiSettings {
  own: OwnModel;
  status: AiStatus;
  month: UsageMonth;
  providers: readonly string[];
}

/** What Einstellungen → KI shows. */
export async function aiSettings(ctx: Ctx): Promise<AiSettings> {
  const [row, status, month] = await Promise.all([ownSettings(ctx.db, ctx.user.id), aiStatus(ctx), usageMonth(ctx)]);
  return {
    own: {
      enabled: isEnabled(row),
      hasKey: Boolean(row?.apiKey),
      provider: row?.provider ?? "",
      model: row?.model ?? "",
      apiBase: row?.apiBase ?? "",
    },
    status,
    month,
    providers: PROVIDER_SUGGESTIONS,
  };
}

/**
 * "Eigenes KI-Modell" speichern. Empty provider and model switch the own model off. The key is write-only: empty
 * keeps the stored one, `clear_key` deletes it. Provider and base URL must pass the endpoint allow-list.
 */
export async function saveOwnModel(ctx: Ctx, input: unknown): Promise<void> {
  const values = parse(modelSettings, input);
  const problem = endpointProblem(values.provider, values.api_base);
  if (problem) throw ValidationError.of("__all__", problem);
  const stored = await ownSettings(ctx.db, ctx.user.id);
  const fields = {
    provider: values.provider,
    model: values.model,
    apiBase: values.api_base,
    apiKey: nextKey(stored?.apiKey ?? "", values.api_key, values.clear_key),
  };
  await ctx.db
    .insert(llmSettings)
    .values({ userId: ctx.user.id, ...fields })
    .onConflictDoUpdate({ target: llmSettings.userId, set: fields });
}

type StoredModel = Pick<typeof llmSettings.$inferSelect, "provider" | "model" | "apiBase" | "apiKey">;

/** Test the posted draft without storing it. A saved key belongs only to its original endpoint. */
export function testTarget(stored: StoredModel | undefined, input?: unknown): StoredModel {
  if (input === undefined) {
    if (!stored || !isEnabled(stored)) throw ValidationError.of("__all__", MODEL_REQUIRED);
    return stored;
  }
  const values = parse(modelSettings, input);
  if (!isEnabled(values)) throw ValidationError.of("__all__", MODEL_REQUIRED);
  const same = stored?.provider === values.provider && stored.apiBase === values.api_base;
  return {
    provider: values.provider,
    model: values.model,
    apiBase: values.api_base,
    apiKey: nextKey(same ? stored.apiKey : "", values.api_key, values.clear_key),
  };
}

/** A real structured model response is required. Never echo the provider's error body or the key. */
export async function connectionTest(resolve: () => ModelConfig): Promise<string> {
  let name = "";
  try {
    const config = resolve();
    name = `${config.provider}:${config.model}`;
    const seconds = await ping(config);
    return `${name} hat in ${seconds.toFixed(1).replace(".", ",")} s korrekt geantwortet.`;
  } catch (error) {
    if (error instanceof ConfigError) throw ValidationError.of("__all__", error.message);
    const kind = error instanceof Error ? error.name : typeof error;
    console.warn(`connection test failed for ${name} (${kind})`);
    throw ValidationError.of("__all__", aiFailureMessage(error, `Keine gültige Antwort von ${name} (${kind}).`));
  }
}

/** "Verbindung testen" for the own model; never changes settings and is not metered. */
export async function testOwnModel(ctx: Ctx, input?: unknown): Promise<string> {
  const target = testTarget(await ownSettings(ctx.db, ctx.user.id), input);
  return connectionTest(() => settingsConfig(target));
}
