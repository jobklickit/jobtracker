// Public API (an external contract): The AI's judgement of a page's listing titles (nothing saved).
import type { RequestEvent } from "./$types";
import { serve } from "#lib/server/http/public-api.ts";
import { rankView } from "#lib/server/http/public-api-views.ts";

// The view answers a trailing slash itself, as the old router did.
export const trailingSlash = "ignore";
export const fallback = (event: RequestEvent) => serve(event, rankView);
