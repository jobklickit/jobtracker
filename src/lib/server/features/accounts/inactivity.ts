// Accounts inactive for 18 months are deleted with all their data, as announced in the privacy notice. No warning
// mail. The worker runs it daily at 04:00 (tasks.ts), `scripts/delete-inactive.ts` by hand.
import { rm, rmdir } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { env } from "../../env.ts";

/** 18 months, as announced in the privacy notice. */
export const INACTIVE_DAYS = 548;

/**
 * The users to delete: not staff or superuser, joined before the cutoff, no web login since (the extension signs in
 * with a token, so it doesn't count), no job saved or changed since, and no AI use since. A request a limit refused
 * (e.g. the worker's) isn't the user's activity.
 */
function inactiveUsers(cutoff: Date) {
  return sql`
    select u.id from users u
    where not u.is_staff and not u.is_superuser and u.created_at < ${cutoff}
      and (u.last_login is null or u.last_login < ${cutoff})
      and not exists (select 1 from jobs j where j.owner_id = u.id and j.updated_at >= ${cutoff})
      and not exists (select 1 from ai_usage a where a.user_id = u.id and a.blocked = '' and a.created_at >= ${cutoff})`;
}

/**
 * Deletes the inactive accounts (or with `dryRun` only lists them) and returns their ids, ascending. Deleting a user
 * removes everything they own through the foreign keys; their CV file is removed from the uploads volume.
 */
export async function deleteInactive(db: Db, { now = new Date(), dryRun = false } = {}): Promise<number[]> {
  const cutoff = new Date(now.getTime() - INACTIVE_DAYS * 24 * 60 * 60 * 1000);
  if (dryRun) {
    const { rows } = await db.execute<{ id: string | number }>(sql`${inactiveUsers(cutoff)} order by u.id`);
    return rows.map((row) => Number(row.id));
  }
  // One statement, so an account that becomes active meanwhile is not deleted. The outer select still sees the
  // profiles the delete cascades to (a data-modifying WITH runs on the statement's snapshot).
  const { rows } = await db.execute<{ id: string | number; cv_path: string | null }>(sql`
    with gone as (delete from users where id in (${inactiveUsers(cutoff)}) returning id)
    select gone.id, p.cv_path from gone left join profiles p on p.user_id = gone.id order by gone.id`);
  for (const row of rows) if (row.cv_path) await removeUpload(row.cv_path);
  return rows.map((row) => Number(row.id));
}

/** Removes an uploaded file (and its folder, once empty). Paths outside the uploads volume are ignored. */
export async function removeUpload(path: string): Promise<void> {
  const root = env.uploadsDir;
  const file = join(root, path);
  const inside = relative(root, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return;
  await rm(file, { force: true });
  if (dirname(file) !== root) await rmdir(dirname(file)).catch(() => undefined);
}
