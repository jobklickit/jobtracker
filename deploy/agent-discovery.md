# Agent discovery on app.jobklick.it

The app owns discovery. The website at jobklick.it (jobdata/) only links to it.
No Cloudflare Worker is required. Deploy the app and reload Caddy with the normal
Ansible deployment. The reload matters: the previous Caddy configuration overrides
`/robots.txt` and applies `noindex` to every response.

## Routes

| Route                                            | Purpose                                                        |
| ------------------------------------------------ | -------------------------------------------------------------- |
| /sitemap.xml                                     | Canonical public documentation and privacy URLs                |
| /robots.txt                                      | Sitemap reference, private-path exclusions and Content Signals |
| /docs/api                                        | Public HTML API documentation; negotiates Markdown             |
| /docs/api.md                                     | Markdown API documentation                                     |
| /openapi.json                                    | OpenAPI description with personal-token authentication         |
| /auth.md                                         | Owner provisioning, credential use and revocation instructions |
| /.well-known/api-catalog                         | RFC 9727 linkset with service description and docs             |
| /.well-known/mcp/server-card.json                | Existing MCP endpoint and tools capability                     |
| /.well-known/agent-skills/index.json             | Skill discovery with SHA-256 artifact digest                   |
| /.well-known/agent-skills/jobklick-jobs/SKILL.md | Instructions for using the existing tools                      |
| /.well-known/ai-catalog.json                     | ARD manifest with public CORS                                  |

Documents are generated from APP_SITE_URL and the current application code on
each request. Publishing code updates the sitemap and skill digest automatically.
Add newly published public HTML pages to `integrations.discovery.sitemap`; never include
private job or profile URLs. Public discovery responses allow cross-origin reads;
the private API retains its existing authentication and CORS rules.

Robots permits `/api/` and `/mcp` (including its existing token-path variant) so
authorized agent clients can use them. Content Signals permits `ai-input` and
search, and denies `ai-train`. Robots is a crawling preference, not an access
control: API and MCP requests still require authentication.

HTML pages negotiate `Accept: text/markdown`, respecting quality values and
retaining HTML as the default. Responses vary on Accept. Private HTML/Markdown
is marked `private, no-store`; forms, scripts and hidden inputs are omitted from
Markdown. Authentication and ownership checks run before conversion. No token
count header is claimed because no tokenizer is configured.

WebMCP exposes documentation on page load, plus read-only job tools for signed-in
users. It feature-detects the experimental browser API. The HTTP MCP service
continues to expose its existing save/status/note tools with personal tokens.

OAuth/OIDC metadata is intentionally absent: this service has no OAuth issuer.
The account owner explicitly chose to retain personal tokens. `/auth.md` documents
that supported flow. No automated registration, grant exchange, scopes or JWKS are
advertised. The API catalog omits the optional status link because there is no
separate health endpoint.

## Cloudflare DNS (DNS-AID, live since 2026-12-30)

All records are in the Cloudflare zone jobklick.it, which is DNSSEC-signed.
[agent-discovery.zone](agent-discovery.zone) is a copy for reference or re-import.

| Name                              | Record                                                           |
| --------------------------------- | ---------------------------------------------------------------- |
| app.jobklick.it, data.jobklick.it | ServiceMode SVCB, one per MCP server, plus a TXT fallback        |
| _mcp._agents.jobklick.it          | AliasMode SVCB to app.jobklick.it                                |
| _index._agents.jobklick.it        | SVCB to the catalog, app.jobklick.it/.well-known/ai-catalog.json |
| _index._agents.app.jobklick.it    | The same catalog for scans of app.jobklick.it (since 2026-09-29) |

DNS-AID is a draft and IANA has not assigned its keys; Cloudflare rejects the names
(`proto=`, `well-known=`). The records use the private-use numbers of the reference
implementation (infobloxopen/dns-aid-core): `key65402` = proto, `key65409` = well-known.
The September record still uses our own `key65280` for the catalog path. Switch to the
names once they are assigned. Do not advertise A2A: the app does not implement it.

```sh
dig +dnssec TYPE64 _index._agents.jobklick.it @1.1.1.1   # expect an answer and the ad flag
```

## Search for Agents (off)

Cloudflare's Search for Agents (`/.well-known/search`) was tried on 2026-12-30 and turned off again:
nothing here may cost money, and AI Search bills usage beyond its monthly allowance. Cloudflare's error
list has a 429 `monthly_query_quota_exceeded` per Workers plan, which suggests the free plan is blocked
rather than billed, but the pricing page does not say so. Confirm that before turning it on again.
The check at isitagentready.com is informational and does not affect the score.

## Verify after deployment

```sh
curl -i https://app.jobklick.it/robots.txt
curl -i https://app.jobklick.it/sitemap.xml
curl -I https://app.jobklick.it/login
curl -i -H 'Accept: text/markdown' https://app.jobklick.it/docs/api
curl -i https://app.jobklick.it/.well-known/api-catalog
curl -i https://app.jobklick.it/.well-known/ai-catalog.json
```

The homepage redirects anonymous visitors to login; both responses carry Link
headers. Documentation may be indexed, while authenticated pages retain noindex.
Purge Cloudflare's cached robots/sitemap/discovery responses if old results persist.

Sources: [DNS-AID draft](https://datatracker.ietf.org/doc/draft-mozleywilliams-dawn-dnsaid/),
[RFC 9460](https://www.rfc-editor.org/rfc/rfc9460),
[API catalog](https://www.rfc-editor.org/rfc/rfc9727),
[MCP Server Card draft](https://github.com/modelcontextprotocol/ext-server-card),
[WebMCP draft](https://webmachinelearning.github.io/webmcp/).
The MCP card includes the requested scanner fields and the current draft's
`remotes` structure. Recheck these evolving formats when upgrading clients.
