// The signed-in pages as a browser loads them (hooks' session lookup, the layout's load, the page's load), on the
// speed data set of brief §13: the demo account enlarged to 300 jobs, each with its listing, requirements and fit,
// plus notes, steps, contacts, an interview round, a letter and open suggestions. Used by tests/speed.test.ts.
import { eq, inArray } from "drizzle-orm";
import {
  analysisResults,
  contacts,
  coverLetters,
  interviewItems,
  interviewRounds,
  jobActions,
  jobAnalysis,
  jobSnapshots,
  jobs,
  notes,
  profiles,
  searchAgents,
  suggestions,
} from "../src/lib/server/db/schema/index.ts";
import { seedDemo } from "../src/lib/server/features/accounts/demo.ts";
import { publisherFingerprint } from "../src/lib/server/features/analysis/requirements.ts";
import { currentSession, signIn } from "../src/lib/server/features/accounts/signin.ts";
import { load as appLayout } from "../src/routes/(app)/+layout.server.ts";
import { load as start } from "../src/routes/(app)/+page.server.ts";
import { load as entdecken } from "../src/routes/(app)/entdecken/+page.server.ts";
import { load as jobPage } from "../src/routes/(app)/jobs/[id]/+page.server.ts";
import { load as notizen } from "../src/routes/(app)/notizen/+page.server.ts";
import { load as profile } from "../src/routes/(app)/profile/+page.server.ts";
import { load as settings } from "../src/routes/(app)/settings/+page.server.ts";
import { load as onboardingLayout } from "../src/routes/(onboarding)/+layout.server.ts";
import { load as onboarding } from "../src/routes/(onboarding)/onboarding/[[stage]]/+page.server.ts";
import { db } from "./db.ts";

type Row = Record<string, unknown>;

const SKILLS = ["Python", "Django", "PostgreSQL", "Kubernetes", "Terraform", "Go", "Englisch", "Scrum", "AWS", "Rust"];

/** Copies `rows` with fresh ids: `id` dropped, `jobId` mapped, `extra` applied. Returns the old → new id map. */
async function copy(table: Parameters<typeof db.insert>[0], rows: Row[], jobMap: Map<number, number>, extra = {}) {
  const map = new Map<number, number>();
  if (!rows.length) return map;
  const values = rows.map(({ id: _id, ...row }) => ({
    ...row,
    ...(row.jobId === undefined ? {} : { jobId: jobMap.get(row.jobId as number) }),
    ...extra,
  }));
  const inserted = (await db
    .insert(table)
    .values(values as never)
    .returning()) as Row[];
  rows.forEach((row, index) => {
    if (typeof row.id === "number") map.set(row.id, inserted[index]!.id as number);
  });
  return map;
}

/** The demo account enlarged to `size` jobs (brief §13). Returns the user and an interview-stage job's id. */
export async function seedSpeedData(size = 300) {
  const { user } = await seedDemo(db, { password: "demo" });
  await db
    .update(profiles)
    .set({ skills: ["Python", "Django", "PostgreSQL", "Docker", "Linux", "Englisch"], aiMatching: true })
    .where(eq(profiles.userId, user.id));
  const demo = await db.select().from(jobs).where(eq(jobs.ownerId, user.id));
  const ids = demo.map((job) => job.id);
  const [snapshots, analyses, steps, demoNotes, demoContacts] = await Promise.all([
    db.select().from(jobSnapshots).where(inArray(jobSnapshots.jobId, ids)),
    db.select().from(jobAnalysis).where(inArray(jobAnalysis.jobId, ids)),
    db.select().from(jobActions).where(inArray(jobActions.jobId, ids)),
    db.select().from(notes).where(inArray(notes.jobId, ids)),
    db.select().from(contacts).where(inArray(contacts.jobId, ids)),
  ]);
  for (let round = 1; demo.length * round < size; round += 1) {
    const batch = demo.slice(0, Math.min(demo.length, size - demo.length * round));
    const jobMap = await copy(
      jobs,
      batch.map((job) => ({
        ...job,
        canonicalUrl: `${job.canonicalUrl}?copy=${round}`,
        url: `${job.url}?copy=${round}`,
      })),
      new Map(),
    );
    const snapshotMap = await copy(
      jobSnapshots,
      snapshots.filter((row) => jobMap.has(row.jobId)),
      jobMap,
    );
    await copy(
      jobAnalysis,
      analyses
        .filter((row) => jobMap.has(row.jobId))
        .map((row) => ({ ...row, snapshotId: row.snapshotId && snapshotMap.get(row.snapshotId) })),
      jobMap,
    );
    await copy(
      jobActions,
      steps.filter((row) => row.jobId && jobMap.has(row.jobId)),
      jobMap,
    );
    await copy(
      notes,
      demoNotes.filter((row) => row.jobId && jobMap.has(row.jobId)),
      jobMap,
    );
    await copy(
      contacts,
      demoContacts.filter((row) => jobMap.has(row.jobId)),
      jobMap,
    );
  }
  const all = await db
    .select({ id: jobs.id, status: jobs.status, description: jobAnalysis.description })
    .from(jobs)
    .leftJoin(jobAnalysis, eq(jobAnalysis.jobId, jobs.id))
    .where(eq(jobs.ownerId, user.id));
  // Requirements and fit for every job: what the Passung, the profile's "Oft gefragt" and the Lernplan read.
  const results = all.flatMap(({ id, description }, index) => {
    const required = SKILLS.slice(index % 4, (index % 4) + 4).map((name) => ({ name, category: "tools" as const }));
    const optional = [{ name: SKILLS[(index + 5) % SKILLS.length]!, category: "expertise" as const }];
    const items = Object.fromEntries(
      [...required, ...optional].map((skill, position) => [
        skill.name,
        { status: position % 2 ? "offen" : "belegt", source: "", evidence: "", note: "" },
      ]),
    );
    return [
      {
        jobId: id,
        kind: "requirements" as const,
        status: "ready" as const,
        // Current for the ad (publisher requirements), so the Passung and "Oft gefragt" count them.
        inputFingerprint: publisherFingerprint(description ?? ""),
        data: { required, optional },
      },
      { jobId: id, kind: "fit" as const, status: "ready" as const, data: { items } },
    ];
  });
  await db.insert(analysisResults).values(results as (typeof analysisResults.$inferInsert)[]);
  const interviewJob = all.find((job) => job.status === "INTERVIEW")!.id;
  const [roundRow] = await db.insert(interviewRounds).values({ jobId: interviewJob }).returning();
  await db.insert(interviewItems).values([
    { jobId: interviewJob, roundId: roundRow!.id, prompt: "Warum wir?" },
    { jobId: interviewJob, roundId: roundRow!.id, kind: "ask", prompt: "Wie groß ist das Team?" },
  ]);
  await db.insert(coverLetters).values({ jobId: interviewJob, text: "Sehr geehrte Damen und Herren," });
  const [agent] = await db.insert(searchAgents).values({ ownerId: user.id, query: "Python" }).returning();
  await db.insert(suggestions).values(
    Array.from({ length: 60 }, (_, index) => ({
      ownerId: user.id,
      jobdataId: crypto.randomUUID(),
      title: `Python-Entwicklerin ${index}`,
      company: `Firma ${index}`,
      location: "Stuttgart",
      url: `https://jobs.example.com/vorschlag/${index}`,
      agentId: agent!.id,
      dismissedAt: index % 5 === 0 ? new Date() : null,
    })),
  );
  return { user, jobId: interviewJob, jobs: all.length };
}

/** The session cookie of a fresh sign-in, as the browser sends it back. */
export async function signInCookie(email: string, password = "demo"): Promise<Headers> {
  const result = await signIn(
    db,
    { username: email, password },
    { headers: new Headers({ "user-agent": "vitest" }), origin: "http://localhost" },
  );
  const pairs = result.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
  return new Headers({ cookie: pairs.join("; ") });
}

const noCookies = { get: () => undefined, set() {}, delete() {}, getAll: () => [], serialize: () => "" };

type Loader = (event: never) => unknown;

/** One signed-in GET as the server runs it: hooks' session lookup, then each load in order. */
export async function loadPage(cookie: Headers, path: string, loads: Loader[], params: Record<string, string> = {}) {
  const session = await currentSession(cookie);
  if (!session) throw new Error("not signed in");
  const url = new URL(`http://localhost${path}`);
  const event = {
    url,
    params,
    locals: { user: session.user, session: { token: session.token } },
    request: new Request(url),
    cookies: noCookies,
    depends() {},
  };
  const data = [];
  for (const load of loads) data.push(await load(event as never));
  return data;
}

/** The pages brief §13 budgets, by name; `jobId` is the job page's job. */
export function pages(
  jobId: number,
): Record<string, { path: string; loads: Loader[]; params?: Record<string, string> }> {
  const app = (path: string, load: Loader, params?: Record<string, string>) => ({
    path,
    loads: [appLayout as Loader, load],
    params,
  });
  const setup = (stage: string, query = "") => ({
    path: `/onboarding${stage ? `/${stage}` : ""}${query}`,
    loads: [onboardingLayout as Loader, onboarding as Loader],
    params: (stage ? { stage } : {}) as Record<string, string>,
  });
  return {
    Start: app("/", start as Loader),
    Stelle: app(`/jobs/${jobId}`, jobPage as Loader, { id: String(jobId) }),
    Entdecken: app("/entdecken", entdecken as Loader),
    Notizen: app("/notizen", notizen as Loader),
    Profil: app("/profile", profile as Loader),
    "Profil (Suche)": app("/profile?bereich=suche", profile as Loader),
    Einstellungen: app("/settings", settings as Loader),
    "Onboarding Fragen": setup("", "?step=1"),
    "Onboarding Lebenslauf": setup("cv"),
    "Onboarding Prüfen": setup("review"),
    "Onboarding Fertig": setup("finish"),
  };
}
