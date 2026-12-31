// Live-update topics, shared by the server, which sends them, and the browser, which re-runs the
// loads that depend on them. A topic names what changed; each maps to the `depends(...)` keys of the loads showing it.
// A page whose load depends on none of them ignores the event (SvelteKit re-runs nothing).

export const LIVE_TOPICS = {
  /** A job's listing, analysis or AI results changed: its page and the Start list (processing, title, fit). */
  job: (id?: number) => (id === undefined ? ["app:overview"] : [`job:${id}`, "app:overview"]),
  /** Only the Start list changed (a job appeared or went away). */
  overview: () => ["app:overview"],
  /** Search-agent suggestions were stored or changed (the Vorschläge page). */
  suggestions: () => ["app:suggestions"],
  /** Notes changed outside the page that wrote them (e.g. an AI reflection). */
  notes: () => ["app:notes"],
  /** Planner entries changed (e.g. dates read from a mail). */
  planner: () => ["app:planner"],
  /** The profile changed (a suggestion or learning run ended, another tab saved). */
  profile: () => ["app:profile"],
} satisfies Record<string, (id?: number) => string[]>;

export type LiveTopic = keyof typeof LIVE_TOPICS;

/** What the browser receives: the topic and, where the topic has one, the id of what changed. */
export interface LiveEvent {
  topic: LiveTopic;
  id?: number;
}

export function isLiveTopic(value: unknown): value is LiveTopic {
  return typeof value === "string" && Object.hasOwn(LIVE_TOPICS, value);
}

/** The event from its JSON form (extra fields such as `userId` are dropped), or null for anything malformed. */
export function parseLiveEvent(text: string): LiveEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { topic, id } = value as Record<string, unknown>;
  if (!isLiveTopic(topic)) return null;
  if (id === undefined || id === null) return { topic };
  return typeof id === "number" && Number.isSafeInteger(id) ? { topic, id } : null;
}

/** The load dependencies `event` invalidates. */
export function dependenciesOf(event: LiveEvent): string[] {
  return LIVE_TOPICS[event.topic](event.id);
}
