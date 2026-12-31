// Start: every job of the user; the page groups, sorts and searches them. `?q=` prefills
// the search, `?status=` picks a status tab, `?offline=1` (the 404 page's link) opens the Archiv. `app:overview` is
// invalidated when the tab is shown again and by live updates (topics `job` and `overview`).
import type { PageServerLoadEvent } from "./$types";
import { jobsMissingSkill } from "#lib/server/features/analysis/passung.ts";
import { overview } from "#lib/server/features/jobs/overview.ts";
import { startCards } from "#lib/server/features/planner/start.ts";
import { jobsMentioning } from "#lib/server/features/profile/queries.ts";
import { signedInLoad } from "#lib/server/http/signed-in.ts";
import { pageContent } from "#lib/server/http/page-content.ts";

export async function load(event: PageServerLoadEvent) {
  event.depends("app:overview");
  const ctx = signedInLoad(event);
  // `?interesse=` (a suggested interest's link on the profile): only the jobs whose title or ad text names it.
  const interest = [...(event.url.searchParams.get("interesse") ?? "").trim()].slice(0, 80).join("");
  // `?skill=` (the Lernplan's link): the saved and applied jobs whose Passung lists it as missing.
  const skill = [...(event.url.searchParams.get("skill") ?? "").trim()].slice(0, 200).join("");
  const q = (event.url.searchParams.get("q") ?? "").trim();
  const status = event.url.searchParams.get("status") ?? "alle";
  const offline = event.url.searchParams.get("offline") === "1";
  async function content() {
    const [list, matches, lacking] = await Promise.all([
      overview(ctx),
      interest ? jobsMentioning(ctx, [interest]) : null,
      skill ? jobsMissingSkill(ctx, skill) : null,
    ]);
    const mentioning = matches?.found.get(interest);
    const { today, hour, jobs } = list;
    return {
      today,
      hour,
      jobs: jobs.filter((job) => (!mentioning || mentioning.has(job.id)) && (!lacking || lacking.has(job.id))),
      interest,
      skill,
      cards: await startCards(ctx, list),
      q,
      status,
      offline,
    };
  }
  return pageContent(event, content());
}
