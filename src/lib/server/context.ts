import type { Db } from "./db/client.ts";

/** The signed-in user as every query and command sees it. */
export interface SessionUser {
  id: number;
  email: string;
  firstName: string;
  isStaff: boolean;
}

/**
 * Every query and command takes a context (brief rule 3). Owner scoping happens inside the query, using `user.id`;
 * a row that belongs to someone else is indistinguishable from a missing one.
 */
export interface Ctx {
  db: Db;
  user: SessionUser;
}
