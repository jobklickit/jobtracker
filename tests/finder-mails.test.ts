// Search-agent mails: the recorded mails
// byte for byte, when an instant, daily or weekly agent mails, sending once, and the one-click unsubscribe link.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { searchAgents, profiles, suggestions } from "../src/lib/server/db/schema/index.ts";
import {
  agentHitsMail,
  agentUnsubscribeUrl,
  digestDue,
  INVALID_LINK,
  sendAgentDigests,
  sendInstant,
  UNSUBSCRIBED,
} from "../src/lib/server/features/finder/mails.ts";
import { agentMailTask } from "../src/lib/server/features/finder/tasks.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import * as hitsRoute from "../src/routes/api/v1/agent/hits/+server.ts";
import * as unsubscribeRoute from "../src/routes/suchagent/abbestellen/[token]/+server.ts";
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

const vectors = JSON.parse(readFileSync(new URL("./fixtures/finder.json", import.meta.url), "utf8")) as {
  agent_mails: {
    name: string;
    agent: string;
    id: number;
    stamp: number;
    hits: { title: string; company: string; location: string }[];
    mail: { to: string[]; subject: string; text: string; html: string };
  }[];
};

const ENV = {
  APP_SECRET_KEY: "test-secret",
  APP_SITE_URL: "https://app.example.com",
  APP_DEBUG: "1",
  AGENT_SECRET: "agent-secret",
};
let saved: Record<string, string | undefined> = {};
beforeAll(() => {
  saved = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
  Object.assign(process.env, ENV);
});
afterAll(async () => {
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  await stopBoss({ graceful: false });
});
beforeEach(() => {
  outbox.length = 0;
});
afterEach(async () => {
  await drain(agentMailTask);
});

type User = Awaited<ReturnType<typeof createUser>>;

/** Thursday 10 December 2026, 9:00 in Berlin. */
const THURSDAY = new Date("2026-12-10T08:00:00Z");
const hours = (n: number) => n * 3_600_000;

async function agentOf(user: User, values: Partial<typeof searchAgents.$inferInsert> = {}) {
  const [agent] = await db
    .insert(searchAgents)
    .values({ ownerId: user.id, watchId: 7, name: "Python Köln", notify: "instant", ...values })
    .returning();
  return agent!;
}

let hitNumber = 0;
async function hitFor(user: User, agentId: number, values: Partial<typeof suggestions.$inferInsert> = {}) {
  hitNumber += 1;
  await db.insert(suggestions).values({
    ownerId: user.id,
    agentId,
    jobdataId: `00000000-0000-0000-0000-${String(hitNumber).padStart(12, "0")}`,
    title: `Stelle ${hitNumber}`,
    company: "ACME",
    location: "Köln",
    url: `https://hits.example/${hitNumber}`,
    snippet: "Python und SQL im Team.",
    foundAt: new Date(THURSDAY.getTime() - hours(1)),
    ...values,
  });
}

async function pythonUser() {
  const user = await createUser({ firstName: "Ada" });
  await db.insert(profiles).values({ userId: user.id, skills: ["Python", "SQL"] });
  return user;
}

describe("the agent's mail (recorded)", () => {
  it("renders as the old mail", () => {
    for (const vector of vectors.agent_mails) {
      const mail = agentHitsMail(vector.mail.to[0]!, {
        name: vector.name,
        agent: vector.agent || "Suchagent",
        hits: vector.hits,
        unsubscribeUrl: agentUnsubscribeUrl(vector.id, new Date(vector.stamp * 1000)),
      });
      expect(mail.subject).toBe(vector.mail.subject);
      expect(mail.text).toBe(vector.mail.text);
      expect(mail.html).toBe(vector.mail.html);
    }
  });
});

describe("instant mails", () => {
  it("mail right away when a new hit fits 6 of 8, listing every unmailed hit, once", async () => {
    const user = await pythonUser();
    const agent = await agentOf(user);
    await hitFor(user, agent.id, { snippet: "Java, Kotlin und Docker." });
    await hitFor(user, agent.id, { foundAt: new Date(THURSDAY.getTime() - hours(2)) });
    expect(await sendInstant(db, agent.id, THURSDAY)).toBe(true);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.subject).toBe("2 neue Stellen von deinem Suchagenten");
    // Newest first.
    expect(outbox[0]!.text).toContain("- Stelle 1, ACME (Köln)\n- Stelle 2, ACME (Köln)");
    const [after] = await db.select().from(searchAgents).where(eq(searchAgents.id, agent.id));
    expect(after!.mailedAt).toEqual(THURSDAY);
    expect(await sendInstant(db, agent.id, new Date(THURSDAY.getTime() + 60_000))).toBe(false);
    expect(outbox).toHaveLength(1);
  });

  it("wait for the daily mail when no hit fits well enough (a hit naming no skills counts 0)", async () => {
    const user = await pythonUser();
    const agent = await agentOf(user);
    await hitFor(user, agent.id, { snippet: "Java, Kotlin und Docker." });
    await hitFor(user, agent.id, { snippet: "Ein nettes Team." });
    expect(await sendInstant(db, agent.id, THURSDAY)).toBe(false);
    expect(outbox).toEqual([]);
    expect(await sendAgentDigests(db, THURSDAY)).toBe(1);
    expect(outbox[0]!.subject).toBe("2 neue Stellen von deinem Suchagenten");
  });

  it("go out after the agent's delivery, through its task", async () => {
    const user = await pythonUser();
    await agentOf(user);
    const response = await hitsRoute.POST({
      request: new Request("http://app.test/api/v1/agent/hits", {
        method: "POST",
        headers: { authorization: "Bearer agent-secret", "content-type": "application/json" },
        body: JSON.stringify({
          owner: String(user.id),
          watch_id: 7,
          hits: [
            {
              id: "00000000-0000-0000-0000-000000000901",
              title: "Data Analyst",
              company_name: "ACME",
              location_text: "Köln",
              canonical_url: "https://hits.example/901",
              snippet: "Python und SQL.",
            },
          ],
        }),
      }),
    } as never);
    expect(await response.json()).toEqual({ created: 1 });
    expect(await drain(agentMailTask)).toBe(1);
    expect(outbox.map((mail) => mail.subject)).toEqual(["1 neue Stelle von deinem Suchagenten"]);
  });

  it("never mail for other settings, paused agents, inactive users or without an address", async () => {
    const cases: [Partial<typeof searchAgents.$inferInsert>, Partial<Parameters<typeof createUser>[0]>][] = [
      [{ notify: "daily" }, {}],
      [{ notify: "app" }, {}],
      [{ pausedAt: THURSDAY, watchId: null }, {}],
      [{}, { isActive: false }],
      [{}, { email: "" }],
    ];
    for (const [agentValues, userValues] of cases) {
      const user = await createUser(userValues);
      await db.insert(profiles).values({ userId: user.id, skills: ["Python", "SQL"] });
      const agent = await agentOf(user, agentValues);
      await hitFor(user, agent.id);
      expect(await sendInstant(db, agent.id, THURSDAY), JSON.stringify([agentValues, userValues])).toBe(false);
    }
    expect(outbox).toEqual([]);
  });
});

describe("digests", () => {
  it("are due once a day from 8:00 Berlin time, weekly ones on Mondays", () => {
    const at = (iso: string) => new Date(iso);
    expect(digestDue("daily", null, at("2026-12-10T06:59:00Z"))).toBe(false);
    expect(digestDue("daily", null, at("2026-12-10T07:00:00Z"))).toBe(true);
    expect(digestDue("daily", at("2026-12-10T07:30:00Z"), at("2026-12-10T22:00:00Z"))).toBe(false);
    // 23:30 UTC on the 9th is already the 10th in Berlin.
    expect(digestDue("instant", at("2026-12-09T23:30:00Z"), at("2026-12-10T08:00:00Z"))).toBe(false);
    expect(digestDue("instant", at("2026-12-09T22:30:00Z"), at("2026-12-10T08:00:00Z"))).toBe(true);
    expect(digestDue("weekly", null, at("2026-12-10T08:00:00Z"))).toBe(false);
    expect(digestDue("weekly", null, at("2026-12-07T08:00:00Z"))).toBe(true);
    expect(digestDue("weekly", at("2026-12-07T07:05:00Z"), at("2026-12-07T20:00:00Z"))).toBe(false);
  });

  it("list the open hits since the last mail (the first one: 7 days), and only when there are some", async () => {
    const user = await pythonUser();
    const agent = await agentOf(user, { notify: "daily", mailedAt: new Date(THURSDAY.getTime() - hours(30)) });
    await hitFor(user, agent.id, { foundAt: new Date(THURSDAY.getTime() - hours(31)), title: "Schon gemeldet" });
    await hitFor(user, agent.id, { dismissedAt: THURSDAY, title: "Verworfen" });
    await hitFor(user, agent.id, { title: "Neu" });
    const empty = await agentOf(user, { notify: "daily", watchId: 8 });
    await hitFor(user, empty.id, { foundAt: new Date(THURSDAY.getTime() - hours(24 * 8)) });
    expect(await sendAgentDigests(db, new Date("2026-12-10T06:00:00Z"))).toBe(0);
    expect(await sendAgentDigests(db, THURSDAY)).toBe(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.text).toContain("hat 1 neue Stelle gefunden:\n\n- Neu, ACME (Köln)\n");
    expect(await sendAgentDigests(db, new Date(THURSDAY.getTime() + hours(2)))).toBe(0);
  });
});

describe("unsubscribing", () => {
  const call = (method: "GET" | "HEAD", token: string) =>
    (method === "GET" ? unsubscribeRoute.GET : unsubscribeRoute.HEAD)({ params: { token } } as never);

  it("switches the agent's mails off with one click, HEAD only probes", async () => {
    const user = await pythonUser();
    const agent = await agentOf(user);
    const token = agentUnsubscribeUrl(agent.id).split("/").pop()!;
    const probe = await call("HEAD", token);
    expect(probe.status).toBe(200);
    expect((await db.select().from(searchAgents))[0]!.notify).toBe("instant");
    const response = await call("GET", token);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe(UNSUBSCRIBED);
    expect((await db.select().from(searchAgents))[0]!.notify).toBe("app");
  });

  it("refuses a forged link", async () => {
    const response = await call("GET", "Nw:1vRvX6:forged");
    expect(response.status).toBe(400);
    expect(await response.text()).toBe(INVALID_LINK);
  });
});
