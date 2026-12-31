// Stelle hinzufügen: the page's save and preview actions and the address-bar shortcut.
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Cookies } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { INTAKE_STATUSES, NEEDS_SOURCE } from "../src/lib/schemas/intake.ts";
import { jobImports, jobs, jobSnapshots, JOB_STATUSES, notes } from "../src/lib/server/db/schema/index.ts";
import { ingestMode, shortcutRedirect } from "../src/lib/server/features/jobs/capture.ts";
import { fetchSettings, fetchTask, parseTask } from "../src/lib/server/features/jobs/tasks.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { handle } from "../src/hooks.server.ts";
import { actions, load } from "../src/routes/(app)/jobs/new/+page.server.ts";
import { createJob, createUser, ctxFor, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();

let server: http.Server;
let pages: Record<string, () => [number, string]> = {};

const LISTING = `<html><head><title>Ignored</title><script type="application/ld+json">${JSON.stringify({
  "@type": "JobPosting",
  title: "Backend-Entwickler (m/w/d)",
  hiringOrganization: { name: "Erbe GmbH" },
  jobLocation: { address: { addressLocality: "Tübingen", addressCountry: "DE" } },
  jobLocationType: "TELECOMMUTE",
  description: "<p>Wir suchen dich.</p>",
})}</script></head><body><main><p>Wir suchen dich.</p></main></body></html>`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const page = pages[new URL(req.url ?? "/", "http://x").pathname];
    if (!page) return res.writeHead(404).end();
    const [status, body] = page();
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fetchSettings.options = {
    port: (server.address() as AddressInfo).port,
    resolve: async () => ["127.0.0.1"],
    isAllowed: () => true,
  };
});

afterEach(async () => {
  pages = {};
  delete process.env.LIMIT_NOTE;
  delete process.env.LIMIT_NOTES_PER_JOB;
  // Queued fetches and parses of a test must not run in the next one.
  await drain(fetchTask, parseTask);
});

afterAll(async () => {
  fetchSettings.options = {};
  await stopBoss({ graceful: false });
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

type User = Awaited<ReturnType<typeof createUser>>;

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
    } as unknown as Cookies,
  };
}

/** A form POST by `user` (or signed out) to the page's action `name`. */
function post(user: User | null, name: "save" | "preview", fields: Record<string, string>) {
  const url = new URL(`http://app.test/jobs/new?/${name}`);
  const { jar, cookies } = fakeCookies();
  const event = {
    request: new Request(url, { method: "POST", body: new URLSearchParams(fields) }),
    url,
    cookies,
    locals: { user: user ? ctxFor(user).user : null, session: null },
  };
  return { event: event as never, jar };
}

/** Runs the save action; answers the redirect (thrown) or the returned failure. */
async function save(user: User | null, fields: Record<string, string>) {
  const { event, jar } = post(user, "save", fields);
  try {
    const result = await actions.save(event);
    return { failure: result as { status: number; data: { errors: Record<string, string[]>; values: object } }, jar };
  } catch (thrown) {
    const redirect = thrown as { status: number; location: string };
    if (typeof redirect.location !== "string") throw thrown;
    return { redirect, jar };
  }
}

const flash = (jar: Map<string, string>) => JSON.parse(jar.get("flash") ?? "[]") as { text: string }[];
const idOf = (location: string) => Number(location.split("/").at(-1));

async function snapshotsOf(jobId: number) {
  return db.select().from(jobSnapshots).where(eq(jobSnapshots.jobId, jobId));
}
async function importsOf(jobId: number) {
  return db.select().from(jobImports).where(eq(jobImports.jobId, jobId));
}

describe("the page's load", () => {
  it("reads ?url=, ?step= (Link for anything unknown) and ?via=shortcut", () => {
    const at = (query: string) => load({ url: new URL(`http://app.test/jobs/new${query}`) } as never);
    expect(at("")).toEqual({ url: "", step: "link", shortcut: false });
    expect(at("?url=https%3A%2F%2Fa.example%2Fj%3Fx%3D1&step=form&via=shortcut")).toEqual({
      url: "https://a.example/j?x=1",
      step: "form",
      shortcut: true,
    });
    expect(at("?step=text").step).toBe("text");
    expect(at("?step=file").step).toBe("file");
    expect(at("?step=bogus&via=other").shortcut).toBe(false);
  });

  it("offers the statuses the database knows", () => {
    expect([...INTAKE_STATUSES]).toEqual([...JOB_STATUSES]);
  });
});

describe("saving", () => {
  it("pasted text is a capture from paste, saved with its link and status", async () => {
    const user = await createUser();
    const { redirect } = await save(user, {
      url: "https://a.example/1",
      text: "  Wir suchen dich.\n",
      status: "APPLIED",
      title: "",
    });
    const id = idOf(redirect!.location);
    const [snapshot] = await snapshotsOf(id);
    expect(snapshot).toMatchObject({
      source: "paste",
      rawText: "  Wir suchen dich.\n",
      sourceUrl: "https://a.example/1",
    });
    expect(await importsOf(id)).toEqual([]);
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(job).toMatchObject({ status: "APPLIED", url: "https://a.example/1", ownerId: user.id });
  });

  it("a loaded listing with JSON-LD is a capture from fetch and keeps the publisher's data", async () => {
    const user = await createUser();
    const data = { "@type": "JobPosting", title: "Original" };
    const { redirect } = await save(user, {
      url: "https://a.example/2",
      title: "From source",
      company: "Acme",
      location: "Tübingen",
      text: "Original text",
      structured_data: JSON.stringify(data),
    });
    const id = idOf(redirect!.location);
    const [snapshot] = await snapshotsOf(id);
    expect(snapshot).toMatchObject({ source: "fetch", rawText: "Original text" });
    expect(snapshot!.structuredData).toEqual(data);
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(job).toMatchObject({ title: "From source", company: "Acme", location: "Tübingen", status: "NEW" });
  });

  it("a link alone is fetched in the background: source link, or shortcut when it came that way", async () => {
    const user = await createUser();
    const plain = idOf((await save(user, { url: "https://a.example/3", status: "NEW" })).redirect!.location);
    const viaShortcut = idOf(
      (await save(user, { url: "https://a.example/4", status: "NEW", via: "shortcut" })).redirect!.location,
    );
    expect((await importsOf(plain)).map((task) => [task.source, task.state])).toEqual([["link", "pending"]]);
    expect((await importsOf(viaShortcut)).map((task) => task.source)).toEqual(["shortcut"]);
    expect(await snapshotsOf(plain)).toEqual([]);
  });

  it("title and company alone are a job typed in by hand", async () => {
    const user = await createUser();
    const id = idOf((await save(user, { title: "Engineer", company: "Acme", text: "" })).redirect!.location);
    expect(await snapshotsOf(id)).toEqual([]);
    expect(await importsOf(id)).toEqual([]);
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(job!.canonicalUrl).toMatch(/^manual:/);
  });

  it("maps the fields like the old form: empty JSON-LD and blank text count as not given", () => {
    const base = { url: "", text: "", structured_data: null, via: "" };
    expect(ingestMode(base)).toEqual({ mode: "manual", source: "manual" });
    expect(ingestMode({ ...base, text: " \n " })).toEqual({ mode: "manual", source: "manual" });
    expect(ingestMode({ ...base, url: "https://a.example/", structured_data: {} })).toEqual({
      mode: "link",
      source: "link",
    });
    expect(ingestMode({ ...base, structured_data: [{ "@type": "JobPosting" }] })).toEqual({
      mode: "capture",
      source: "fetch",
    });
    expect(ingestMode({ ...base, text: "x", via: "shortcut" })).toEqual({ mode: "capture", source: "paste" });
  });

  it("without a link or text, title and company are required; the values come back", async () => {
    const user = await createUser();
    const { failure } = await save(user, { title: "", company: "", location: "Berlin", text: "  ", status: "NEW" });
    expect(failure!.status).toBe(400);
    expect(failure!.data.errors).toEqual({ title: [NEEDS_SOURCE], company: [NEEDS_SOURCE] });
    expect(failure!.data.values).toMatchObject({ location: "Berlin" });
    const half = await save(user, { title: "Engineer" });
    expect(half.failure!.data.errors).toEqual({ company: [NEEDS_SOURCE] });
    expect(await db.select().from(jobs)).toEqual([]);
  });

  it("checks link, status, lengths and the hidden JSON-LD field", async () => {
    const user = await createUser();
    const { failure } = await save(user, {
      url: "ftp://a.example/",
      title: "x".repeat(501),
      company: "Acme",
      status: "LOST",
      structured_data: "{nope",
    });
    expect(Object.keys(failure!.data.errors).sort()).toEqual(["status", "structured_data", "title", "url"]);
    expect(failure!.data.errors.url).toEqual(["Bitte eine gültige Adresse eingeben."]);
    expect(failure!.data.errors.structured_data).toEqual(["Bitte ein gültiges JSON-Objekt eingeben."]);
  });

  it("flashes Bewerbung angelegt and opens the job; the same link again opens that job instead", async () => {
    const user = await createUser();
    const first = await save(user, { url: "https://a.example/5", status: "NEW" });
    expect(first.redirect!.status).toBe(303);
    expect(first.redirect!.location).toMatch(/^\/jobs\/\d+$/);
    expect(flash(first.jar)).toEqual([{ text: "Bewerbung angelegt", kind: "success" }]);
    const again = await save(user, { url: "https://a.example/5/", status: "APPLIED" });
    expect(again.redirect!.location).toBe(first.redirect!.location);
    expect(flash(again.jar)).toEqual([{ text: "Diese Stelle ist schon gespeichert.", kind: "success" }]);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it("sends a signed-out visitor to the login and saves nothing", async () => {
    const { redirect } = await save(null, { url: "https://a.example/6" });
    expect(redirect!.location).toBe(`/login?next=${encodeURIComponent("/jobs/new?/save")}`);
    expect(await db.select().from(jobs)).toEqual([]);
  });
});

describe("the first note", () => {
  it("is saved with the job, trimmed, as a plain note of its owner", async () => {
    const user = await createUser();
    const id = idOf(
      (await save(user, { url: "https://a.example/n1", text: "Listing", note: "  Über die Messe  " })).redirect!
        .location,
    );
    const rows = await db.select().from(notes).where(eq(notes.jobId, id));
    expect(rows.map((row) => [row.ownerId, row.text, row.kind])).toEqual([[user.id, "Über die Messe", "note"]]);
  });

  it("goes to the job saved before when the link is known", async () => {
    const user = await createUser();
    const job = await createJob(user, { url: "https://a.example/n2", canonicalUrl: "https://a.example/n2" });
    const { redirect } = await save(user, { url: "https://a.example/n2", note: "Nochmal gesehen" });
    expect(idOf(redirect!.location)).toBe(job.id);
    expect((await db.select().from(notes)).map((row) => [row.jobId, row.text])).toEqual([[job.id, "Nochmal gesehen"]]);
  });

  it("is saved with the job or not at all: a full job keeps no new job, task or snapshot", async () => {
    const user = await createUser();
    process.env.LIMIT_NOTES_PER_JOB = "0";
    const { failure } = await save(user, { url: "https://a.example/n3", text: "Listing", note: "Hallo" });
    expect(failure!.data.errors).toEqual({ __all__: ["Höchstens 0 Notizen pro Stelle. Lösche zuerst ältere."] });
    expect(await db.select().from(jobs)).toEqual([]);
    expect(await db.select().from(jobSnapshots)).toEqual([]);
    expect(await db.select().from(notes)).toEqual([]);
    expect(await drain(fetchTask, parseTask)).toBe(0);
  });

  it("is checked against the note limit before anything is saved", async () => {
    const user = await createUser();
    process.env.LIMIT_NOTE = "10";
    const { failure } = await save(user, { url: "https://a.example/n4", note: "x".repeat(11) });
    expect(failure!.data.errors).toEqual({ note: ["Die Notiz ist zu lang: höchstens 10 Zeichen."] });
    expect(await db.select().from(jobs)).toEqual([]);
    // Blank is no note.
    const id = idOf((await save(user, { url: "https://a.example/n4", note: "   " })).redirect!.location);
    expect(await db.select().from(notes).where(eq(notes.jobId, id))).toEqual([]);
  });
});

describe("Übernehmen (preview)", () => {
  it("answers the listing's fields, text and JSON-LD and saves nothing", async () => {
    pages["/stelle/1"] = () => [200, LISTING];
    const user = await createUser();
    const { event } = post(user, "preview", { url: "http://jobs.example/stelle/1", status: "NEW" });
    const result = (await actions.preview(event)) as {
      url: string;
      preview: { title?: string; company?: string; location?: string; text: string; structuredData: unknown };
    };
    expect(result.url).toBe("http://jobs.example/stelle/1");
    expect(result.preview).toMatchObject({
      title: "Backend-Entwickler (m/w/d)",
      company: "Erbe GmbH",
      location: "Tübingen, DE",
      remoteType: "remote",
    });
    expect(result.preview.text).toContain("Wir suchen dich.");
    expect(result.preview.structuredData).toEqual([expect.objectContaining({ "@type": "JobPosting" })]);
    expect(await db.select().from(jobs)).toEqual([]);
  });

  it("puts every failure on the link, marked as a preview", async () => {
    pages["/blocked"] = () => [403, "no"];
    const user = await createUser();
    const failureOf = async (url: string) => {
      const { event } = post(user, "preview", { url });
      return (await actions.preview(event)) as { status: number; data: Record<string, unknown> };
    };
    const blocked = await failureOf("http://jobs.example/blocked");
    expect(blocked.status).toBe(400);
    expect(blocked.data).toEqual({
      errors: { url: [expect.stringContaining("nur im Browser öffnen")] },
      values: { url: "http://jobs.example/blocked" },
      preview: null,
    });
    expect((await failureOf("")).data.errors).toEqual({ url: ["Dieses Feld ist zwingend erforderlich."] });
    expect((await failureOf("ftp://jobs.example/")).data.errors).toEqual({
      url: ["Bitte eine gültige Adresse eingeben."],
    });
  });
});

describe("the address-bar shortcut", () => {
  const at = (path: string, method = "GET") => shortcutRedirect(method, new URL(`http://app.test${path}`));
  const target = (response: Response | null) =>
    new URL(response!.headers.get("location")!, "http://app.test").searchParams;

  it("opens the new-job page with the link, marked as the shortcut", () => {
    const response = at("/https://example.com/job");
    expect(response!.status).toBe(302);
    expect(response!.headers.get("location")).toBe("/jobs/new?url=https%3A%2F%2Fexample.com%2Fjob&via=shortcut");
  });

  it("repairs a collapsed double slash and keeps the query string and escapes", () => {
    expect(target(at("/https:/example.com/job")).get("url")).toBe("https://example.com/job");
    expect(target(at("/http:///example.com/job")).get("url")).toBe("http://example.com/job");
    expect(target(at("/https://example.com/a%20b/job?id=7&ref=x%26y")).get("url")).toBe(
      "https://example.com/a%20b/job?id=7&ref=x%26y",
    );
  });

  it("answers GET and HEAD only, and leaves every other path alone", () => {
    expect(at("/https://example.com/job", "HEAD")!.status).toBe(302);
    const posted = at("/https://example.com/job", "POST");
    expect(posted!.status).toBe(405);
    expect(posted!.headers.get("allow")).toBe("GET, HEAD");
    expect(at("/jobs/new?url=https://example.com")).toBeNull();
    expect(at("/httpsx://example.com")).toBeNull();
    expect(at("/notizen/https://example.com")).toBeNull();
  });

  it("is answered by the server hook before any session lookup, without creating a job", async () => {
    const user = await createUser();
    const run = (method: string) => {
      const url = new URL("http://app.test/https:/example.com/job?x=1");
      let resolved = false;
      const response = handle({
        // Same origin: a cross-site write is refused before the shortcut (http/csrf.ts).
        event: { request: new Request(url, { method, headers: { origin: url.origin } }), url, locals: {} } as never,
        resolve: async () => {
          resolved = true;
          return new Response("page");
        },
      });
      return { response, resolved: () => resolved };
    };
    const get = run("GET");
    const response = await get.response;
    expect(get.resolved()).toBe(false);
    expect(response.status).toBe(302);
    expect(target(response).get("url")).toBe("https://example.com/job?x=1");
    expect(target(response).get("via")).toBe("shortcut");
    const posted = run("POST");
    expect((await posted.response).status).toBe(405);
    expect(posted.resolved()).toBe(false);
    expect(await db.select().from(jobs).where(eq(jobs.ownerId, user.id))).toEqual([]);
  });
});
