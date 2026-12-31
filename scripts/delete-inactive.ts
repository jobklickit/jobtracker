// Deletes accounts inactive for 18 months, with all their data; the worker runs this daily at 04:00.
// Usage: bun scripts/delete-inactive.ts [--dry-run]
import { closeDb, getDb } from "../src/lib/server/db/client.ts";
import { deleteInactive } from "../src/lib/server/features/accounts/inactivity.ts";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--dry-run")) {
  console.error("usage: bun scripts/delete-inactive.ts [--dry-run]   (--dry-run: only list them)");
  process.exit(2);
}
const dryRun = args.includes("--dry-run");

try {
  for (const id of await deleteInactive(getDb(), { dryRun }))
    console.log(`${dryRun ? "would delete" : "deleted"} user ${id}`);
} finally {
  await closeDb();
}
