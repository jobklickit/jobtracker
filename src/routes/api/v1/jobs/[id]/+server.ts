// Public API (an external contract): One saved job: read, change, delete.
import type { RequestEvent } from "./$types";
import { serve } from "#lib/server/http/public-api.ts";
import { jobView } from "#lib/server/http/public-api-views.ts";

// The view answers a trailing slash itself, as the old router did.
export const trailingSlash = "ignore";
export const fallback = (event: RequestEvent) => serve(event, jobView);
