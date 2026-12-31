// The search-agent mails as tasks: the instant mail after a delivery,
// keyed per agent so a burst of deliveries queues one; the digests on a schedule from 8:00 Berlin time, every 10
// minutes until midnight, so a late or failed send still goes out the same day. Each run sends only what is due and
// not sent yet (mails.ts), so a repeated run sends nothing twice. Two clicks on a suggestion also run here, keyed
// per suggestion: "Auf einen Blick" (glance.ts) and the driving time (commute.ts).
import { getDb } from "../../db/client.ts";
import { defineTask, enqueue } from "../../queue/boss.ts";
import { estimateCommute } from "./commute.ts";
import { runGlance } from "./glance.ts";
import { sendAgentDigests, sendInstant } from "./mails.ts";

export const agentMailTask = defineTask<{ agentId: number }>({
  name: "mail-agent-instant",
  deleteAfterSeconds: 86_400,
  async handler({ agentId }) {
    await sendInstant(getDb(), agentId);
  },
});

export const agentDigests = defineTask<object>({
  name: "mail-agent-digests",
  // Runs often; a finished run is of no interest after a day.
  deleteAfterSeconds: 86_400,
  cron: "*/10 8-23 * * *",
  async handler() {
    const sent = await sendAgentDigests(getDb());
    if (sent) console.info(`search agent mails sent: ${sent}`);
  },
});

/** "Anzeige zusammenfassen": fetch the ad, ask the AI. A failure is stored on the row (the card shows it), no retry. */
export const glanceTask = defineTask<{ suggestionId: number }>({
  name: "finder-glance",
  retryLimit: 0,
  async handler({ suggestionId }) {
    await runGlance(suggestionId);
  },
});

export function enqueueGlance(suggestionId: number) {
  return enqueue(glanceTask, { suggestionId }, { key: `glance:${suggestionId}` });
}

/**
 * The driving time of an opened suggestion: one at a time, and its openrouteservice call paced with the job
 * estimates' (integrations/pacing.ts). Nothing stored when the job database is unreachable: the next open asks again.
 */
export const suggestionCommuteTask = defineTask<{ suggestionId: number }>({
  name: "finder-commute",
  retryLimit: 0,
  async handler({ suggestionId }) {
    await estimateCommute(suggestionId);
  },
});

export function enqueueSuggestionCommute(suggestionId: number) {
  return enqueue(suggestionCommuteTask, { suggestionId }, { key: `commute:suggestion:${suggestionId}` });
}
