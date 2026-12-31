# jobklick.it app

app.jobklick.it: one TypeScript codebase — SvelteKit on PostgreSQL plus one worker process. Its
structure and rules are in [`docs/architecture.md`](docs/architecture.md). Production runs `compose.prod.yaml` behind `deploy/Caddyfile`, see [`docs/deploy.md`](docs/deploy.md); its settings are in
`.env.production` (`.env.production.example`).

## Processes

```text
Browser ─► Caddy ─► web (SvelteKit, `bun build/index.js`) ─┐
Extension, scripts ─► /api/v1/* ───────────────────────────┤
AI assistants ─► /mcp ─────────────────────────────────────┼─► PostgreSQL 19 ◄─ worker (`bun src/worker.ts`)
Job agent ─► /api/v1/agent/* ──────────────────────────────┘     (tables + pg-boss queue)
```

One image, two commands. The web process never waits on an LLM, an outbound fetch or mail inside a request: it
enqueues a task (`src/lib/server/queue/boss.ts`) and returns; the worker runs it.

## Run

Requirements: Bun ≥ 1.4.5, Docker (for the development database), `typst` 0.15.1 on the `PATH` (or `TYPST_BIN`).

```sh
cp .env.example .env
make dev        # installs, starts Postgres 19, migrates, runs web on :5173 and the worker
make demo       # (re)creates the demo account demo / demo with made-up applications
```

## Test

```sh
make db         # once
make verify     # svelte-check, oxlint, oxfmt --check, vitest
```

Integration tests run against a real PostgreSQL: `tests/global-setup.ts` recreates the database `jobklickit_test`
(override with `TEST_POSTGRES_DB`) and applies all migrations; `tests/db.ts` holds the factories and empties the tables
before each test. Tasks run inline in tests with `drain()`.

Component tests are named `*.svelte.test.ts` and run in the vitest project `client` (happy-dom, Svelte's browser
build, no database); `src/lib/ui/test/render.ts` mounts a component and cleans up after each test. Everything else is
the project `server`. Run one with `bunx vitest run --project client`.

End-to-end flows (Playwright, Chromium; not part of `make verify`):

```sh
make db
bun run test:e2e                      # all flows; E2E_SKIP_BUILD=1 reuses build/, E2E_VERBOSE=1 shows server logs
bun run test:e2e documents            # one spec file from tests/e2e/
```

`tests/e2e/global-setup.ts` recreates the database `jobklickit_e2e`, applies the migrations, runs `bun run build`
and starts the production server (`NODE_ENV=production`, random secrets, port 4517) and the worker. Nothing leaves
the machine: job links and the job database are answered by a fixture server on port 4518 (the safe fetch
reaches it only through `E2E_FETCH_PORT`, which nothing else sets), outbound `fetch` goes to a closed proxy, and no
AI provider is configured. Every flow checks its pages with axe-core (`expectAccessible`); `accessibility.spec.ts`
repeats them in the dark scheme and at phone width. The browser is the Chromium revision `@playwright/test` pins
(`bunx playwright install chromium` once, if it is not in `~/.cache/ms-playwright`).

## Database changes

Edit the schema in `src/lib/server/db/schema/<feature>.ts`, then:

```sh
bun run db:generate --name <what-changed>   # writes SQL to src/lib/server/db/migrations/
make migrate
```

## Environment

| Variable                 | Default                                   | Meaning                                                                                                                           |
| ------------------------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_HOST`          | `127.0.0.1`                               | database host                                                                                                                     |
| `POSTGRES_PORT`          | `5432` (`.env.example`: `55433`)          | database port                                                                                                                     |
| `POSTGRES_DB`            | `jobtracker`                              | database name                                                                                                                     |
| `POSTGRES_USER`          | `jobtracker`                              | database user                                                                                                                     |
| `POSTGRES_PASSWORD`      | empty                                     | database password                                                                                                                 |
| `PORT`                   | `3000` (`5173` in dev)                    | web server port                                                                                                                   |
| `APP_SECRET_KEY`         | a development value                       | signs the session cookie, grants and links; production needs a random value of at least 32 characters (`openssl rand -base64 32`) |
| `APP_DEBUG`              | on unless `NODE_ENV=production`           | development mode: mail goes to the console, the development secret is accepted                                                    |
| `APP_HTTPS`              | off                                       | behind the TLS proxy (`X-Real-IP` trusted); cookies are Secure whenever debug is off anyway                                       |
| `APP_SITE_URL`           | `https://app.jobklick.it`                 | this app's address, for links in mails and canonical links                                                                        |
| `PUBLIC_SITE_URL`        | `https://jobklick.it`                     | the website: the open job search (jobdata) and the docs                                                                           |
| `EMAIL_HOST`             | empty                                     | SMTP host; empty means no mail (development prints mails)                                                                         |
| `EMAIL_PORT`             | `587` (`465` with SSL)                    | SMTP port                                                                                                                         |
| `EMAIL_HOST_USER`        | empty                                     | SMTP user                                                                                                                         |
| `EMAIL_HOST_PASSWORD`    | empty                                     | SMTP password                                                                                                                     |
| `EMAIL_USE_TLS`          | on                                        | STARTTLS                                                                                                                          |
| `EMAIL_USE_SSL`          | off                                       | implicit TLS (replaces STARTTLS)                                                                                                  |
| `EMAIL_TIMEOUT`          | `10`                                      | SMTP timeout in seconds                                                                                                           |
| `DEFAULT_FROM_EMAIL`     | `jobklick.it <noreply@localhost>`         | sender of every mail                                                                                                              |
| `FEEDBACK_EMAIL`         | empty                                     | feedback from the feedback page is also mailed here (by the worker)                                                               |
| `PRIVACY_CONTACT`        | empty                                     | contact block on Impressum and Datenschutz (`\n` for line breaks)                                                                 |
| `PRIVACY_HOSTER`         | empty                                     | hosting provider named on the Datenschutz page                                                                                    |
| `UPLOADS_DIR`            | `uploads`                                 | private uploads (CVs); never served as static files                                                                               |
| `FIELD_ENCRYPTION_KEY`   | `APP_SECRET_KEY`                          | encrypts users' AI keys at rest (Fernet); changing it makes stored keys unreadable                                                |
| `AI_CALLS_PER_HOUR`      | `120`                                     | AI calls per user per hour, whoever's key                                                                                         |
| `RATELIMIT_ENABLED`      | on                                        | `0` turns every rate limit off (sign-in, sign-up, feedback, writes, MCP, travel times)                                            |
| `SHARED_LLM_FREE_TOKENS` | `100000`                                  | free tokens per user and week on the shared key; renews Monday 00:00 Berlin                                                       |
| `SHARED_LLM_PROVIDER`    | empty                                     | with `SHARED_LLM_MODEL`: the shared AI model, instead of the one set in `/admin/ai` (which then shows it read-only)               |
| `SHARED_LLM_MODEL`       | empty                                     | the shared model's name, e.g. `mistral-small-latest`; set together with the provider                                              |
| `SHARED_LLM_API_KEY`     | empty                                     | the shared model's key                                                                                                            |
| `SHARED_LLM_API_BASE`    | empty                                     | only for Ollama or a custom server; must also be in `LLM_ALLOWED_ENDPOINTS`                                                       |
| `LLM_ALLOWED_ENDPOINTS`  | `{}`                                      | JSON object of provider names to allowed base URLs, e.g. `{"ollama": ["http://ollama:11434"]}`                                    |
| `JOBDATA_URL`            | `https://data.jobklick.it`                | the job database behind the Jobs page                                                                                             |
| `JOBDATA_API_KEY`        | empty                                     | API key of the job database; without it every search fails                                                                        |
| `AGENT_URL`              | `https://agent.jobklick.it`               | the job agent that runs saved searches                                                                                            |
| `AGENT_SECRET`           | empty                                     | secret of the job agent; empty means no search agents and its callbacks refuse                                                    |
| `ORS_API_KEY`            | empty                                     | openrouteservice key for commute estimates; empty means no estimates                                                              |
| `TYPST_BIN`              | `typst`                                   | the typst CLI that renders letter and CV PDFs; a name on the `PATH` or an absolute path                                           |
| `TYPST_FONT_PATH`        | `static/fonts`, else `build/client/fonts` | the only fonts typst may use besides its embedded ones: the folder with Liberation Sans                                           |
| `TYPST_TIMEOUT`          | `30`                                      | seconds a PDF may take before typst is stopped                                                                                    |
| `BODY_SIZE_LIMIT`        | `11M` (set by `bun run start`)            | largest request body adapter-node accepts; the file import takes 10 MB                                                            |
| `TEST_POSTGRES_DB`       | `jobklickit_test`                         | database the test run recreates                                                                                                   |

## Brevo transactional mail

Authenticate the sending domain in [Brevo](https://help.brevo.com/hc/en-us/articles/12163873383186)
and add the sender in your account. Copy the [SMTP login and SMTP key](https://help.brevo.com/hc/en-us/articles/7924908994450)
into the private `.env.production` file. Use a dedicated SMTP key for this app. Keep it out of Git and chat.

```dotenv
EMAIL_HOST=smtp-relay.brevo.com
EMAIL_PORT=2525
EMAIL_USE_TLS=1
EMAIL_USE_SSL=0
EMAIL_HOST_USER=
EMAIL_HOST_PASSWORD=
DEFAULT_FROM_EMAIL="jobklick.it <noreply@jobklick.it>"
```

Replace the example sender with the verified address. Run
`bun --env-file=.env.production scripts/check-smtp.ts` before deploying. After deployment, run
`docker compose exec worker bun scripts/check-smtp.ts` in the server's Compose directory.
Both checks authenticate without sending mail. Confirm sender acceptance and inbox delivery separately
using a verification email to your own account. Leave EMAIL_HOST empty to disable production delivery.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): use, change and share it for any noncommercial purpose. Commercial use needs
permission. The fonts in `static/fonts/` and the common-passwords list keep their own licenses.
