// Account housekeeping on a schedule (the old worker loop's timed checks): inactivity deletion and expired sessions.
import { getDb } from "../../db/client.ts";
import { defineTask } from "../../queue/boss.ts";
import { deleteExpiredSessions } from "./credentials.ts";
import { deleteInactive } from "./inactivity.ts";

/** Daily at 04:00 Berlin time, after the nightly backup. Logs the count and the ids only. */
export const deleteInactiveAccounts = defineTask<object>({
  name: "accounts-delete-inactive",
  cron: "0 4 * * *",
  async handler() {
    const ids = await deleteInactive(getDb());
    if (ids.length) console.info(`Deleted ${ids.length} inactive accounts: ${ids.join(", ")}`);
  },
});

/** Daily at 03:30 Berlin time: sessions past their expiry. */
export const cleanExpiredSessions = defineTask<object>({
  name: "accounts-delete-expired-sessions",
  cron: "30 3 * * *",
  async handler() {
    await deleteExpiredSessions(getDb());
  },
});
