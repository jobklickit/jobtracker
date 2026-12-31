// Sending a live update. A task that changes something a page shows calls `notify` with the
// owner and the topic; the web process's listener passes it to that user's open tabs.
import { sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import type { LiveEvent, LiveTopic } from "../../live/topics.ts";

/** The one Postgres channel all live updates travel on. */
export const CHANNEL = "jobklickit_live";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface Notification {
  userId: number;
  topic: LiveTopic;
  /** The id of what changed, where the topic has one (`job` → the job id). */
  id?: number;
}

/** The payload on the channel: the owner and the event the browser gets. */
export interface Envelope extends LiveEvent {
  userId: number;
}

/**
 * Tells `userId`'s open pages that `topic` changed. Inside a transaction Postgres holds the notification until the
 * commit (and drops it on rollback), so call it in the transaction that writes the change; identical notifications
 * of one transaction are sent once.
 */
export async function notify(db: Db | Tx, { userId, topic, id }: Notification): Promise<void> {
  const envelope: Envelope = id === undefined ? { userId, topic } : { userId, topic, id };
  await db.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify(envelope)})`);
}
