// Discovery document for crawlers and agents.
import { documentRoute } from "#lib/server/http/discovery.ts";

export const fallback = documentRoute(".well-known/agent-skills/jobklick-jobs/SKILL.md");
