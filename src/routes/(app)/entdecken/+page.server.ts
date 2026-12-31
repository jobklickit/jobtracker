// Entdecken: one load, one action per operation, each running one command. A refusal
// comes back as `{errors, values}`; the page's load then brings the fresh suggestions and agents (brief rule 6).
// `?suche=`: a search sent back from the job database's website; the page runs it once (a load never writes).
import {
  dismiss,
  giveReason,
  more,
  refine,
  requestGlance,
  resetDismissed,
  restore,
  search,
  suggestionCommute,
  take,
} from "#lib/server/features/finder/commands.ts";
import { finderPage } from "#lib/server/features/finder/queries.ts";
import { watchCommand, type WatchOperation } from "#lib/server/features/finder/watches.ts";
import { act } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";
import type { PageServerLoadEvent, Actions, RequestEvent } from "./$types";
import { pageContent } from "#lib/server/http/page-content.ts";

export async function load(event: PageServerLoadEvent) {
  event.depends("app:suggestions");
  return {
    ...(await pageContent(event, finderPage(signedInLoad(event)))),
    returnedSearch: event.url.searchParams.get("suche"),
  };
}

const watch = (operation: WatchOperation) => async (event: RequestEvent) =>
  act(event.request, async (fields) => ({
    op: operation,
    ...(await watchCommand(signedIn(event), operation, fields)),
  }));

export const actions = {
  search: async (event) =>
    act(event.request, async (fields) => ({ op: "search", ...(await search(signedIn(event), fields)) })),
  refine: async (event) =>
    act(event.request, async (fields) => ({ op: "refine", ...(await refine(signedIn(event), fields)) })),
  more: async (event) =>
    act(event.request, async (fields) => ({ op: "more", ...(await more(signedIn(event), fields)) })),
  take: async (event) =>
    act(event.request, async (fields) => ({ op: "take", ...(await take(signedIn(event), fields)) })),
  dismiss: async (event) =>
    act(event.request, async (fields) => {
      await dismiss(signedIn(event), fields);
      return { op: "dismiss" };
    }),
  reason: async (event) =>
    act(event.request, async (fields) => {
      await giveReason(signedIn(event), fields);
      return { op: "reason" };
    }),
  restore: async (event) =>
    act(event.request, async (fields) => ({ op: "restore", ...(await restore(signedIn(event), fields)) })),
  reset: async (event) => act(event.request, async () => ({ op: "reset", ...(await resetDismissed(signedIn(event))) })),
  commute: async (event) =>
    act(event.request, async (fields) => ({
      op: "commute",
      commute: await suggestionCommute(signedIn(event), fields),
    })),
  glance: async (event) =>
    act(event.request, async (fields) => {
      await requestGlance(signedIn(event), fields);
      return { op: "glance" };
    }),
  watch: watch("watch"),
  editWatch: watch("editWatch"),
  unwatch: watch("unwatch"),
  pauseWatch: watch("pauseWatch"),
  resumeWatch: watch("resumeWatch"),
} satisfies Actions;
