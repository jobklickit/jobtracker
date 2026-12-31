// The stored AI configurations: a user's own model, the one shared
// model, and the staff routes per task group. Keys are decrypted only here, right before use, and checked against
// the endpoint allow-list every time.
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { env } from "../env.ts";
import { llmSettings, llmTaskRoutes } from "../db/schema/index.ts";
import type { TaskGroup } from "./actions.ts";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import { modelId } from "./model-id.ts";
import { endpointProblem, PUBLIC_PROVIDERS, type ModelConfig } from "./providers.ts";

export const ROUTE_KEY_REQUIRED = "Für diesen Anbieter ist ein eigener API-Key für das Aufgabenmodell erforderlich.";

type SettingsRow = typeof llmSettings.$inferSelect;
type RouteRow = typeof llmTaskRoutes.$inferSelect;

/** A configuration is usable once provider and model are set. */
export const isEnabled = (row: { provider: string; model: string } | undefined | null): boolean =>
  Boolean(row?.provider && row.model);

/** Thrown when a stored configuration may not be used as it is: the message is for the person who configured it. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export async function ownSettings(db: Db, userId: number): Promise<SettingsRow | undefined> {
  const [row] = await db.select().from(llmSettings).where(eq(llmSettings.userId, userId));
  return row;
}

/** The shared model is set through SHARED_LLM_* (env.ts) and cannot be edited in /admin/ai. */
export const sharedFromEnv = (): boolean => env.sharedLlm !== null;

let envKey: { plain: string; stored: string } | null = null;

/** The environment's key in the stored (encrypted) form, encrypted once per value. */
function storedEnvKey(plain: string): string {
  if (!plain) return "";
  if (envKey?.plain !== plain) envKey = { plain, stored: encryptSecret(plain) };
  return envKey.stored;
}

/**
 * The shared row (`user_id` null), created empty on first use like the old `LLMSettings.shared()`. With SHARED_LLM_*
 * set, provider, model, key and base URL come from the environment instead of the row.
 */
export async function sharedSettings(db: Db): Promise<SettingsRow> {
  let [row] = await db.select().from(llmSettings).where(isNull(llmSettings.userId));
  if (!row) {
    await db.insert(llmSettings).values({}).onConflictDoNothing();
    [row] = await db.select().from(llmSettings).where(isNull(llmSettings.userId));
    if (!row) throw new Error("shared AI settings missing");
  }
  const fromEnv = env.sharedLlm;
  if (!fromEnv) return row;
  return { ...row, ...fromEnv, apiKey: storedEnvKey(fromEnv.apiKey) };
}

/** The enabled route of a task group, if any. */
export async function enabledRoute(db: Db, group: TaskGroup): Promise<RouteRow | undefined> {
  const [row] = await db
    .select()
    .from(llmTaskRoutes)
    .where(and(eq(llmTaskRoutes.task, group), eq(llmTaskRoutes.enabled, true)));
  return row;
}

/** Any enabled route with provider and model (status without a task group). */
export async function anyEnabledRoute(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ id: llmTaskRoutes.id })
    .from(llmTaskRoutes)
    .where(and(eq(llmTaskRoutes.enabled, true), ne(llmTaskRoutes.provider, ""), ne(llmTaskRoutes.model, "")))
    .limit(1);
  return Boolean(row);
}

function checkEndpoint(provider: string, apiBase: string): void {
  const problem = endpointProblem(provider, apiBase);
  if (problem) throw new ConfigError(problem);
}

/** An own or the shared configuration, ready for a call. */
export function settingsConfig(row: Pick<SettingsRow, "provider" | "model" | "apiBase" | "apiKey">): ModelConfig {
  checkEndpoint(row.provider, row.apiBase);
  return { provider: row.provider, model: modelId(row), apiKey: decryptSecret(row.apiKey), apiBase: row.apiBase };
}

/**
 * A route's configuration. Without its own key it takes the shared key, but only for the same provider and base URL;
 * a public provider without base URL then still needs one.
 */
export function routeConfig(route: Pick<RouteRow, "provider" | "model" | "apiKey" | "apiBase">, shared: SettingsRow) {
  checkEndpoint(route.provider, route.apiBase);
  let apiKey = decryptSecret(route.apiKey);
  if (!apiKey && shared.provider === route.provider && shared.apiBase === route.apiBase)
    apiKey = decryptSecret(shared.apiKey);
  if (!apiKey && PUBLIC_PROVIDERS.has(route.provider) && !route.apiBase) throw new ConfigError(ROUTE_KEY_REQUIRED);
  return { provider: route.provider, model: modelId(route), apiKey, apiBase: route.apiBase } satisfies ModelConfig;
}

/** The value to store for a write-only key field: `clear` deletes it, empty keeps it, anything else replaces it. */
export function nextKey(stored: string, entered: string, clear: boolean): string {
  if (clear) return "";
  return entered ? encryptSecret(entered) : stored;
}
