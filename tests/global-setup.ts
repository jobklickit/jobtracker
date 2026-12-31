// Creates a fresh database for the test run and applies all migrations. Connection settings come from the usual
// POSTGRES_* variables (defaults match `compose.yaml`); the test database name is fixed so a run never touches dev data.
import pg from "pg";

const TEST_DB = process.env.TEST_POSTGRES_DB ?? "jobklickit_test";

export default async function setup() {
  process.env.POSTGRES_HOST ??= "127.0.0.1";
  process.env.POSTGRES_PORT ??= "55433";
  process.env.POSTGRES_USER ??= "postgres";
  process.env.POSTGRES_PASSWORD ??= "postgres";

  const admin = new pg.Client({
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: "postgres",
  });
  await admin.connect();
  await admin.query(`drop database if exists "${TEST_DB}" with (force)`);
  await admin.query(`create database "${TEST_DB}"`);
  await admin.end();
  process.env.POSTGRES_DB = TEST_DB;

  const { getDb, closeDb } = await import("../src/lib/server/db/client.ts");
  const { runMigrations } = await import("../src/lib/server/db/migrate.ts");
  await runMigrations(getDb());
  await closeDb();
}
