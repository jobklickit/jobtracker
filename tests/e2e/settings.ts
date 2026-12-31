// Ports and the databases of the end-to-end run; read by the config, the global setup and the tests alike.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const port = Number(process.env.E2E_PORT ?? 4517);

export const E2E = {
  port,
  baseUrl: `http://127.0.0.1:${port}`,
  /** The fixture server every job link is fetched from (E2E_FETCH_PORT). */
  listingPort: Number(process.env.E2E_LISTING_PORT ?? port + 1),
  /** Must end in `_e2e`: the server honours E2E_FETCH_PORT only there (env.ts `e2eFetchPort`). */
  database: e2eDatabase(process.env.E2E_POSTGRES_DB ?? "jobklickit_e2e"),
  /** Skip `bun run build` (the build in `build/` is current). */
  skipBuild: Boolean(process.env.E2E_SKIP_BUILD),
  /** Where the servers write every mail instead of sending it (E2E_MAIL_OUTBOX, honoured only on `_e2e` databases). */
  mailOutbox: process.env.E2E_MAIL_OUTBOX ?? join(tmpdir(), `jobklickit-e2e-mails-${port}.jsonl`),
  /** The second server pair for the `ai-*` flows: its own port and database, the only one with the shared model. */
  aiPort: port + 2,
  aiBaseUrl: `http://127.0.0.1:${port + 2}`,
  aiDatabase: e2eDatabase(process.env.E2E_AI_POSTGRES_DB ?? "jobklickit_ai_e2e"),
  /** The shared model the `ai-*` flows call, or null: they are skipped and nothing leaves the machine. */
  ai: sharedModel(),
};

/** The Postgres server both e2e databases live on (the tests reach it too, e.g. to make an account staff). */
export const POSTGRES = {
  host: process.env.POSTGRES_HOST ?? "127.0.0.1",
  port: Number(process.env.POSTGRES_PORT ?? 55433),
  user: process.env.POSTGRES_USER ?? "postgres",
  password: process.env.POSTGRES_PASSWORD ?? "postgres",
};

/** The invitation link both databases start with: the only way to an account (global-setup.ts adds its inviter). */
export const INVITATION = "/invite/e2e";

/** Why the `ai-*` flows are skipped without a model. */
export const NO_AI_KEY =
  "No AI model for the e2e run: set SHARED_LLM_PROVIDER, SHARED_LLM_MODEL and SHARED_LLM_API_KEY " +
  "(environment, else .env) to run the ai-* flows";

function e2eDatabase(name: string): string {
  if (!name.endsWith("_e2e")) throw new Error(`E2E_POSTGRES_DB must end in "_e2e" (got "${name}"); it is recreated`);
  return name;
}

/** `KEY=value` lines of the app's .env (no expansion; quotes around the value are dropped). */
function dotenv(): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(resolve(import.meta.dirname, "../../.env"), "utf8");
  } catch {
    return {};
  }
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]!] = match[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return values;
}

/**
 * SHARED_LLM_* from the environment, a variable that is not set there from .env. Set but empty (`SHARED_LLM_API_KEY=`)
 * counts: no key, no AI flows. A base URL is passed on with LLM_ALLOWED_ENDPOINTS, which must allow it.
 */
function sharedModel() {
  const file = dotenv();
  const value = (name: string) => (process.env[name] ?? file[name] ?? "").trim();
  const provider = value("SHARED_LLM_PROVIDER");
  const model = value("SHARED_LLM_MODEL");
  const apiKey = value("SHARED_LLM_API_KEY");
  if (!provider || !model || !apiKey) return null;
  return { provider, model, apiKey, apiBase: value("SHARED_LLM_API_BASE"), allowed: value("LLM_ALLOWED_ENDPOINTS") };
}
