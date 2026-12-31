// Search-agent hits by e-mail, per agent's
// "Benachrichtigen": `instant` mails right after a delivery that brought a hit covering 6 of 8 of its named skills
// (the rest goes out with the daily mail); `daily` once a day from 8:00, `weekly` Mondays from 8:00 (Berlin time);
// `app` never; paused agents never. A mail lists the agent's open hits found since its last mail (the first one: the
// last 7 days). Each mail goes out once: the agent row stays locked while the mail is sent and `mailed_at` is set in
// the same transaction; a failed send marks nothing and is retried on the next run.
import { and, asc, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { searchAgents, suggestions, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import type { Tx } from "../../idempotency.ts";
import { SIGNATURE, button, esc, layout, sendMail, type Mail } from "../notifications/mail.ts";
import { dumps, loads } from "../notifications/signing.ts";
import { profileSkills, skillShare, suggestionCheck } from "./match.ts";
import { finderProfile } from "./search.ts";

export const SEND_HOUR = 8;
/** An instant mail needs a hit whose named skills the profile covers this much. */
export const INSTANT_FIT = 6 / 8;
export const MAX_LISTED = 10;
const UNSUBSCRIBE_SALT = "jobs.agent_unsubscribe";
const UNSUBSCRIBE_PATH = "/suchagent/abbestellen/";
const FIRST_MAIL_DAYS = 7;

export interface AgentHit {
  title: string;
  company: string;
  location: string;
}

export interface AgentHitsMail {
  name: string;
  /** The agent's name, or "Suchagent". */
  agent: string;
  hits: AgentHit[];
  unsubscribeUrl: string;
}

/** The one-click link of an agent's mails: the signed agent record id, no expiry. */
export function agentUnsubscribeUrl(agentId: number, now = new Date()): string {
  return `${env.appSiteUrl}${UNSUBSCRIBE_PATH}${dumps(agentId, UNSUBSCRIBE_SALT, now)}`;
}

/** "N neue Stelle(n) von deinem Suchagenten" with up to 10 hits, byte for byte the old mail. */
export function agentHitsMail(to: string, data: AgentHitsMail): Mail {
  const count = data.hits.length;
  const plural = count === 1 ? "" : "n";
  const listed = data.hits.slice(0, MAX_LISTED);
  const more = Math.max(0, count - MAX_LISTED);
  const app = env.appSiteUrl;
  const text =
    `Hallo${data.name ? ` ${data.name}` : ""},\n\n` +
    `dein Suchagent „${data.agent}“ hat ${count} neue Stelle${plural} gefunden:\n` +
    listed
      .map(
        (hit) => `\n- ${hit.title}${hit.company ? `, ${hit.company}` : ""}${hit.location ? ` (${hit.location})` : ""}`,
      )
      .join("") +
    (more ? `\n… und ${more} weitere.` : "") +
    `\n\nAnsehen und auswählen: ${app}/entdecken\n\n` +
    `E-Mails dieses Suchagenten abbestellen (ein Klick, ohne Anmeldung): ${data.unsubscribeUrl}\n\n` +
    `${SIGNATURE}\n\n`;
  const items = listed
    .map(
      (hit) =>
        `<li><strong>${esc(hit.title)}</strong>${hit.company ? `, ${esc(hit.company)}` : ""}` +
        `${hit.location ? `, ${esc(hit.location)}` : ""}</li>`,
    )
    .join("");
  const html = layout(
    "Neue Stellen von deinem Suchagenten",
    `
  <h1 style="font-size:22px;">${count} neue Stelle${plural} für „${esc(data.agent)}“</h1>
  <ul style="padding-left:20px;">
    ${items}
  </ul>
  ${more ? `<p>… und ${more} weitere.</p>` : ""}
  ${button(`${app}/entdecken`, "Ansehen und auswählen")}
  <p style="font-size:13px;"><a href="${esc(data.unsubscribeUrl)}">E-Mails dieses Suchagenten abbestellen</a> (ein Klick, ohne Anmeldung).</p>
`,
  );
  return { to, subject: `${count} neue Stelle${plural} von deinem Suchagenten`, text, html };
}

/** Berlin's calendar day, weekday (0 = Sunday) and hour of `at`. */
function berlin(at: Date): { day: string; weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
    timeZone: "Europe/Berlin",
  }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday")),
    hour: Number(part("hour")),
  };
}

/** Whether an agent's digest is due at `now`: once a day (`instant`, `daily`) or a week (`weekly`), from 8:00. */
export function digestDue(notify: string, mailedAt: Date | null, now: Date): boolean {
  const local = berlin(now);
  const last = mailedAt ? berlin(mailedAt).day : null;
  if (local.hour < SEND_HOUR) return false;
  if (notify === "weekly") return local.weekday === 1 && (last === null || last < local.day);
  return last === null || last < local.day;
}

interface Locked {
  id: number;
  name: string;
  notify: string;
  mailedAt: Date | null;
  ownerId: number;
  email: string;
  firstName: string;
}

/** The agent with its owner, locked for this mail; null when it must not mail (paused, owner inactive or without
 *  an address, notification off). */
async function lockAgent(tx: Tx, agentId: number): Promise<Locked | null> {
  const [row] = await tx
    .select({
      id: searchAgents.id,
      name: searchAgents.name,
      notify: searchAgents.notify,
      mailedAt: searchAgents.mailedAt,
      ownerId: searchAgents.ownerId,
      email: users.email,
      firstName: users.firstName,
    })
    .from(searchAgents)
    .innerJoin(users, eq(users.id, searchAgents.ownerId))
    .where(
      and(
        eq(searchAgents.id, agentId),
        isNull(searchAgents.pausedAt),
        eq(users.isActive, true),
        ne(users.email, ""),
        inArray(searchAgents.notify, ["instant", "daily", "weekly"]),
      ),
    )
    .for("update", { of: searchAgents, skipLocked: true });
  return row ?? null;
}

/** Its open hits found since the last mail (on the first one: the last 7 days), newest first. */
function unmailed(tx: Tx, agent: Locked, now: Date) {
  const since = agent.mailedAt ?? new Date(now.getTime() - FIRST_MAIL_DAYS * 86_400_000);
  return tx
    .select({
      title: suggestions.title,
      company: suggestions.company,
      location: suggestions.location,
      snippet: suggestions.snippet,
      adText: suggestions.adText,
    })
    .from(suggestions)
    .where(and(eq(suggestions.agentId, agent.id), isNull(suggestions.dismissedAt), gt(suggestions.foundAt, since)))
    .orderBy(desc(suggestions.foundAt), asc(suggestions.id));
}

async function send(tx: Tx, agent: Locked, hits: AgentHit[], now: Date): Promise<boolean> {
  const mail = agentHitsMail(agent.email, {
    name: agent.firstName,
    agent: agent.name || "Suchagent",
    hits,
    unsubscribeUrl: agentUnsubscribeUrl(agent.id, now),
  });
  if (!(await sendMail(mail))) return false;
  await tx.update(searchAgents).set({ mailedAt: now }).where(eq(searchAgents.id, agent.id));
  return true;
}

/** Runs `run` for one agent; a failure is logged without address or SMTP details and retried on the next run. */
async function safely(agentId: number, run: () => Promise<boolean>): Promise<boolean> {
  try {
    return await run();
  } catch (error) {
    console.warn(`Agent mail failed for agent ${agentId} (${(error as Error)?.name ?? "Error"})`);
    return false;
  }
}

/** Right after an agent's delivery: an `instant` agent mails now if a new hit fits 6 of 8 or better. */
export async function sendInstant(db: Db, agentId: number, now = new Date()): Promise<boolean> {
  if (!env.mailReady) return false;
  return safely(agentId, () =>
    db.transaction(async (tx) => {
      const agent = await lockAgent(tx, agentId);
      if (!agent || agent.notify !== "instant") return false;
      const hits = await unmailed(tx, agent, now);
      if (!hits.length) return false;
      const profile = await finderProfile(tx, agent.ownerId);
      const skills = profileSkills(profile.skills);
      // A hit naming no skills counts as 0 here.
      const fits = hits.some((hit) => skillShare(suggestionCheck(profile, hit, skills), 0) >= INSTANT_FIT);
      return fits && send(tx, agent, hits, now);
    }),
  );
}

/** The digests due now, for every agent that mails; returns how many went out. */
export async function sendAgentDigests(db: Db, now = new Date()): Promise<number> {
  if (!env.mailReady || berlin(now).hour < SEND_HOUR) return 0;
  const waiting = await db
    .select({ id: searchAgents.id })
    .from(searchAgents)
    .innerJoin(users, eq(users.id, searchAgents.ownerId))
    .where(
      and(
        inArray(searchAgents.notify, ["instant", "daily", "weekly"]),
        isNull(searchAgents.pausedAt),
        eq(users.isActive, true),
        ne(users.email, ""),
      ),
    )
    .orderBy(asc(searchAgents.id));
  let sent = 0;
  for (const { id } of waiting) {
    const done = await safely(id, () =>
      db.transaction(async (tx) => {
        const agent = await lockAgent(tx, id);
        if (!agent || !digestDue(agent.notify, agent.mailedAt, now)) return false;
        const hits = await unmailed(tx, agent, now);
        return hits.length > 0 && send(tx, agent, hits, now);
      }),
    );
    if (done) sent += 1;
  }
  return sent;
}

export const UNSUBSCRIBED =
  "Abbestellt. Dieser Suchagent schickt keine E-Mails mehr; seine Treffer findest du in der App.";
export const INVALID_LINK = "Der Link ist ungültig.";

/** One click from the mail, no login: switches this agent's mails off (it keeps searching). `dryRun`: HEAD. */
export async function unsubscribeAgent(
  db: Db,
  token: string,
  { dryRun = false } = {},
): Promise<{ status: 200 | 400; text: string }> {
  const id = loads(token, UNSUBSCRIBE_SALT);
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return { status: 400, text: INVALID_LINK };
  if (!dryRun) await db.update(searchAgents).set({ notify: "app" }).where(eq(searchAgents.id, id));
  return { status: 200, text: UNSUBSCRIBED };
}
