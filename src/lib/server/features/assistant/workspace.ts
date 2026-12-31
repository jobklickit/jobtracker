// The workspace assistant: read-only, owner-scoped evidence for AI assistants. Two entry
// points, both used by MCP: the paged context (`get_application_context`, no AI) and one grounded answer
// (`ask_assistant`, on the user's AI access). The answer never changes a saved record.
import type { Ctx } from "../../context.ts";
import { workspaceChat, type ChatMessage } from "../../ai/tasks/workspace-chat.ts";
import { ValidationError } from "../../errors.ts";
import { berlinToday } from "../jobs/rules.ts";
import { loadEvidence } from "./evidence.ts";
import {
  boundedContext,
  contextPage,
  MAX_CONTEXT_CHARS,
  pyLen,
  sitePath,
  type BoundedContext,
  type ContextPage,
} from "./rules.ts";

export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

/** One page of everything saved; `query` ranks matching records first (stable for unchanged data). */
export async function applicationContext(
  ctx: Ctx,
  options: { query?: string; offset?: number; limit?: number } = {},
): Promise<ContextPage> {
  return contextPage(await loadEvidence(ctx), options);
}

export interface Source {
  id: string;
  label: string;
  /** Site-relative. */
  url: string;
}

export interface Answer {
  answer: string;
  sources: Source[];
  coverage: BoundedContext["coverage"];
}

const invalid = (message: string) => ValidationError.of("messages", message);

/** The conversation as given: 1–12 turns of 1–4000 characters, the last one the user's. */
function cleanMessages(messages: unknown): ChatMessage[] {
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES)
    throw invalid("Bitte sende eine Unterhaltung mit höchstens 12 Nachrichten.");
  const clean = messages.map((message: unknown) => {
    const { role, text = "" } = (message ?? {}) as { role?: unknown; text?: unknown };
    if (typeof message !== "object" || (role !== "user" && role !== "assistant")) throw invalid("Ungültige Nachricht.");
    if (typeof text !== "string" || !text.trim() || pyLen(text) > MAX_MESSAGE_CHARS)
      throw invalid("Jede Nachricht muss 1 bis 4000 Zeichen enthalten.");
    return { role, text: text.trim() } as ChatMessage;
  });
  if (clean.at(-1)!.role !== "user") throw invalid("Die letzte Nachricht muss eine Frage von dir sein.");
  return clean;
}

/**
 * One answer grounded in the user's records. The model reads a bounded excerpt with its coverage; only sources it
 * actually saw resolve to links. Throws NoAiError when the user has no AI access now.
 */
export async function answer(
  ctx: Ctx,
  messages: unknown,
  { maxChars = MAX_CONTEXT_CHARS }: { maxChars?: number } = {},
): Promise<Answer> {
  const clean = cleanMessages(messages);
  const evidence = await loadEvidence(ctx);
  // Follow-ups such as "Warum?" still need the job named in earlier user turns.
  const query = clean
    .filter((m) => m.role === "user")
    .map((m) => m.text)
    .join(" ");
  const { context, allowed } = boundedContext(evidence.jobs, evidence.records, query, berlinToday(), maxChars);
  const result = await workspaceChat(ctx, context, clean);
  const byId = new Map(evidence.records.filter((r) => allowed.has(r.id)).map((r) => [r.id, r]));
  const sources: Source[] = [];
  for (const id of new Set(result.source_ids)) {
    const record = byId.get(id);
    if (record) sources.push({ id: record.id, label: record.label, url: sitePath(record.url) });
  }
  return { answer: result.answer, sources, coverage: context.coverage };
}
