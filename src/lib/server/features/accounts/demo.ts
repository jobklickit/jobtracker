// A demo account full of made-up applications, for screenshots and trying things out. Offline: no AI, no lookups.
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import {
  contacts,
  jobActions,
  jobAnalysis,
  jobSnapshots,
  jobs,
  notes,
  authAccounts,
  profiles,
  users,
  type JobStatus,
} from "../../db/schema/index.ts";
import { parseFingerprint } from "../jobs/analyze.ts";
import { bounded, parse } from "../jobs/parser.ts";
import { hashPassword } from "./passwords.ts";

// Made-up companies in real towns (the map needs real coordinates); every link and address is example.com/fictional.
const JOBS: {
  company: string;
  title: string;
  city: string;
  lat: number;
  lon: number;
  status: JobStatus;
  mode: string;
  age: number;
  step?: string;
  due?: number;
}[] = [
  {
    company: "Neckarwerk Software GmbH",
    title: "Platform Engineer (m/w/d)",
    city: "Tübingen",
    lat: 48.5216,
    lon: 9.0576,
    status: "APPLIED",
    mode: "hybrid",
    age: 12,
    step: "Nachfassen",
    due: 9,
  },
  {
    company: "Albtal Analytics AG",
    title: "ML Engineer (w/m/d)",
    city: "Reutlingen",
    lat: 48.4914,
    lon: 9.2043,
    status: "INTERVIEW",
    mode: "onsite",
    age: 20,
    step: "Vorstellungsgespräch",
    due: 2,
  },
  {
    company: "Kessler Robotics",
    title: "Data Engineer",
    city: "Stuttgart",
    lat: 48.7758,
    lon: 9.1829,
    status: "NEW",
    mode: "remote",
    age: 2,
  },
  {
    company: "Schönbuch Medizintechnik",
    title: "Data Scientist (m/w/d)",
    city: "Böblingen",
    lat: 48.6856,
    lon: 9.0153,
    status: "NEW",
    mode: "hybrid",
    age: 1,
    step: "Bewerbung abschicken",
    due: 4,
  },
  {
    company: "Hohenzollern Energie eG",
    title: "Backend-Entwickler Python",
    city: "Hechingen",
    lat: 48.3527,
    lon: 8.9634,
    status: "APPLIED",
    mode: "hybrid",
    age: 8,
    step: "Unterlagen prüfen",
    due: 0,
  },
  {
    company: "Filder Logistik GmbH",
    title: "DevOps Engineer",
    city: "Filderstadt",
    lat: 48.66,
    lon: 9.22,
    status: "OFFER",
    mode: "onsite",
    age: 35,
    step: "Angebot durchrechnen",
    due: 1,
  },
  {
    company: "Rottenburger Verlagshaus",
    title: "Frontend-Entwickler:in",
    city: "Rottenburg am Neckar",
    lat: 48.477,
    lon: 8.934,
    status: "REJECTED",
    mode: "onsite",
    age: 40,
  },
  {
    company: "Ammertal Cloud Services",
    title: "Site Reliability Engineer",
    city: "Herrenberg",
    lat: 48.596,
    lon: 8.87,
    status: "NEW",
    mode: "remote",
    age: 5,
  },
];

const description = (title: string, city: string) =>
  `<p>Wir sind ein kleines, fiktives Team und suchen Verstärkung als <b>${title}</b> in ${city}.</p>
<h3>Deine Aufgaben</h3>
<ul><li>Du entwickelst und betreibst unsere Dienste mit Python und PostgreSQL.</li>
<li>Du automatisierst Deployments mit Docker und GitHub Actions.</li>
<li>Du arbeitest eng mit Produkt und Design zusammen.</li></ul>
<h3>Dein Profil</h3>
<ul><li>Mindestens 2 Jahre Erfahrung mit Python</li><li>Erfahrung mit Linux und Docker</li>
<li>Gute Deutsch- und Englischkenntnisse</li><li>Wünschenswert: Kubernetes, Terraform</li></ul>
<h3>Wir bieten</h3>
<ul><li>30 Tage Urlaub</li><li>Flexible Arbeitszeiten</li><li>Jobticket</li></ul>
<p>Diese Anzeige ist ein Beispiel und wurde für Demozwecke erzeugt.</p>`;

const DAY = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` of `date` in Europe/Berlin. */
function berlinDate(date: Date): string {
  return date.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
}

/** Deletes and recreates the demo account. Only the demo account itself is touched. */
export async function seedDemo(db: Db, { email = "demo@example.com", password = "demo", now = new Date() } = {}) {
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    await tx.delete(users).where(eq(users.email, email));
    const [user] = await tx
      .insert(users)
      .values({ email, emailVerified: true, firstName: "Alex", lastName: "Beispiel" })
      .returning();
    if (!user) throw new Error("demo user not created");
    await tx
      .insert(authAccounts)
      .values({ userId: user.id, accountId: String(user.id), providerId: "credential", password: passwordHash });
    await tx.insert(profiles).values({
      userId: user.id,
      email: "demo@example.com",
      phone: "+49 7071 000000",
      street: "Musterstraße 1",
      postalCode: "72070",
      city: "Tübingen",
      country: "Deutschland",
      website: "https://example.com/alex",
      skills: ["Python", "Django", "PostgreSQL", "Docker", "Linux", "Englisch"],
      aiParsing: false, // offline: no provider calls
      aiMatching: false,
      lat: 48.5216,
      lon: 9.0576,
      // Already "looked up": the worker leaves it alone.
      geocodedFor: "Musterstraße 1, 72070 Tübingen, Deutschland",
    });

    const today = berlinDate(now);
    const dayOffset = (days: number) => berlinDate(new Date(now.getTime() + days * DAY));
    for (const [index, spec] of JOBS.entries()) {
      const slug = `${index + 1}-${spec.title.toLowerCase().split(" ")[0]}`;
      const url = `https://jobs.example.com/${slug}`;
      const saved = new Date(now.getTime() - spec.age * DAY);
      const applied = ["APPLIED", "INTERVIEW", "OFFER"].includes(spec.status);
      const [job] = await tx
        .insert(jobs)
        .values({
          ownerId: user.id,
          url,
          canonicalUrl: url,
          company: spec.company,
          title: spec.title,
          location: spec.city,
          status: spec.status,
          workMode: spec.mode,
          lat: spec.lat,
          lon: spec.lon,
          geocodedFor: `${spec.company}, ${spec.city}`,
          tags: ["Beispiel"],
          // What the status rules stamp when a job is created in this status; applied a day after saving reads real.
          applicationDate: applied ? berlinDate(new Date(saved.getTime() + DAY)) : null,
          interviewDate: spec.status === "INTERVIEW" ? today : null,
          offerDate: spec.status === "OFFER" ? today : null,
          closedDate: spec.status === "REJECTED" ? today : null,
          // Spread the dates so "Hinzugefügt am" / "Geändert am" sort visibly.
          createdAt: saved,
          updatedAt: new Date(saved.getTime() + Math.floor(spec.age / 2) * DAY),
        })
        .returning();
      if (!job) throw new Error("demo job not created");
      const datePosted = dayOffset(-(spec.age + 3));
      const html = description(spec.title, spec.city);
      const capture = {
        pageTitle: `${spec.title} - ${spec.company}`,
        rawText: `${spec.title}\n${spec.company}\n${spec.city}\nDiese Anzeige ist ein Beispiel.`,
        structuredData: {
          "@type": "JobPosting",
          title: spec.title,
          hiringOrganization: { "@type": "Organization", name: spec.company },
          jobLocation: { "@type": "Place", address: { addressLocality: spec.city, addressCountry: "DE" } },
          employmentType: "FULL_TIME",
          datePosted,
          description: html,
        },
      };
      const [snapshot] = await tx
        .insert(jobSnapshots)
        .values({ jobId: job.id, capturedAt: saved, sourceUrl: url, ...capture })
        .returning();
      // What the parser makes of that capture, so the worker's sweep finds it current.
      const parsed = bounded(parse(capture.pageTitle, capture.rawText, capture.structuredData));
      await tx.insert(jobAnalysis).values({
        jobId: job.id,
        snapshotId: snapshot!.id,
        status: "ready",
        inputFingerprint: parseFingerprint(snapshot!.id),
        title: parsed.title,
        company: parsed.company,
        location: parsed.location,
        description: parsed.description,
        employmentType: parsed.employmentType,
        source: parsed.source,
        descriptionSource: parsed.descriptionSource,
        datePosted: parsed.datePosted,
        contractTerm: parsed.contractTerm,
      });
      if (spec.step && spec.due !== undefined) {
        const interview = spec.step === "Vorstellungsgespräch";
        await tx.insert(jobActions).values({
          ownerId: user.id,
          jobId: job.id,
          title: spec.step,
          dueDate: dayOffset(spec.due),
          // An appointment, like the job page's entry.
          dueTime: interview ? "10:00" : null,
          isInterview: interview,
        });
      }
      if (index % 3 === 0) {
        await tx
          .insert(notes)
          .values({ ownerId: user.id, jobId: job.id, text: "Klingt spannend, Team wirkt klein und freundlich." });
      }
      if (spec.status === "INTERVIEW" || spec.status === "OFFER") {
        await tx
          .insert(contacts)
          .values({ jobId: job.id, name: "Sam Muster", role: "Teamlead", email: "sam@example.com" });
      }
    }
    return { user, jobs: JOBS.length };
  });
}
