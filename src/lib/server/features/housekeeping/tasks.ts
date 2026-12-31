// Cleanup schedules for the shared tables no feature owns: rate limit counters past their window, and idempotency
// keys too old to be retried.
import { getDb } from "../../db/client.ts";
import { deleteExpiredRateLimits } from "../../http/rate-limit.ts";
import { deleteOldIdempotencyKeys } from "../../idempotency.ts";
import { defineTask } from "../../queue/boss.ts";

/** Every 10 minutes: counters whose window ended (the old app deleted them on every hit). */
export const cleanRateLimits = defineTask<object>({
  name: "rate-limits-delete-expired",
  cron: "*/10 * * * *",
  async handler() {
    await deleteExpiredRateLimits(getDb());
  },
});

/** Daily at 03:45 Berlin time: idempotency keys older than seven days. */
export const cleanIdempotencyKeys = defineTask<object>({
  name: "idempotency-keys-delete-old",
  cron: "45 3 * * *",
  async handler() {
    await deleteOldIdempotencyKeys(getDb());
  },
});
