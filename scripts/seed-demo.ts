// (Re)creates the demo account. Usage: bun scripts/seed-demo.ts [--email demo@example.com] [--password demo] [--force]
import { parseArgs } from "node:util";
import { closeDb, getDb } from "../src/lib/server/db/client.ts";
import { seedDemo } from "../src/lib/server/features/accounts/demo.ts";

const { values } = parseArgs({
  options: {
    email: { type: "string", default: "demo@example.com" },
    password: { type: "string", default: "demo" },
    force: { type: "boolean", default: false },
  },
});

if (process.env.NODE_ENV === "production" && !values.force) {
  console.error("NODE_ENV is production: this looks like production. Pass --force to seed anyway.");
  process.exit(1);
}

const result = await seedDemo(getDb(), { email: values.email, password: values.password });
await closeDb();
console.log(`Demo account ready: ${values.email} / ${values.password} (${result.jobs} jobs)`);
