// Starts everything the flows need and returns the teardown: a fresh database `jobklickit_e2e` with all migrations,
// the production build (`bun run build`, then `bun build/index.js` with NODE_ENV=production and random secrets), the
// worker, and a fixture server for job links (the safe fetch reaches it only through E2E_FETCH_PORT). No external
// network: no AI provider is configured, so the flows stay away from AI results.
// With a shared model (SHARED_LLM_*, see settings.ts) a second pair, web and worker on E2E.aiPort with the database
// `jobklickit_ai_e2e`, serves the `ai-*` flows: only its AI provider's host bypasses the closed proxy. Every process
// runs with --no-env-file, so the app's .env never configures AI behind the setup's back.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { jobdataAnswer, listingPage } from "./listings.ts";
import { E2E, INVITATION, NO_AI_KEY, POSTGRES } from "./settings.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const BUN = process.env.BUN ?? "bun";

function postgresEnv(database = E2E.database) {
  return {
    POSTGRES_HOST: POSTGRES.host,
    POSTGRES_PORT: String(POSTGRES.port),
    POSTGRES_USER: POSTGRES.user,
    POSTGRES_PASSWORD: POSTGRES.password,
    POSTGRES_DB: database,
  };
}

async function recreateDatabase(database: string): Promise<void> {
  const admin = new pg.Client({ ...POSTGRES, database: "postgres" });
  await admin.connect();
  await admin.query(`drop database if exists "${database}" with (force)`);
  await admin.query(`create database "${database}"`);
  await admin.end();
}

/** Migrates a fresh database and adds the user whose invitation link the flows sign up through. */
async function prepareDatabase(database: string, env: NodeJS.ProcessEnv): Promise<void> {
  await recreateDatabase(database);
  run(["--no-env-file", "scripts/migrate.ts"], env);
  const client = new pg.Client({ ...POSTGRES, database });
  await client.connect();
  await client.query("insert into users (email, invite_key) values ('inviter@example.com', $1)", [
    INVITATION.split("/").at(-1),
  ]);
  await client.end();
}

/** The public API host of each provider the app calls without a base URL (ai/providers.ts PUBLIC_PROVIDERS). */
const PROVIDER_HOSTS: Record<string, string> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  gemini: "generativelanguage.googleapis.com",
  mistral: "api.mistral.ai",
  openrouter: "openrouter.ai",
};

/**
 * The AI pair's environment: the offline one plus the shared model, a weekly allowance no run uses up, and the
 * provider's host exempt from the closed proxy (Bun's fetch, which the AI SDK uses, honours NO_PROXY).
 */
function aiEnv(offline: NodeJS.ProcessEnv, ai: NonNullable<typeof E2E.ai>, uploads: string): NodeJS.ProcessEnv {
  const host = ai.apiBase ? new URL(ai.apiBase).hostname : PROVIDER_HOSTS[ai.provider];
  if (!host) throw new Error(`SHARED_LLM_PROVIDER "${ai.provider}" needs SHARED_LLM_API_BASE for the e2e run`);
  return {
    ...offline,
    ...postgresEnv(E2E.aiDatabase),
    PORT: String(E2E.aiPort),
    ORIGIN: E2E.aiBaseUrl,
    APP_SITE_URL: E2E.aiBaseUrl,
    UPLOADS_DIR: uploads,
    NO_PROXY: `${offline.NO_PROXY},${host}`,
    SHARED_LLM_PROVIDER: ai.provider,
    SHARED_LLM_MODEL: ai.model,
    SHARED_LLM_API_KEY: ai.apiKey,
    ...(ai.apiBase ? { SHARED_LLM_API_BASE: ai.apiBase, LLM_ALLOWED_ENDPOINTS: ai.allowed } : {}),
    SHARED_LLM_FREE_TOKENS: "5000000",
  };
}

/** Runs a step to its end; its output only shows when it fails. */
function run(args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(BUN, args, { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status === 0) return;
  process.stderr.write(`${result.stdout}${result.stderr}`);
  throw new Error(`${BUN} ${args.join(" ")} failed (${result.status ?? result.signal})`);
}

function start(name: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(BUN, ["--no-env-file", ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const log = (chunk: Buffer) => {
    if (process.env.E2E_VERBOSE) process.stderr.write(`[${name}] ${chunk.toString()}`);
  };
  child.stdout?.on("data", log);
  child.stderr?.on("data", (chunk: Buffer) => {
    // Server errors are worth seeing even without E2E_VERBOSE.
    process.stderr.write(`[${name}] ${chunk.toString()}`);
  });
  return child;
}

async function waitForHealth(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the server exited (${child.exitCode})`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`${url} did not answer within 30 s`);
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    child.kill("SIGTERM");
  });
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const uploads = mkdtempSync(join(tmpdir(), "jk-e2e-uploads-"));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...postgresEnv(),
    NODE_ENV: "production",
    PORT: String(E2E.port),
    HOST: "127.0.0.1",
    ORIGIN: E2E.baseUrl,
    APP_SECRET_KEY: randomBytes(32).toString("base64url"),
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
    APP_SITE_URL: E2E.baseUrl,
    UPLOADS_DIR: uploads,
    E2E_FETCH_PORT: String(E2E.listingPort),
    // Mails go to this file (one JSON line each), so a flow can open their links; emptied below.
    E2E_MAIL_OUTBOX: E2E.mailOutbox,
    // Entdecken's job database is the fixture server too; no search agents (AGENT_SECRET unset).
    JOBDATA_URL: `http://127.0.0.1:${E2E.listingPort}`,
    JOBDATA_API_KEY: "e2e",
    // Nothing leaves the machine: Bun's fetch goes through this closed proxy (geocoding, routing, AI providers).
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
    BODY_SIZE_LIMIT: "11M",
    // Many sign-ups and sign-ins from one address within minutes.
    RATELIMIT_ENABLED: "0",
    // adapter-node waits this long (seconds) for open live-update streams when stopped.
    SHUTDOWN_TIMEOUT: "1",
  };

  if (!E2E.ai) process.stderr.write(`${NO_AI_KEY}; skipping them.\n`);
  const aiUploads = E2E.ai ? mkdtempSync(join(tmpdir(), "jk-e2e-ai-uploads-")) : null;
  const ai = E2E.ai && aiUploads ? aiEnv(env, E2E.ai, aiUploads) : null;

  rmSync(E2E.mailOutbox, { force: true });
  await prepareDatabase(E2E.database, env);
  if (ai) await prepareDatabase(E2E.aiDatabase, ai);
  if (!E2E.skipBuild) run(["run", "build"], { ...process.env, NODE_ENV: "production" });

  const listings = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://listing");
    const answer = url.pathname.startsWith("/api/") ? jobdataAnswer(url) : null;
    if (answer) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
    const page = listingPage(url.pathname);
    if (!page) return res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  });
  await new Promise<void>((done) => listings.listen(E2E.listingPort, "127.0.0.1", done));

  const web = start("web", ["build/index.js"], env);
  const worker = start("worker", ["src/worker.ts"], env);
  const children = [web, worker];
  const health = [waitForHealth(`${E2E.baseUrl}/health`, web)];
  if (ai) {
    const aiWeb = start("ai-web", ["build/index.js"], ai);
    children.push(aiWeb, start("ai-worker", ["src/worker.ts"], ai));
    health.push(waitForHealth(`${E2E.aiBaseUrl}/health`, aiWeb));
  }
  try {
    await Promise.all(health);
  } catch (error) {
    await Promise.all(children.map(stop));
    listings.close();
    throw error;
  }

  return async () => {
    await Promise.all(children.map(stop));
    await new Promise((done) => listings.close(done));
    for (const dir of [uploads, aiUploads]) if (dir) rmSync(dir, { recursive: true, force: true });
  };
}
