// Personal API tokens for the browser extension, MCP and REST.
// The key is shown once when issued; only its SHA-256 and last four characters are kept.
// Tokens are issued only from a signed-in browser session, never with a token. A token's scope is `api` (the REST API
// and MCP, sent in the Authorization header) or `mcp` (the MCP tools only; the only kind MCP accepts in its URL, and
// the REST API refuses it). Tokens issued before scopes existed are `api`. Changing or resetting the password keeps
// every token valid; only revoking one or deleting the account ends it.
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import type { Ctx, SessionUser } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { apiTokens, users, type TokenScope } from "../../db/schema/index.ts";
import { NotFoundError, parse } from "../../errors.ts";
import { tokenCreate, tokenRevoke } from "../../../schemas/settings.ts";

/** The name of the token the extension connect page issues. */
export const EXTENSION_TOKEN_NAME = "Browser-Erweiterung";

/** How a key is looked up: SHA-256 hex of the trimmed key (unchanged from the old app, so old tokens keep working). */
export function hashTokenKey(key: string): string {
  return createHash("sha256").update(key.trim()).digest("hex");
}

/** Writes `last_used_at` at most this often, not once per request. */
const LAST_USED_EVERY_MS = 10 * 60 * 1000;

/** A valid token: whose it is and what it opens. */
export interface TokenOwner {
  user: SessionUser;
  scope: TokenScope;
}

/**
 * The active user a personal token belongs to and the token's scope, or null: the REST API's
 * `Token`/`Bearer` header and MCP's header or URL token. The key is looked up by its SHA-256. Callers check the scope.
 */
export async function tokenOwner(db: Db, key: string, now = new Date()): Promise<TokenOwner | null> {
  const [row] = await db
    .select({
      tokenId: apiTokens.id,
      scope: apiTokens.scope,
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      isStaff: users.isStaff,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.keyHash, hashTokenKey(key)), eq(users.isActive, true)));
  if (!row) return null;
  await db
    .update(apiTokens)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(apiTokens.id, row.tokenId),
        or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS))),
      ),
    );
  return { user: { id: row.id, email: row.email, firstName: row.firstName, isStaff: row.isStaff }, scope: row.scope };
}

/** The user a token of any scope belongs to, or null. */
export async function userForToken(db: Db, key: string, now = new Date()): Promise<SessionUser | null> {
  return (await tokenOwner(db, key, now))?.user ?? null;
}

export interface TokenRow {
  id: number;
  name: string;
  hint: string;
  scope: TokenScope;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** A token just issued: its key is shown this once. */
export interface NewToken {
  id: number;
  name: string;
  scope: TokenScope;
  key: string;
}

/** The user's tokens, newest first. */
export async function listTokens(ctx: Ctx): Promise<TokenRow[]> {
  return ctx.db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      hint: apiTokens.hint,
      scope: apiTokens.scope,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, ctx.user.id))
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
}

async function issue(ctx: Ctx, name: string, scope: TokenScope): Promise<NewToken> {
  // Python's secrets.token_urlsafe(32): 43 url-safe characters, 256 bits.
  const key = randomBytes(32).toString("base64url");
  const [row] = await ctx.db
    .insert(apiTokens)
    .values({ userId: ctx.user.id, name, keyHash: hashTokenKey(key), hint: key.slice(-4), scope })
    .returning({ id: apiTokens.id, name: apiTokens.name, scope: apiTokens.scope });
  if (!row) throw new Error("token not stored");
  return { ...row, key };
}

/** "Token erstellen": `api` unless the form asks for `mcp`. */
export async function createToken(ctx: Ctx, input: unknown): Promise<NewToken> {
  const { name, scope } = parse(tokenCreate, input);
  return issue(ctx, name, scope);
}

/** The extension connect page: an API token named "Browser-Erweiterung" (the extension calls the REST API). */
export function connectExtension(ctx: Ctx): Promise<NewToken> {
  return issue(ctx, EXTENSION_TOKEN_NAME, "api");
}

/** "Widerrufen": deletes the token, effective at once. Someone else's token is a 404. Returns the id. */
export async function revokeToken(ctx: Ctx, input: unknown): Promise<number> {
  const { id } = parse(tokenRevoke, input);
  const deleted = await ctx.db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, ctx.user.id)))
    .returning({ id: apiTokens.id });
  if (!deleted.length) throw new NotFoundError();
  return id;
}
