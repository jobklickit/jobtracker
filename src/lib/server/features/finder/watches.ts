// Saved searches ("Suchagenten"). Running ones live at the job agent; the app keeps a
// record per watch for its counts and settings. The agent has no pause and no update, so the app emulates both: a
// paused agent is deleted there and kept in its record until it is resumed (saved anew); an edit saves a new watch
// and deletes the old one.
import { and, count, eq, isNotNull } from "drizzle-orm";
import { watchInput } from "../../../schemas/finder.ts";
import type { Ctx } from "../../context.ts";
import { searchAgents } from "../../db/schema/index.ts";
import { parse, ValidationError } from "../../errors.ts";
import { addWatch, agentEnabled, listWatches, removeWatch, type AgentWatch } from "../../integrations/agent.ts";
import { HttpError, pyUrlencode } from "../../integrations/http.ts";
import {
  AGENT_DOWN,
  AGENT_GONE,
  AGENT_LIMIT,
  AGENT_NEEDS_SEARCH,
  AGENT_REFUSED,
  AGENTS_OFF,
  agentChoice,
  EVERY,
  fromJobdata,
  handShown,
  INVALID,
  pyInt,
  withHand,
  type AgentChoice,
  type FinderQuery,
} from "./rules.ts";
import { buildQuery, finderProfile } from "./search.ts";

type Fields = Record<string, unknown>;
type AgentRecord = typeof searchAgents.$inferSelect;

/** A page's value as text; absent or null is "" (the old JSON client always sent strings). */
const str = (value: unknown) => (value === undefined || value === null ? "" : String(value));
/** A page's id, or null when none was sent. */
const given = (value: unknown) => str(value) !== "";

class Invalid extends Error {}

function int(value: unknown): number {
  const number = pyInt(value);
  if (number === null) throw new Invalid();
  return number;
}

function choose(fields: Fields, record?: AgentRecord): AgentChoice {
  const chosen = agentChoice(
    fields,
    record && {
      minFit: record.minFit,
      commute: record.commute,
      notify: record.notify as AgentChoice["notify"],
      hand: record.hand,
    },
  );
  if (!chosen) throw ValidationError.of("__all__", INVALID);
  return chosen;
}

const stored = (chosen: AgentChoice) => ({
  minFit: chosen.minFit,
  commute: chosen.commute,
  notify: chosen.notify,
  hand: chosen.hand,
});

/** The agent's 400 as the user's error: its per-user limit; anything else it refuses is a bug on this side. */
function refusal(error: HttpError): ValidationError {
  return ValidationError.of("__all__", error.body.slice(0, 200).includes("at most") ? AGENT_LIMIT : AGENT_REFUSED);
}

/**
 * The query string an agent saves: the search (without the hand-set filters it had before, `oldHand`), else one
 * built from the user's words (AI, or the words as they are), with the hand-set filters on top.
 */
async function agentQuery(ctx: Ctx, search: string, brief: string, chosen: AgentChoice, oldHand: FinderQuery = {}) {
  const queryPart = search.includes("?") ? search.slice(search.indexOf("?") + 1).split("#")[0]! : "";
  let params = fromJobdata(queryPart || search);
  if (!Object.keys(params).length && brief) params = (await buildQuery(ctx, brief)).query;
  // An old commute's radius goes with it.
  const gone = new Set([...Object.keys(oldHand), ...(oldHand.commute ? ["radius_km"] : [])]);
  params = Object.fromEntries(Object.entries(params).filter(([k]) => !gone.has(k)));
  if (!Object.keys(params).length) return "";
  const { city } = await finderProfile(ctx.db, ctx.user.id);
  return pyUrlencode(withHand(params, { ...chosen.hand, commute: chosen.commute }, city));
}

/** Saves a search as a new watch at the agent. Paused agents count toward its limit of 5 too. */
async function newWatch(ctx: Ctx, fields: Fields, chosen: AgentChoice, oldHand: FinderQuery = {}) {
  const brief = str(fields.wish).trim().slice(0, 1000);
  const query = await agentQuery(ctx, str(fields.search).slice(0, 4000), brief, chosen, oldHand);
  const everyHours = int(fields.every_hours || 24);
  if (!query || !(everyHours in EVERY)) throw ValidationError.of("__all__", AGENT_NEEDS_SEARCH);
  const name = str(fields.name).trim().slice(0, 200) || brief.slice(0, 200) || "Suchagent";
  const [paused] = await ctx.db
    .select({ n: count() })
    .from(searchAgents)
    .where(and(eq(searchAgents.ownerId, ctx.user.id), isNotNull(searchAgents.pausedAt)));
  if (paused?.n && paused.n + (await listWatches(ctx.user.id)).length >= 5)
    throw ValidationError.of("__all__", AGENT_LIMIT);
  let created: Partial<AgentWatch>;
  try {
    created = await addWatch(ctx.user.id, name, query, everyHours, brief);
  } catch (error) {
    if (error instanceof HttpError && error.status === 400) throw refusal(error);
    throw error;
  }
  return { notice: `Suchagent „${name}“ sucht ab jetzt ${EVERY[everyHours]} und legt neue Stellen hier ab.`, created };
}

const createdId = (created: Partial<AgentWatch>) =>
  typeof created?.id === "number" && Number.isInteger(created.id) ? created.id : null;

/** The record of a watch, created or updated with the sheet's settings. */
async function keepRecord(ctx: Ctx, watchId: number, chosen: AgentChoice): Promise<void> {
  await ctx.db
    .insert(searchAgents)
    .values({ ownerId: ctx.user.id, watchId, ...stored(chosen) })
    .onConflictDoUpdate({ target: [searchAgents.ownerId, searchAgents.watchId], set: stored(chosen) });
}

async function add(ctx: Ctx, fields: Fields): Promise<string> {
  const chosen = choose(fields);
  const { notice, created } = await newWatch(ctx, fields, chosen);
  const id = createdId(created);
  if (id !== null) await keepRecord(ctx, id, chosen);
  return notice;
}

async function pausedRecord(ctx: Ctx, fields: Fields): Promise<AgentRecord> {
  const id = int(fields.agent);
  const [record] = await ctx.db
    .select()
    .from(searchAgents)
    .where(and(eq(searchAgents.id, id), eq(searchAgents.ownerId, ctx.user.id), isNotNull(searchAgents.pausedAt)));
  if (!record) throw ValidationError.of("__all__", AGENT_GONE);
  return record;
}

/** A paused agent is only a record here: its changes stay here and reach the agent when it is resumed. */
async function editPaused(ctx: Ctx, fields: Fields): Promise<string> {
  const record = await pausedRecord(ctx, fields);
  const chosen = choose(fields, record);
  const brief = ("wish" in fields ? str(fields.wish) : record.brief).trim().slice(0, 1000);
  const search = str(fields.search).slice(0, 4000) || record.query;
  const query = (await agentQuery(ctx, search, brief, chosen, handShown(record))) || record.query;
  const name =
    str(fields.name || record.name)
      .trim()
      .slice(0, 200) || record.name;
  const everyHours = int(fields.every_hours || record.everyHours);
  if (!(everyHours in EVERY)) throw ValidationError.of("__all__", INVALID);
  await ctx.db
    .update(searchAgents)
    .set({ brief, query, name, everyHours, ...stored(chosen) })
    .where(eq(searchAgents.id, record.id));
  return `Suchagent „${name}“ gespeichert. Er bleibt pausiert.`;
}

async function findWatch(ctx: Ctx, id: number): Promise<AgentWatch> {
  const watch = (await listWatches(ctx.user.id)).find((w) => w.id === id);
  if (!watch) throw ValidationError.of("__all__", AGENT_GONE);
  return watch;
}

/**
 * "Bearbeiten": the changed agent is saved anew and the old one deleted. The new one goes in first, so a failure
 * leaves the old one running; only at the limit the old one goes first (and comes back if the new one is refused).
 * Its record (counts, start date) moves to the new id.
 */
async function edit(ctx: Ctx, fields: Fields): Promise<string> {
  if (!given(fields.id) && given(fields.agent)) return editPaused(ctx, fields);
  const old = await findWatch(ctx, int(fields.id));
  const next: Fields = {
    search: str(fields.search) || old.query,
    wish: "wish" in fields ? fields.wish : (old.brief ?? ""),
    name: fields.name || old.name,
    every_hours: fields.every_hours || old.every_hours,
  };
  const [record] = await ctx.db
    .select()
    .from(searchAgents)
    .where(and(eq(searchAgents.ownerId, ctx.user.id), eq(searchAgents.watchId, old.id)));
  const chosen = choose(fields, record);
  const oldHand = record ? handShown(record) : {};
  let created: Partial<AgentWatch>;
  try {
    ({ created } = await newWatch(ctx, next, chosen, oldHand));
  } catch (error) {
    if (!(error instanceof ValidationError) || !error.fields.__all__?.includes(AGENT_LIMIT)) throw error;
    // At the limit: the old one makes room, and comes back if the new one fails.
    await removeWatch(ctx.user.id, old.id);
    try {
      ({ created } = await newWatch(ctx, next, chosen, oldHand));
    } catch (again) {
      await addWatch(ctx.user.id, old.name, old.query, old.every_hours, old.brief ?? "");
      throw again;
    }
    created = await moveRecord(ctx, old.id, created, chosen);
    return saved(next);
  }
  await removeWatch(ctx.user.id, old.id);
  await moveRecord(ctx, old.id, created, chosen);
  return saved(next);
}

const saved = (next: Fields) => `Suchagent „${str(next.name).trim().slice(0, 200)}“ gespeichert.`;

/** The old watch's record (counts, start date, settings) now belongs to the new watch. */
async function moveRecord(ctx: Ctx, oldId: number, created: Partial<AgentWatch>, chosen: AgentChoice) {
  const id = createdId(created);
  if (id === null) return created;
  await keepRecord(ctx, oldId, chosen);
  await ctx.db
    .update(searchAgents)
    .set({ watchId: id })
    .where(and(eq(searchAgents.ownerId, ctx.user.id), eq(searchAgents.watchId, oldId)));
  return created;
}

/** The agent can't pause: its watch is deleted there and kept in the record until it is resumed. */
async function pause(ctx: Ctx, fields: Fields): Promise<string> {
  const watchId = int(fields.id);
  const old = await findWatch(ctx, watchId);
  const name = old.name.slice(0, 200);
  // The record is only kept if the agent really let go of the watch.
  await ctx.db.transaction(async (tx) => {
    const [record] = await tx
      .insert(searchAgents)
      .values({ ownerId: ctx.user.id, watchId })
      .onConflictDoUpdate({ target: [searchAgents.ownerId, searchAgents.watchId], set: { watchId } })
      .returning();
    await tx
      .update(searchAgents)
      .set({
        watchId: null,
        pausedAt: new Date(),
        name,
        brief: old.brief || "",
        query: old.query,
        everyHours: old.every_hours,
        since: record!.since ?? (old.created_at ? new Date(old.created_at * 1000) : null),
      })
      .where(eq(searchAgents.id, record!.id));
    await removeWatch(ctx.user.id, watchId);
  });
  return `Suchagent „${name}“ pausiert. Er sucht erst wieder, wenn du ihn einschaltest.`;
}

/** Saves a paused agent's search with the agent again; the record keeps its counts and start date. */
async function resume(ctx: Ctx, fields: Fields): Promise<string> {
  const record = await pausedRecord(ctx, fields);
  const created = await addWatch(ctx.user.id, record.name, record.query, record.everyHours, record.brief);
  const id = pyInt(created.id);
  if (id === null) throw new Invalid();
  await ctx.db.update(searchAgents).set({ watchId: id, pausedAt: null }).where(eq(searchAgents.id, record.id));
  return `Suchagent „${record.name}“ sucht wieder ${EVERY[record.everyHours] ?? "regelmäßig"}.`;
}

/** Deletes it; its suggestions stay, unattributed. A paused one exists only here. */
async function remove(ctx: Ctx, fields: Fields): Promise<string> {
  if (!given(fields.id) && given(fields.agent)) {
    const record = await pausedRecord(ctx, fields);
    await ctx.db.delete(searchAgents).where(eq(searchAgents.id, record.id));
    return "Suchagent gelöscht.";
  }
  const watchId = int(fields.id);
  await removeWatch(ctx.user.id, watchId);
  await ctx.db
    .delete(searchAgents)
    .where(and(eq(searchAgents.ownerId, ctx.user.id), eq(searchAgents.watchId, watchId)));
  return "Suchagent gelöscht.";
}

const OPERATIONS = { watch: add, editWatch: edit, pauseWatch: pause, resumeWatch: resume, unwatch: remove };
export type WatchOperation = keyof typeof OPERATIONS;

/**
 * One operation on the user's saved searches; returns the notice. Every refusal is a form-wide ValidationError:
 * the user's mistakes as they are, the agent's 400 as its limit or a refusal, anything else (agent or job database
 * down) as "nicht erreichbar".
 */
export async function watchCommand(ctx: Ctx, operation: WatchOperation, input: unknown): Promise<{ notice: string }> {
  if (!agentEnabled()) throw ValidationError.of("__all__", AGENTS_OFF);
  const fields = parse(watchInput, input);
  try {
    return { notice: await OPERATIONS[operation](ctx, fields) };
  } catch (error) {
    if (error instanceof ValidationError) throw new ValidationError({ __all__: Object.values(error.fields).flat() });
    if (error instanceof Invalid) throw ValidationError.of("__all__", INVALID);
    if (error instanceof HttpError && error.status === 400) throw refusal(error);
    console.error(`Job agent ${operation} failed`, error);
    throw ValidationError.of("__all__", AGENT_DOWN);
  }
}
