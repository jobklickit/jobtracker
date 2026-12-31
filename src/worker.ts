// The worker process: consumes the queue and runs recurring schedules. Same image as `web`, different command.
import { closeDb } from "./lib/server/db/client.ts";
import { stopBoss, work } from "./lib/server/queue/boss.ts";
import "./lib/server/queue/register.ts";

await work();
console.log("worker started");

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`worker stopping (${signal}); letting running tasks finish`);
  await stopBoss({ graceful: true });
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
