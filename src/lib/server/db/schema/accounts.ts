import { relations, sql } from "drizzle-orm";
import {
  boolean,
  char,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { at, createdAt, id, oneOf, ref } from "./columns.ts";

/**
 * A person with an account, and better-auth's `user` model (src/lib/server/auth.ts maps its `name` to first_name).
 * Signing in is by e-mail, which is unique case-insensitively and stored lower-cased. The password is not here: better-auth keeps it in the credential row
 * of `auth_accounts`. The applicant's name lives here, not on the profile.
 */
export const users = pgTable(
  "users",
  {
    id: id(),
    email: varchar("email", { length: 254 }).notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    // Required by better-auth's user model; unused.
    image: text("image"),
    firstName: varchar("first_name", { length: 150 }).notNull().default(""),
    lastName: varchar("last_name", { length: 150 }).notNull().default(""),
    isActive: boolean("is_active").notNull().default(true),
    isStaff: boolean("is_staff").notNull().default(false),
    isSuperuser: boolean("is_superuser").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    // Set when a session starts (better-auth hook); the inactivity rule reads it.
    lastLogin: at("last_login"),
    // Part of the signed calendar link; rotating it invalidates the link.
    calendarFeedVersion: uuid("calendar_feed_version")
      .notNull()
      .default(sql`gen_random_uuid()`),
    // Share-link key, created lazily on first use and replaced on "renew".
    inviteKey: varchar("invite_key", { length: 32 }).unique(),
    invitedById: ref("invited_by_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("users_lower_email_idx").on(sql`lower(${table.email})`),
    index("users_invited_by_idx").on(table.invitedById),
  ],
);

// better-auth's tables (session, account, verification), shaped as its Drizzle adapter expects with serial ids.

/** A signed-in browser. The cookie carries `token` with an HMAC signature made with the app secret. */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    token: text("token").notNull().unique(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
  },
  (table) => [index("sessions_user_idx").on(table.userId), index("sessions_expires_idx").on(table.expiresAt)],
);

/**
 * How a user signs in. Only `provider_id = 'credential'` exists today: `password` holds the Argon2id hash, or
 * `pbkdf2_sha256$…` for an older account until its next login re-hashes it. `account_id` is the user id as text.
 */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("auth_accounts_provider_account_idx").on(table.providerId, table.accountId),
    index("auth_accounts_user_idx").on(table.userId),
  ],
);

/** better-auth's one-time values (e.g. a future password reset). */
export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

/** What a token opens: `api` the REST API and MCP (in the Authorization header only), `mcp` the MCP tools only. */
export const TOKEN_SCOPES = ["api", "mcp"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** Personal token for the extension, MCP and REST. Only the SHA-256 of the key is stored. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    keyHash: char("key_hash", { length: 64 }).notNull(),
    hint: char("hint", { length: 4 }).notNull(),
    // Tokens from before scopes were full API tokens.
    scope: varchar("scope", { length: 8 }).$type<TokenScope>().notNull().default("api"),
    createdAt: createdAt(),
    lastUsedAt: at("last_used_at"),
  },
  (table) => [
    uniqueIndex("api_tokens_key_hash_idx").on(table.keyHash),
    index("api_tokens_user_idx").on(table.userId),
    oneOf("api_tokens_scope_check", table.scope, TOKEN_SCOPES),
  ],
);

// better-auth's joins (`advanced.database.joins` in src/lib/server/auth.ts): the session lookup of every request
// reads the session with its user, the sign-in the user with the credential row, each in one query. The relation
// names are the ones its Drizzle adapter asks for: the user model's name ("users"), a list's model name plus "s".
export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  authAccounts: many(authAccounts),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  users: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const authAccountsRelations = relations(authAccounts, ({ one }) => ({
  users: one(users, { fields: [authAccounts.userId], references: [users.id] }),
}));
