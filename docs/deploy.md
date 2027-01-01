# Deploying the app

`make jobtracker` in the workspace root deploys the app with Caddy and the help pages; `make deploy` also deploys jobdata
and the job agent. The image is built on this machine and sent to the server. `bash deploy/tests/test-jobtracker.sh`
runs the production stack on this machine first, with a disposable database.

The playbook (`deploy/site.yml`) puts these files into `/opt/jobklick` on the server:

| Here                         | On the server                                   |
| ---------------------------- | ----------------------------------------------- |
| `compose.prod.yaml`          | `docker-compose.yml`                            |
| `deploy/compose.finder.yaml` | `docker-compose.override.yml` on the shared VPS |
| `deploy/Caddyfile`           | `Caddyfile`                                     |
| `.env.production`            | `.env`                                          |
| `../docs/dist/`              | `docs/`                                         |

`.env.production` overwrites the server's `.env` on every deploy. Keep `APP_SECRET_KEY` (at least 32 characters),
`POSTGRES_PASSWORD` and the integration keys stable: a new `APP_SECRET_KEY` signs everybody out, breaks the links in
mails already sent and makes stored AI keys unreadable. `DOMAIN` is the app's host name without a scheme. Compose sets
production mode, HTTPS, the origin, the internal ports and the database connection. The other settings are in the
[README](../README.md#environment).

On the shared VPS the web process and worker reach jobdata through the Nginx
proxy on the internal `jobklick-finder` network. Leave `JOBDATA_URL` unset for
this route. An explicit URL takes precedence. The API key is required either way.
Browser links continue to use the public site URL.

Backups are made daily, see "Daily backup" in `deploy/site.yml`. Never run `docker compose down -v` on the server.
