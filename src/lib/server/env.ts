// Configuration comes only from environment variables. Every variable is documented in README.md.

import { resolve } from "node:path";

// Development only (production refuses it): long and random so better-auth's strength checks pass locally.
const DEV_SECRET = "96rXkpAsM6RB6JSSyDRfRySi4kczs0QHd34HPyF32B8m";
const MIN_SECRET_LENGTH = 32;

function text(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

function flag(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function int(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) ? value : fallback;
}

export const env = {
  get postgres() {
    return {
      host: text("POSTGRES_HOST", "127.0.0.1"),
      port: int("POSTGRES_PORT", 5432),
      database: text("POSTGRES_DB", "jobtracker"),
      user: text("POSTGRES_USER", "jobtracker"),
      password: text("POSTGRES_PASSWORD"),
    };
  },
  /** Development mode: mail goes to the console, the dev secret is accepted. */
  get debug() {
    return flag("APP_DEBUG", process.env.NODE_ENV !== "production");
  },
  /**
   * Signs the session cookie, grants and links. Production refuses the development value and anything shorter than 32
   * characters; generate one with `openssl rand -base64 32`.
   */
  get secretKey() {
    const value = text("APP_SECRET_KEY", DEV_SECRET);
    if (!this.debug && (value === DEV_SECRET || value.length < MIN_SECRET_LENGTH))
      throw new Error(`APP_SECRET_KEY must be set to a random value of at least ${MIN_SECRET_LENGTH} characters`);
    return value;
  },
  /** Behind the TLS proxy: secure cookies, client IP from X-Real-IP. */
  get https() {
    return flag("APP_HTTPS", false);
  },
  /** Cookies only over TLS: behind the declared proxy, and always outside development. */
  get secureCookies() {
    return this.https || !this.debug;
  },
  /** The website: the open job search and the docs. */
  get publicSiteUrl() {
    return text("PUBLIC_SITE_URL", "https://jobklick.it").replace(/\/+$/, "");
  },
  /** This app's own address, for absolute links in mails. */
  get appSiteUrl() {
    return text("APP_SITE_URL", "https://app.jobklick.it").replace(/\/+$/, "");
  },
  get mail() {
    const ssl = flag("EMAIL_USE_SSL", false);
    return {
      host: text("EMAIL_HOST"),
      user: text("EMAIL_HOST_USER"),
      password: text("EMAIL_HOST_PASSWORD"),
      ssl,
      tls: !ssl && flag("EMAIL_USE_TLS", true),
      port: int("EMAIL_PORT", ssl ? 465 : 587),
      timeoutSeconds: int("EMAIL_TIMEOUT", 10),
      from: text("DEFAULT_FROM_EMAIL", "jobklick.it <noreply@localhost>"),
    };
  },
  /** Mail can go out: an SMTP host is set, or development prints mails to the console. */
  get mailReady() {
    return Boolean(this.mail.host) || this.debug;
  },
  /** The uploads volume (CVs under `cv/<user id>/`); never served directly. The old app's MEDIA_ROOT. */
  get uploadsDir() {
    return resolve(text("UPLOADS_DIR", "uploads"));
  },
  get feedbackEmail() {
    return text("FEEDBACK_EMAIL");
  },
  get privacyContact() {
    return text("PRIVACY_CONTACT").replaceAll("\\n", "\n");
  },
  get privacyHoster() {
    return text("PRIVACY_HOSTER");
  },
  /**
   * Encrypts users' AI keys at rest (Fernet, key = urlsafe_b64(sha256("llm-api-key:" + secret))). Unset:
   * APP_SECRET_KEY. Set it to the previous secret when APP_SECRET_KEY changes. Changing it makes stored keys
   * unreadable (users enter them again).
   */
  get fieldEncryptionKey() {
    const value = text("FIELD_ENCRYPTION_KEY");
    if (!value) return this.secretKey;
    if (!this.debug && value.length < MIN_SECRET_LENGTH)
      throw new Error(`FIELD_ENCRYPTION_KEY must be at least ${MIN_SECRET_LENGTH} characters`);
    return value;
  },
  /** The rate limits (http/rate-limit.ts); RATELIMIT_ENABLED=0 turns them all off. */
  get rateLimitEnabled() {
    return flag("RATELIMIT_ENABLED", true);
  },
  /** AI calls per user per hour, whoever's key. */
  get aiCallsPerHour() {
    return int("AI_CALLS_PER_HOUR", 120);
  },
  /** Free input + output tokens per user and week on the shared key; renews Monday 00:00 Europe/Berlin. */
  get sharedFreeTokens() {
    return int("SHARED_LLM_FREE_TOKENS", 100_000);
  },
  /**
   * Base URLs an AI provider may be called at, as JSON `{"<provider>": ["<url>", …]}`; exact matches only. A server
   * administrator's trust decision, never user-controlled.
   */
  /**
   * The shared AI model from the environment: SHARED_LLM_PROVIDER and SHARED_LLM_MODEL, with SHARED_LLM_API_KEY and
   * SHARED_LLM_API_BASE. Null while provider and model are unset; set, it replaces the shared model of /admin/ai,
   * which then shows it read-only. The base URL must still be allow-listed (LLM_ALLOWED_ENDPOINTS).
   */
  get sharedLlm(): { provider: string; model: string; apiKey: string; apiBase: string } | null {
    const provider = text("SHARED_LLM_PROVIDER");
    const model = text("SHARED_LLM_MODEL");
    if (!provider && !model) return null;
    if (!provider || !model) throw new Error("SHARED_LLM_PROVIDER and SHARED_LLM_MODEL must be set together");
    return { provider, model, apiKey: text("SHARED_LLM_API_KEY"), apiBase: text("SHARED_LLM_API_BASE") };
  },
  get llmAllowedEndpoints(): Record<string, string[]> {
    const value = text("LLM_ALLOWED_ENDPOINTS", "{}");
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error('LLM_ALLOWED_ENDPOINTS must be JSON like {"ollama": ["http://ollama:11434"]}');
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("LLM_ALLOWED_ENDPOINTS must be a JSON object");
    return Object.fromEntries(
      Object.entries(parsed).map(([provider, urls]) => [
        provider,
        Array.isArray(urls) ? urls.filter((url): url is string => typeof url === "string") : [],
      ]),
    );
  },
  /** The job database (Entdecken's searches): its address and API key. Without a key every search fails. */
  get jobdataUrl() {
    return text("JOBDATA_URL", "https://data.jobklick.it").replace(/\/+$/, "");
  },
  get jobdataApiKey() {
    return text("JOBDATA_API_KEY");
  },
  /** The job agent that runs saved searches ("Suchagenten"). Unset secret: no search agents, its callbacks refuse. */
  get agentUrl() {
    return text("AGENT_URL", "https://agent.jobklick.it").replace(/\/+$/, "");
  },
  get agentSecret() {
    return text("AGENT_SECRET");
  },
  /** openrouteservice key for travel-time estimates; unset = no estimates. */
  get orsApiKey() {
    return text("ORS_API_KEY");
  },
  /** The typst CLI (0.15.1) that renders letter and CV PDFs; a name on PATH or an absolute path. */
  get typstBin() {
    return text("TYPST_BIN", "typst");
  },
  /**
   * The only fonts typst may use besides its embedded ones (Libertinus Serif, New Computer Modern): the folder with
   * Liberation Sans. Unset: `static/fonts`, else the build's `build/client/fonts`.
   */
  get typstFontPath() {
    return text("TYPST_FONT_PATH");
  },
  /** Seconds a PDF may take before typst is stopped. */
  get typstTimeoutSeconds() {
    return int("TYPST_TIMEOUT", 30);
  },
  /**
   * End-to-end tests only (`tests/e2e`): every listing fetch goes to the fixture server on 127.0.0.1 at this port
   * instead of the link's host. Unset (always outside those tests): the public-address check applies. Honoured only
   * on an end-to-end database (name ending in `_e2e`, which tests/e2e/global-setup.ts recreates); set anywhere else,
   * the server refuses to start rather than send every fetch to localhost.
   */
  get e2eFetchPort(): number | undefined {
    const port = int("E2E_FETCH_PORT", 0);
    if (!(port > 0 && port < 65536)) return undefined;
    const database = text("POSTGRES_DB", "jobtracker");
    if (!database.endsWith("_e2e")) {
      throw new Error(
        `E2E_FETCH_PORT is for the end-to-end tests only; POSTGRES_DB "${database}" is not an *_e2e database`,
      );
    }
    return port;
  },
  /**
   * End-to-end tests only: every mail is appended as one JSON line to this file instead of being sent, so a flow can
   * open the link in it (password reset, address confirmation). Honoured only on an end-to-end database, like
   * E2E_FETCH_PORT; set anywhere else, sending any mail fails rather than writing mails (and their links) to disk.
   */
  get e2eMailOutbox(): string | undefined {
    const file = text("E2E_MAIL_OUTBOX");
    if (!file) return undefined;
    const database = text("POSTGRES_DB", "jobtracker");
    if (!database.endsWith("_e2e")) {
      throw new Error(
        `E2E_MAIL_OUTBOX is for the end-to-end tests only; POSTGRES_DB "${database}" is not an *_e2e database`,
      );
    }
    return file;
  },
};
