import type { PageServerLoadEvent } from "./$types";
import { env } from "#lib/server/env.ts";
import { apiDocsMd } from "#lib/server/features/api/discovery.ts";

/** The API documentation (the same text as /docs/api.md) and where to connect. */
export function load({ url }: PageServerLoadEvent) {
  const app = env.appSiteUrl.replace(/\/$/, "");
  return {
    documentation: apiDocsMd(app),
    canonicalUrl: `${app}/docs/api`,
    mcpUrl: `${url.origin}/mcp`,
    apiUrl: `${url.origin}/api/v1/`,
  };
}
