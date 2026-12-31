// The profile page (ported from the old profiles/tests: test_profile, test_profile_page_api, test_profile_extras,
// test_completeness, test_interests). Old POST /internal/profile-page operations are the page's form actions here;
// the AI operations run as tasks (drained in the test).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/server/ai/crypto.ts";
import { NOT_CONFIGURED } from "../src/lib/server/ai/client.ts";
import { removeFakeModel, useFakeModel, type FakeModel } from "../src/lib/server/ai/fake.ts";
import * as t from "../src/lib/server/db/schema/index.ts";
import { geocodeTask } from "../src/lib/server/features/jobs/geo.ts";
import { apiProfile, profilePage, savedWishFilters } from "../src/lib/server/features/profile/queries.ts";
import {
  completeness,
  duplicateSkills,
  fieldsFromSkills,
  interestSuggestions,
  defaultGroup,
  mergeSkills,
  conflicts,
  CHECKLIST,
  LEARN_NEEDS_MORE,
  wishFilters,
} from "../src/lib/server/features/profile/rules.ts";
import { AI_FAILED, discoverTask, learnTask } from "../src/lib/server/features/profile/tasks.ts";
import { clearCatalog, jobdataClient } from "../src/lib/server/integrations/jobdata.ts";
import { drain, getBoss, stopBoss } from "../src/lib/server/queue/boss.ts";
import { load as overviewLoad } from "../src/routes/(app)/+page.server.ts";
import { actions, load } from "../src/routes/(app)/profile/+page.server.ts";
import { GET as countGet } from "../src/routes/(app)/profile/search-count/+server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

type User = Awaited<ReturnType<typeof createUser>>;
type Fields = Record<string, string | string[]>;

let fake: FakeModel;
let uploads: string;
const realJobdata = jobdataClient.fetch;
const TASKS = [discoverTask, learnTask, geocodeTask];

beforeEach(async () => {
  fake = useFakeModel();
  process.env.SHARED_LLM_FREE_TOKENS = "100000";
  uploads = mkdtempSync(join(tmpdir(), "uploads-"));
  process.env.UPLOADS_DIR = uploads;
  jobdataClient.fetch = () => Promise.reject(new Error("no job database in this test"));
  clearCatalog();
  const boss = await getBoss();
  for (const task of TASKS) await boss.deleteAllJobs(task.name).catch(() => null);
});
afterEach(() => {
  removeFakeModel();
  jobdataClient.fetch = realJobdata;
  delete process.env.UPLOADS_DIR;
  delete process.env.JOBDATA_API_KEY;
  delete process.env.JOBDATA_URL;
  delete process.env.SHARED_LLM_FREE_TOKENS;
  rmSync(uploads, { recursive: true, force: true });
});
afterAll(() => stopBoss({ graceful: false }));

async function sharedModel() {
  const values = { provider: "mistral", model: "shared", apiKey: encryptSecret("k") };
  const updated = await db.update(t.llmSettings).set(values).where(isNull(t.llmSettings.userId)).returning();
  if (!updated.length) await db.insert(t.llmSettings).values(values);
}

async function profileOf(user: User, values: Partial<typeof t.profiles.$inferInsert> = {}) {
  await db
    .insert(t.profiles)
    .values({ userId: user.id, ...values })
    .onConflictDoNothing();
  if (Object.keys(values).length) await db.update(t.profiles).set(values).where(eq(t.profiles.userId, user.id));
  const [row] = await db.select().from(t.profiles).where(eq(t.profiles.userId, user.id));
  return row!;
}

function fakeCookies() {
  const jar = new Map<string, string>();
  return {
    jar,
    cookies: {
      get: (name: string) => jar.get(name),
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
      serialize: () => "",
    },
  };
}

function event(user: User | null, url: URL, body?: BodyInit) {
  const { jar, cookies } = fakeCookies();
  return {
    jar,
    event: {
      request: new Request(url, {
        method: body ? "POST" : "GET",
        body,
        headers: { "x-sveltekit-action": "true", accept: "application/json" },
      }),
      url,
      params: {},
      cookies,
      locals: { user: user ? ctxFor(user).user : null, session: null },
      setHeaders: () => {},
      depends: () => {},
    } as never,
  };
}

/** A post to the profile page's action `name`; repeated fields as lists. */
async function send(user: User, name: keyof typeof actions, fields: Fields = {}) {
  const body = new URLSearchParams();
  for (const [field, value] of Object.entries(fields))
    for (const item of Array.isArray(value) ? value : [value]) body.append(field, item);
  return (await actions[name](event(user, new URL(`http://app.test/profile?/${name}`), body).event)) as {
    status?: number;
    data?: { errors: Record<string, string[]> };
    op?: string;
    notice?: string;
  };
}

async function page(user: User, query = "") {
  return (await load(event(user, new URL(`http://app.test/profile${query}`)).event)).content;
}

async function thrown(fn: () => unknown): Promise<{ status?: number; location?: string }> {
  try {
    await fn();
  } catch (error) {
    return error as { status?: number };
  }
  throw new Error("expected a throw");
}

const reload = async (user: User) => (await db.select().from(t.profiles).where(eq(t.profiles.userId, user.id)))[0]!;

async function queuedGeocodes(): Promise<string[]> {
  const boss = await getBoss();
  const found = await boss.findJobs(geocodeTask.name, { queued: true }).catch(() => []);
  return found.map((job) => job.singletonKey ?? "").sort();
}

describe("reading the page", () => {
  it("shows only the user's own profile, calls no AI and opens the Suchwünsche with ?bereich=suche", async () => {
    const user = await createUser();
    const other = await createUser();
    await profileOf(other, { skills: ["Secret foreign skill"] });
    const data = await page(user);
    expect(data.skills).toEqual([]);
    expect(JSON.stringify(data)).not.toContain("Secret foreign skill");
    expect(fake.calls).toEqual([]);
    expect(data.activeTab).toBe("applicant");
    expect((await page(user, "?bereich=suche")).activeTab).toBe("preferences");
    expect(await thrown(() => load(event(null, new URL("http://app.test/profile")).event))).toMatchObject({
      status: 303,
      location: "/login?next=%2Fprofile",
    });
  });

  it("never breaks on stale saved suggestion state", async () => {
    const user = await createUser();
    await profileOf(user, {
      wantedFields: ["Marketing"],
      interestMap: { groups: "kaputt", suggestions: [{ term: 3 }, { term: "UX Research", near: "x" }] } as never,
    });
    const terms = (await page(user)).suggestions.map((s) => s.term);
    expect(terms).toContain("UX Research");
  });
});

describe("Persönliche Angaben", () => {
  it("saves name and contact, refuses an invalid e-mail and looks the home up after commit", async () => {
    const user = await createUser();
    const ok = await send(user, "details", {
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ada@example.org",
      street: "Own street",
      city: "Berlin",
      website: "example.org",
    });
    expect(ok).toEqual({ op: "details", notice: "Gespeichert" });
    expect(await queuedGeocodes()).toEqual([`geocode:home:${user.id}`]);
    const [saved] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(saved!.firstName).toBe("Ada");
    expect((await reload(user)).website).toBe("https://example.org");

    const bad = await send(user, "details", { first_name: "Draft", email: "invalid" });
    expect(bad.status).toBe(400);
    expect(bad.data!.errors.email).toEqual(["Bitte gültige E-Mail-Adresse eingeben."]);
    const [kept] = await db.select().from(t.users).where(eq(t.users.id, user.id));
    expect(kept!.firstName).toBe("Ada");
    const data = await page(user);
    expect(data.details).toMatchObject({ firstName: "Ada", city: "Berlin", email: "ada@example.org" });
  });

  it("does not look the home up again when the address is the geocoded one", async () => {
    const user = await createUser();
    await profileOf(user, { city: "Berlin", geocodedFor: "Berlin" });
    await getBoss().then((boss) => boss.deleteAllJobs(geocodeTask.name).catch(() => null));
    await send(user, "details", { city: "Berlin", phone: "0123" });
    expect(await queuedGeocodes()).toEqual([]);
  });
});

describe("Suchwünsche", () => {
  it("saves chosen and own terms, refuses terms not offered and too long", async () => {
    const user = await createUser();
    const ok = await send(user, "preferences", {
      wanted_job_types: ["Festanstellung", "Werkstudent"],
      wanted_fields_extra: "ML, ML",
      excluded_keywords_extra: "Sales",
      search_notes: "Remote",
    });
    expect(ok.notice).toBe("Gespeichert");
    const profile = await reload(user);
    expect(profile.wantedJobTypes).toEqual(["Festanstellung", "Werkstudent"]);
    expect(profile.wantedFields).toEqual(["ML"]);
    expect(profile.excludedKeywords).toEqual(["Sales"]);
    expect(profile.searchNotes).toBe("Remote");
    const long = await send(user, "preferences", { wanted_fields_extra: "x".repeat(81) });
    expect(long.data!.errors.wanted_fields_extra).toEqual(["Höchstens 100 Begriffe mit jeweils 80 Zeichen."]);
    const foreign = await send(user, "preferences", { wanted_fields: ["Not offered"] });
    expect(foreign.data!.errors.wanted_fields).toEqual([
      "Bitte eine gültige Auswahl treffen. Not offered ist keine gültige Auswahl.",
    ]);
    // A saved own term is offered from then on.
    expect((await send(user, "preferences", { wanted_fields: ["ML"] })).notice).toBe("Gespeichert");
  });

  it("saves Ort und Pendeln, shows conflicts and refuses unknown choices", async () => {
    const user = await createUser();
    await profileOf(user, { city: "Tübingen" });
    const ok = await send(user, "preferences", {
      wanted_job_types: ["Praktikum"],
      wanted_fields_extra: "Neuroinformatik",
      excluded_keywords_extra: "Praktikum",
      max_commute_minutes: "60",
      commute_mode: "transit",
      work_mode_preference: "hybrid",
      search_radius_km: "50",
    });
    expect(ok.notice).toBe("Gespeichert");
    const profile = await reload(user);
    expect(profile).toMatchObject({
      maxCommuteMinutes: 60,
      commuteMode: "transit",
      workModePreference: "hybrid",
      searchRadiusKm: 50,
      wantedFields: ["Neuroinformatik"],
    });
    expect((await page(user)).search.conflicts).toEqual(["Praktikum"]);
    const bad = await send(user, "preferences", { max_commute_minutes: "7", commute_mode: "rocket" });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.data!.errors)).toEqual(expect.arrayContaining(["commute_mode", "max_commute_minutes"]));
  });

  it("normalizes conflicts", () => {
    expect(conflicts(["Praktikum", "Forschung"], ["praktikum ", "Vertrieb"])).toEqual(["Praktikum"]);
    expect(conflicts(["Forschung"], [])).toEqual([]);
  });

  it("builds the job database query from the wishes without AI", async () => {
    const user = await createUser();
    await profileOf(user, {
      city: "Tübingen",
      searchRadiusKm: 25,
      wantedFields: ["Data Science", "Forschung"],
      wantedJobTypes: ["Praktikum", "Festanstellung", "Freelance"],
      excludedKeywords: ["Zeitarbeit"],
    });
    const query = new URLSearchParams(await savedWishFilters(ctxFor(user)));
    expect(query.getAll("q")).toEqual(["Data Science or Forschung"]);
    expect(query.getAll("offer_types")).toEqual(["job", "praktikum"]);
    expect([query.get("location"), query.get("radius_km")]).toEqual(["Tübingen", "25"]);
    expect(query.get("text_scope")).toBe("title");
    expect(query.getAll("excluded_text")).toContain("Zeitarbeit");
    const remote = new URLSearchParams(wishFilters({ fields: ["UX"], city: "Berlin", remote: true }));
    expect(remote.getAll("remote_modes")).toEqual(["remote"]);
    expect(remote.has("location")).toBe(false);
  });
});

describe("the match count", () => {
  async function count(user: User | null, query = "") {
    const url = new URL(`http://app.test/profile/search-count${query}`);
    return (await countGet(event(user, url).event)).json() as Promise<{ count: number | null; filters: string }>;
  }

  function jobdata(answer: () => Response) {
    const sent: URL[] = [];
    jobdataClient.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/attributes")) return Response.json([]);
      sent.push(url);
      return answer();
    };
    return sent;
  }

  it("counts the draft and the saved wishes, stores nothing and asks no AI", async () => {
    process.env.JOBDATA_URL = "https://data.example";
    process.env.JOBDATA_API_KEY = "jobs_test";
    const user = await createUser();
    await profileOf(user, { city: "Tübingen", searchRadiusKm: 25, wantedFields: ["Data Science"] });
    const sent = jobdata(() => Response.json({ results: [], page: 1, has_more: false, candidate_count: 140 }));
    const saved = await count(user);
    const draft = await count(user, "?fields=Marketing&city=Berlin&radius_km=10");
    expect([saved.count, draft.count]).toEqual([140, 140]);
    const last = sent.at(-1)!.searchParams;
    expect([last.get("location"), last.get("radius_km")]).toEqual(["Berlin", "10"]);
    expect(draft.filters).toContain("q=Marketing");
    expect(await db.select().from(t.suggestions)).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it("has no count when the job database refuses the place, is down or not configured", async () => {
    const user = await createUser();
    await profileOf(user, { city: "Tübingen", wantedFields: ["Data Science"] });
    expect((await count(user)).count).toBeNull();
    process.env.JOBDATA_URL = "https://data.example";
    process.env.JOBDATA_API_KEY = "jobs_test";
    jobdata(() => Response.json({ detail: "Unbekannter Ort" }, { status: 422 }));
    expect((await count(user)).count).toBeNull();
    jobdataClient.fetch = () => Promise.reject(new Error("down"));
    clearCatalog();
    expect((await count(user)).count).toBeNull();
    expect(await thrown(() => count(null))).toMatchObject({ status: 303 });
  });
});

describe("Skills", () => {
  it("adds several at once without spelling variants and removes one", async () => {
    const user = await createUser();
    await send(user, "skillsAdd", { skills: "Python, SQL, , python" });
    expect((await send(user, "skillsAdd", { skills: "sql, English" })).notice).toBe("Gespeichert");
    expect((await reload(user)).skills).toEqual(["Python", "SQL", "English"]);
    await send(user, "skillsRemove", { skill: "SQL" });
    expect((await page(user)).skills).toEqual(["Python", "English"]);
    const long = await send(user, "skillsAdd", { skills: "x".repeat(81) });
    expect(long.data!.errors.skills).toEqual(["Höchstens 200 Skills mit jeweils 80 Zeichen."]);
    for (const text of ["", "  ", " , \n"]) {
      const blank = await send(user, "skillsAdd", { skills: text });
      expect(blank.data!.errors.skills).toEqual(["Bitte mindestens einen Skill eingeben."]);
    }
  });

  it("groups old skills by keyword, moves one and sets its level", async () => {
    const user = await createUser();
    await profileOf(user, { skills: ["Python", "Git", "Englisch", "Scrum", "Neuronale Netze", "Töpfern"] });
    const groups = async () =>
      Object.fromEntries(
        (await page(user)).skillGroups.map((g) => [g.key, g.items.map((item) => [item.name, item.level])]),
      );
    expect(await groups()).toEqual({
      programmierung: [["Python", ""]],
      methoden: [
        ["Scrum", ""],
        ["Neuronale Netze", ""],
      ],
      tools: [["Git", ""]],
      sprachen: [["Englisch", ""]],
      weitere: [["Töpfern", ""]],
    });
    expect(defaultGroup("Englisch (C1)")).toBe("sprachen");
    await send(user, "skillMeta", { skill: "Töpfern", group: "methoden", level: "sehr_gut" });
    await send(user, "skillMeta", { skill: "Englisch", group: "sprachen", level: "c1" });
    const after = await groups();
    expect(after.methoden).toContainEqual(["Töpfern", "sehr_gut"]);
    expect(after.sprachen).toEqual([["Englisch", "c1"]]);
    const profile = await reload(user);
    expect(profile.skills[0]).toBe("Python");
    expect(profile.skillMeta["töpfern"]).toEqual({ group: "methoden", level: "sehr_gut" });
  });

  it("refuses invalid group and level; removing forgets them", async () => {
    const user = await createUser();
    await profileOf(user, { skills: ["Python", "Git"] });
    expect((await send(user, "skillMeta", { skill: "Python", group: "sprachen", level: "gut" })).status).toBe(400);
    expect((await send(user, "skillMeta", { skill: "Rust", group: "tools", level: "" })).status).toBe(400);
    expect((await send(user, "skillMeta", { skill: "Python", group: "nirgends", level: "" })).status).toBe(400);
    await send(user, "skillMeta", { skill: "Git", group: "tools", level: "gut" });
    await send(user, "skillsRemove", { skill: "Git" });
    expect((await reload(user)).skillMeta).not.toHaveProperty("git");
    await send(user, "skillsAdd", { skills: "git" });
    const tools = (await page(user)).skillGroups.find((g) => g.key === "tools")!;
    expect(tools.items).toEqual([{ name: "git", level: "" }]);
  });

  it("finds and merges spelling variants", async () => {
    expect(
      duplicateSkills(["neuronal networks", "Neuronal-Networks (familiar)", "Englisch", "englisch (C1)", "Python"]),
    ).toEqual([
      ["neuronal networks", "Neuronal-Networks (familiar)"],
      ["Englisch", "englisch (C1)"],
    ]);
    expect(
      duplicateSkills(["C", "C++", "C#", "Java", "JavaScript", "R", "React", "Python", "Python Django", "Go"]),
    ).toEqual([]);
    const skills = ["Python", "SQL", "python (familiar)", "Git"];
    expect(mergeSkills(skills, "Python")).toEqual(["python (familiar)", "SQL", "Git"]);
    expect(mergeSkills(skills, "SQL")).toEqual(skills);

    const user = await createUser();
    await profileOf(user, { skills: ["Python", "python (familiar)", "SQL"] });
    expect((await page(user)).duplicates).toEqual([["Python", "python (familiar)"]]);
    expect((await send(user, "skillsMerge", { skill: "Python" })).notice).toBe("Zusammengeführt");
    const data = await page(user);
    expect([data.skills, data.duplicates]).toEqual([["python (familiar)", "SQL"], []]);
    const gone = await send(user, "skillsMerge", { skill: "Python" });
    expect(gone.data!.errors.skills).toEqual(["Diesen Skill gibt es nicht mehr im Profil."]);
  });
});

describe("Erfahrung und Ausbildung", () => {
  const fields = {
    title: "Werkstudent Data Science",
    company: "Bosch",
    location: "Stuttgart",
    start: "2023-04",
    end: "",
    description: "Dashboards",
  };

  it("adds, edits, validates and deletes an entry; a retried add creates nothing", async () => {
    const user = await createUser();
    for (let i = 0; i < 2; i++) expect((await send(user, "experience", fields)).notice).toBe("Gespeichert");
    const [entry, ...more] = await db.select().from(t.experiences);
    expect(more).toEqual([]);
    expect([entry!.start, entry!.end]).toEqual(["2023-04-01", null]);
    expect((await page(user)).experience[0]).toMatchObject({ title: fields.title, start: "2023-04", end: "" });

    const early = await send(user, "experience", { ...fields, id: String(entry!.id), end: "2022-01" });
    expect(early.data!.errors.end).toEqual(["Das Ende liegt vor dem Anfang."]);
    await send(user, "experience", { ...fields, id: String(entry!.id), end: "2024-09" });
    expect((await db.select().from(t.experiences))[0]!.end).toBe("2024-09-01");
    expect((await page(user, `?edit=${entry!.id}`)).editing).toEqual({ experience: entry!.id, education: null });

    const other = await createUser();
    const foreignProfile = await profileOf(other);
    const [foreign] = await db
      .insert(t.experiences)
      .values({ profileId: foreignProfile.id, title: "x", company: "y", start: "2020-01-01" })
      .returning();
    expect(await thrown(() => send(user, "experienceDelete", { id: String(foreign!.id) }))).toMatchObject({
      status: 404,
    });
    expect(await thrown(() => send(user, "experience", { ...fields, id: String(foreign!.id) }))).toMatchObject({
      status: 404,
    });
    expect((await page(user, `?edit=${foreign!.id}`)).editing.experience).toBeNull();
    expect((await send(user, "experienceDelete", {})).data!.errors.id).toEqual(["Eintrag fehlt."]);
    await send(user, "experienceDelete", { id: String(entry!.id) });
    expect(await db.select().from(t.experiences).where(eq(t.experiences.id, entry!.id))).toEqual([]);
    expect(await db.select().from(t.experiences).where(eq(t.experiences.id, foreign!.id))).toHaveLength(1);
  });

  it("saves education with an open start, sorts ongoing first and keeps at most 50 entries", async () => {
    const user = await createUser();
    const ok = await send(user, "education", {
      degree: "B.Sc.",
      institution: "University",
      start: "",
      end: "2022-06",
      location: "",
      description: "",
    });
    expect(ok.notice).toBe("Gespeichert");
    await send(user, "education", { institution: "Schule", start: "2023-09" });
    expect((await page(user)).education.map((e) => e.institution)).toEqual(["Schule", "University"]);
    expect((await send(user, "education", { degree: "x" })).data!.errors.institution).toBeDefined();

    const profile = await reload(user);
    await db.insert(t.experiences).values(
      Array.from({ length: 50 }, (_, n) => ({
        profileId: profile.id,
        title: `T${n}`,
        company: "C",
        start: "2020-01-01",
      })),
    );
    const full = await send(user, "experience", fields);
    expect(full.data!.errors.__all__).toEqual(["Höchstens 50 Einträge. Lösche zuerst ältere."]);
    // A retry of an existing one still answers as saved.
    expect((await send(user, "experience", { title: "T1", company: "C", start: "2020-01" })).notice).toBe(
      "Gespeichert",
    );
  });
});

describe("Vollständigkeit", () => {
  it("weighs each item and lists the gaps in order, the duplicates after the address", async () => {
    expect(CHECKLIST.reduce((sum, [, weight]) => sum + weight, 0)).toBe(100);
    const user = await createUser({ firstName: "Ada", lastName: "Lovelace" });
    expect((await page(user)).completeness.percent).toBe(10);
    const profile = await profileOf(user, {
      city: "Tübingen",
      skills: ["Python"],
      phone: "0123",
      website: "https://example.org",
      wantedFields: ["Forschung"],
    });
    await db
      .insert(t.experiences)
      .values({ profileId: profile.id, title: "Dev", company: "Acme", start: "2020-01-01" });
    await db.insert(t.educations).values({ profileId: profile.id, institution: "Uni", degree: "B.Sc." });
    expect((await page(user)).completeness).toEqual({ percent: 80, gaps: [{ key: "cv" }] });

    const facts = {
      hasCv: false,
      postalCode: "",
      city: "",
      skills: ["Python", "python (familiar)", "SQL"],
      hasExperience: false,
      firstName: "",
      lastName: "",
      hasEducation: false,
      phone: "",
      website: "",
      wantedJobTypes: [],
      wantedFields: [],
    };
    const gaps = completeness(facts).gaps;
    expect(gaps.slice(0, 3)).toEqual([{ key: "cv" }, { key: "address" }, { key: "duplicates", count: 1 }]);
    expect(completeness({ ...facts, city: "Tübingen" }).gaps.map((g) => g.key)).not.toContain("address");
  });
});

describe("Interessen", () => {
  it("adds a suggestion as an interest and refuses blank or too long terms", async () => {
    const user = await createUser();
    await profileOf(user, { wantedFields: ["Marketing"] });
    expect((await send(user, "interestAdd", { term: " Journalismus " })).notice).toBe("Gespeichert");
    expect((await reload(user)).wantedFields).toEqual(["Marketing", "Journalismus"]);
    expect((await send(user, "interestAdd", { term: "x".repeat(81) })).status).toBe(400);
    expect((await send(user, "interestAdd", { term: "   " })).status).toBe(400);
    expect((await reload(user)).wantedFields).toEqual(["Marketing", "Journalismus"]);
  });

  it("points skills to fields", () => {
    const found = fieldsFromSkills(["Python", "Java", "Figma", "R&D Erfahrung", "Englisch C1"], ["design"]);
    expect(found.map((s) => [s.term, s.near])).toEqual([
      ["Softwareentwicklung", ["Python", "Java"]],
      ["Data Science", ["Python"]],
    ]);
    expect(found[0]!.examples[0]).toBe("Backend-Entwickler");
  });

  it("discovers fields as a task, keeps them and never suggests a dismissed one again", async () => {
    await sharedModel();
    const user = await createUser();
    await profileOf(user, { wantedFields: ["Marketing"], skills: ["Figma"] });
    fake.answer({
      items: [
        { term: "UX Research", near: ["marketing", "Erfunden"], reason: "Nutzer und Markt", examples: ["a"] },
        { term: "Datenjournalismus", near: [], reason: "", examples: ["a", "b", "c"] },
      ],
    });
    expect(await send(user, "discover")).toEqual({ op: "discover", notice: "" });
    expect((await page(user)).discover.status).toBe("pending");
    expect(fake.calls).toEqual([]); // nothing in the request
    await drain(discoverTask);
    expect(fake.calls[0]!.prompt).toContain('Interests: ["Marketing"]');
    expect(fake.calls[0]!.prompt).toMatch(/Skip: \[.*"Design".*\]/); // from Figma, shown already
    const saved = interestSuggestions((await reload(user)).interestMap, await reload(user));
    expect(saved.map((s) => s.term)).toEqual(["UX Research", "Datenjournalismus", "Design"]);
    expect(saved[0]!.near).toEqual(["Marketing"]); // only real interests and skills
    const data = await page(user);
    expect(data.discover).toMatchObject({ status: "done", message: "Gespeichert" });
    expect(data.suggestions.map((s) => s.term)).toContain("Datenjournalismus");

    await send(user, "suggestionDismiss", { term: "UX Research" });
    expect((await page(user)).suggestions.map((s) => s.term)).not.toContain("UX Research");
    fake.answer({ items: [] });
    await send(user, "discover");
    await drain(discoverTask);
    expect(fake.calls[1]!.prompt).toMatch(/Skip: \[.*"UX Research".*\]/);
  });

  it("ends a discover run with the reason when there is no AI or the provider fails", async () => {
    const user = await createUser();
    await send(user, "discover");
    await drain(discoverTask);
    expect((await page(user)).discover).toMatchObject({ status: "failed", message: NOT_CONFIGURED });

    await sharedModel();
    fake.fail(new Error("private provider secret"));
    await send(user, "discover");
    await drain(discoverTask);
    const run = (await page(user)).discover;
    expect(run).toMatchObject({ status: "failed", message: AI_FAILED });
  });
});

describe("gelernte Ausschlüsse", () => {
  let user: User;
  let other: User;

  beforeEach(async () => {
    user = await createUser();
    other = await createUser();
    await profileOf(user, { wantedFields: ["Forschung"], excludedKeywords: ["Consulting"] });
  });

  async function dismiss(owner: User, ...titles: string[]) {
    let n = 0;
    for (const title of titles)
      await db.insert(t.suggestions).values({
        ownerId: owner.id,
        jobdataId: `00000000-0000-0000-0000-${String(owner.id).padStart(4, "0")}${String(n++).padStart(8, "0")}`,
        title,
        url: `https://example.org/${title}`,
        dismissedAt: new Date(Date.now() - n * 60_000),
        dismissReason: "kein Arzt",
      });
  }

  it("needs enough of the user's own dismissed suggestions", async () => {
    await dismiss(user, "Assistenzarzt");
    await dismiss(other, "Arzt", "Facharzt", "Oberarzt");
    expect((await page(user)).search.learned).toMatchObject({ dismissed: 1, canLearn: false });
    expect((await send(user, "learn")).data!.errors.__all__).toEqual([LEARN_NEEDS_MORE]);
  });

  it("learns, keeps the learned terms on save, and a removed one is never proposed again", async () => {
    await sharedModel();
    await dismiss(user, "Assistenzarzt", "Facharzt Neurologie", "Arzt in Weiterbildung");
    fake.answer({ terms: ["Arzt", "consulting", "Forschung", "Facharzt"] });
    await send(user, "learn");
    await drain(learnTask);
    expect(fake.calls[0]!.prompt).toContain("- Assistenzarzt (): kein Arzt");
    let search = (await page(user)).search;
    expect(search.learned.terms).toEqual(["Arzt", "Facharzt"]);
    expect(search.learned.from).toBe(3);
    expect(search.learned.run).toMatchObject({ status: "done", message: "2 Begriffe gelernt: Arzt, Facharzt" });
    expect(search.excludedKeywords).toEqual(["Consulting"]); // "Von dir" stays the user's own
    expect((await reload(user)).excludedKeywords).toEqual(["Consulting", "Arzt", "Facharzt"]);

    await send(user, "preferences", { excluded_keywords_extra: "Consulting, Zeitarbeit" });
    expect((await reload(user)).excludedKeywords).toEqual(["Consulting", "Zeitarbeit", "Arzt", "Facharzt"]);

    const removed = await send(user, "learnedRemove", { term: "Arzt" });
    expect(removed.notice).toBe("„Arzt“ wird nicht mehr ausgeschlossen.");
    search = (await page(user)).search;
    expect(search.learned.terms).toEqual(["Facharzt"]);
    expect((await reload(user)).excludedKeywords).not.toContain("Arzt");

    fake.answer({ terms: ["arzt"] });
    await send(user, "learn");
    await drain(learnTask);
    expect(fake.calls[1]!.prompt).toContain('Skip: ["Arzt"]');
    expect((await reload(user)).excludedKeywords.map((term) => term.toLowerCase())).not.toContain("arzt");
  });

  it("drops the provenance when the list is overwritten elsewhere; an AI error keeps the state", async () => {
    await sharedModel();
    await dismiss(user, "Arzt", "Facharzt", "Oberarzt");
    fake.answer({ terms: ["Arzt"] });
    await send(user, "learn");
    await drain(learnTask);
    await db
      .update(t.profiles)
      .set({ excludedKeywords: ["Consulting"] })
      .where(eq(t.profiles.userId, user.id));
    expect((await page(user)).search.learned.terms).toEqual([]);
    await db.delete(t.llmSettings).where(isNull(t.llmSettings.userId));
    await send(user, "learn");
    await drain(learnTask);
    expect((await page(user)).search.learned.run).toMatchObject({ status: "failed", message: NOT_CONFIGURED });
    expect((await reload(user)).excludedKeywords).toEqual(["Consulting"]);
  });
});

describe("Lebenslauf on the profile page", () => {
  async function upload(user: User, name: string, bytes: string) {
    const body = new FormData();
    body.set("cv", new File([bytes], name));
    return (await actions.cvUpload(event(user, new URL("http://app.test/profile?/cvUpload"), body).event)) as {
      status?: number;
      data?: { errors: Record<string, string[]> };
      notice?: string;
    };
  }

  it("uploads, refuses a wrong type and deletes", async () => {
    const user = await createUser();
    expect((await upload(user, "cv.exe", "MZ")).data!.errors.cv).toBeDefined();
    expect((await upload(user, "Lebenslauf.pdf", "%PDF-1 one")).notice).toBe("Lebenslauf hochgeladen");
    expect((await page(user)).cv).toMatchObject({ name: "Lebenslauf.pdf", read: null });
    expect((await page(user)).completeness.gaps.map((g) => g.key)).not.toContain("cv");
    expect((await send(user, "cvDelete")).notice).toBe("Lebenslauf gelöscht");
    expect((await reload(user)).cvPath).toBe("");
    expect((await send(user, "cvImport")).data!.errors.__all__).toEqual(["Lade zuerst einen Lebenslauf hoch."]);
  });
});

describe("Start's ?interesse=", () => {
  it("lists only the jobs whose title or ad text names the interest", async () => {
    const user = await createUser();
    const job = await createJob(user, { title: "Data Analyst" });
    await db.insert(t.jobAnalysis).values({ jobId: job.id, description: "<p>Python</p>" });
    await createJob(user, { title: "Koch" });
    await createJob(await createUser(), { title: "Python" });
    const data = await (await overviewLoad(event(user, new URL("http://app.test/?interesse=Python")).event)).content;
    expect(data.interest).toBe("Python");
    expect(data.jobs.map((row) => row.id)).toEqual([job.id]);
    const all = await (await overviewLoad(event(user, new URL("http://app.test/")).event)).content;
    expect(all.jobs).toHaveLength(2);
  });
});

describe("the public API's profile", () => {
  it("answers the old keys", async () => {
    const user = await createUser({ firstName: "Ada", lastName: "Lovelace" });
    const profile = await profileOf(user, { city: "Berlin", email: "ada@example.org" });
    await db
      .insert(t.experiences)
      .values({ profileId: profile.id, title: "Dev", company: "Acme", start: "2020-01-01" });
    const answer = await apiProfile(ctxFor(user));
    expect(answer).toMatchObject({
      first_name: "Ada",
      last_name: "Lovelace",
      full_name: "Ada Lovelace",
      email: "ada@example.org",
      city: "Berlin",
      has_cv: false,
      education: [],
    });
    expect(answer.experience).toHaveLength(1);
  });
});

it("profilePage needs a signed-in context only", async () => {
  const user = await createUser();
  expect((await profilePage(ctxFor(user))).search.home).toBe("");
});
