import { closeDb, getDb } from "../src/lib/server/db/client.ts";
import { runMigrations } from "../src/lib/server/db/migrate.ts";

await runMigrations(getDb());
await closeDb();
console.log("migrations applied");
