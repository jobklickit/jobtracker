import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "./accounts.ts";
import { at, between, id, oneOf, ref } from "./columns.ts";

export const AGENT_INTERVALS = [24, 168] as const;
export const AGENT_COMMUTES = ["", "30", "45", "60", "90"] as const;
export const AGENT_NOTIFY = ["instant", "daily", "weekly", "app"] as const;

/** The app's record of a saved search ("Suchagent") at the external job agent. */
export const searchAgents = pgTable(
  "search_agents",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // The external agent's id; null while paused.
    watchId: integer("watch_id"),
    // The saved search, kept here only while paused.
    name: varchar("name", { length: 200 }).notNull().default(""),
    brief: text("brief").notNull().default(""),
    query: text("query").notNull().default(""),
    everyHours: integer("every_hours").notNull().default(24),
    since: at("since"),
    pausedAt: at("paused_at"),
    found: integer("found").notNull().default(0),
    kept: integer("kept").notNull().default(0),
    minFit: smallint("min_fit").notNull().default(0),
    commute: varchar("commute", { length: 8 }).notNull().default(""),
    notify: varchar("notify", { length: 8 }).notNull().default("app"),
    // Hand-set job database parameters, e.g. {"remote_modes": ["remote"]}.
    hand: jsonb("hand").$type<Record<string, unknown>>().notNull().default({}),
    mailedAt: at("mailed_at"),
  },
  (table) => [
    uniqueIndex("one_record_per_watch").on(table.ownerId, table.watchId),
    between("search_agents_min_fit_check", table.minFit, 0, 8),
    // "remote" is a legacy value that old rows may still carry.
    oneOf("search_agents_commute_check", table.commute, [...AGENT_COMMUTES, "remote"]),
    oneOf("search_agents_notify_check", table.notify, AGENT_NOTIFY),
    check("search_agents_every_hours_check", sql`${table.everyHours} > 0`),
  ],
);

/** A job-database hit waiting in Entdecken. Dismissed ones stay so they never return. */
export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobdataId: uuid("jobdata_id").notNull(),
    title: varchar("title", { length: 500 }).notNull().default(""),
    company: varchar("company", { length: 300 }).notNull().default(""),
    location: varchar("location", { length: 300 }).notNull().default(""),
    url: varchar("url", { length: 2000 }).notNull().default(""),
    snippet: text("snippet").notNull().default(""),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    fitReason: varchar("fit_reason", { length: 500 }).notNull().default(""),
    foundAt: at("found_at").notNull().defaultNow(),
    dismissedAt: at("dismissed_at"),
    dismissReason: varchar("dismiss_reason", { length: 500 }).notNull().default(""),
    agentId: ref("agent_id").references(() => searchAgents.id, { onDelete: "set null" }),
    postedAt: at("posted_at"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    commuteMinutes: integer("commute_minutes"),
    // JSON `[address, lat, lon]` of home the estimate was made for (cache key).
    commuteFrom: varchar("commute_from", { length: 500 }).notNull().default(""),
    commuteCheckedAt: at("commute_checked_at"),
    adText: text("ad_text").notNull().default(""),
    // "Auf einen Blick": `{role, points}` once summarised; while its task runs `{requestedAt}` (ISO), after a failure
    // `{error}` (German, shown on the card). Type only: the column stays jsonb.
    glance: jsonb("glance")
      .$type<{ role?: string; points?: string[]; requestedAt?: string; error?: string }>()
      .notNull()
      .default({}),
  },
  (table) => [
    uniqueIndex("suggestions_owner_jobdata_idx").on(table.ownerId, table.jobdataId),
    index("open_suggestions")
      .on(table.ownerId)
      .where(sql`${table.dismissedAt} is null`),
    index("suggestions_owner_found_idx").on(table.ownerId, table.foundAt.desc()),
    // Entdecken's "Ausgeblendet": the dismissed ones, last dismissed first, and their count.
    index("suggestions_owner_dismissed_idx")
      .on(table.ownerId, table.dismissedAt.desc())
      .where(sql`${table.dismissedAt} is not null`),
  ],
);

/** A vote on a listing seen in the browser, saved or not. A vote of 0 deletes the row. */
export const listingFeedback = pgTable(
  "listing_feedback",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    canonicalUrl: varchar("canonical_url", { length: 2000 }).notNull(),
    title: varchar("title", { length: 500 }).notNull().default(""),
    vote: smallint("vote").notNull(),
    updatedAt: at("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("listing_feedback_owner_url_idx").on(table.ownerId, table.canonicalUrl),
    index("listing_feedback_owner_updated_idx").on(table.ownerId, table.updatedAt.desc()),
    check("listing_feedback_vote_check", sql`${table.vote} in (-1, 1)`),
  ],
);

/**
 * A listing find_jobs showed a user's AI assistant (MCP): save_job loads a link in the background only when it is one
 * of these or an open suggestion, so a prompt-injected link is never fetched. Rows older than a month no longer count.
 */
export const offeredListings = pgTable(
  "offered_listings",
  {
    id: id(),
    ownerId: ref("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    canonicalUrl: varchar("canonical_url", { length: 2000 }).notNull(),
    offeredAt: at("offered_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("offered_listings_owner_url_idx").on(table.ownerId, table.canonicalUrl)],
);
