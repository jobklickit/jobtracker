# Architecture

SvelteKit on PostgreSQL plus one worker process. The web process never calls an LLM, fetches a listing, geocodes or
sends mail inside a request: it enqueues a task and returns. Exceptions, where the fetched page is the answer: the
new-job preview and MCP `read_listing`.

## Folders

```text
src/
  lib/
    server/
      db/                 schema/ (one file per feature), migrations/, client.ts
      features/<feature>/ queries.ts  commands.ts  rules.ts  tasks.ts
      ai/                 client.ts (providers, budget, usage), tasks/ (prompt, schema and function of each task)
      queue/              boss.ts, register.ts
      integrations/       jobdata, geocoding, routing, the job agent
      http/               errors, rate limits, CORS, safe fetch
    schemas/              one validation schema per write
    features/<feature>/   Svelte components of one feature
    ui/                   the design system
    copy/                 German labels and messages that more than one place needs
  routes/                 (app) signed in, (onboarding), (public), api/v1, mcp, events
  worker.ts               the worker process
tests/                    integration tests and fixtures; e2e/ holds the Playwright flows
scripts/                  run by hand or by make
```

## Rules

1. **Each operation exists once.** A command is a function `(ctx, input) => result` in `commands.ts`. A page action, a
   public API route and an MCP tool that do the same thing call the same command.
2. **Routes are thin.** A `load` calls queries; an action parses with the schema, calls a command and returns.
3. **Every query and command takes a context** with the signed-in user. Owner scoping happens inside the query. Someone
   else's job is indistinguishable from a missing one (404).
4. **One schema per write.** Field rules live only there; forms read their limits from it.
5. **The server returns data; components own presentation.** Shared labels live in `lib/copy/`.
6. **The page's `load` is the only source of server state.** Components keep local state only for what is not saved yet.
7. **Rules are pure functions** in `rules.ts`, tested without a database.
8. **Anything slow is a task**, idempotent and keyed, so a double click or a retry cannot run it twice.
9. **One way to make a write safe to retry:** an idempotency key, stored with the user and the result.
10. **One error shape.** Commands throw a typed validation or domain error; pages, the API and MCP translate it.
11. **Time.** Timestamps are UTC. "Today", weeks and mail schedules use `Europe/Berlin`.
12. **No dead flexibility.** Prefer a plain function and a plain table.

## Live updates

A task that changes something a page shows sends `NOTIFY` with the user and a topic. The web process holds one `LISTEN`
connection and passes events to that user's server-sent-event streams; the browser re-runs the matching `load`.

## External contracts

Others depend on these; the tests hold recorded requests and answers for them.

| Contract                                | Used by                         | Fixed                                                       |
| --------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `/api/v1/*` and its alias `/api/*`      | browser extension, scripts      | paths, field names, status codes, error shape, tokens, CORS |
| `/api/v1/agent/*`                       | the job agent                   | paths, payloads, the shared secret                          |
| `/mcp`, `/mcp/<token>`                  | Claude, ChatGPT, Le Chat        | tool names, input schemas, result shapes                    |
| `/openapi.json`, `/.well-known/*`, …    | crawlers and agents             | paths and content                                           |
| links in mails, `/kalender/<token>.ics` | inboxes, calendar apps          | token format, event `UID`s                                  |
| page addresses                          | bookmarks, mails, the extension | every path, also `/<listing-url>` and `/invite/<key>`       |
