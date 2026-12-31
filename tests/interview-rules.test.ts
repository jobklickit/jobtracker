// The Gespräch tab's pure rules:
// round names, which appointment a round
// shows, phase, the Termin card's lines and links, "Als Nächstes" at the Gespräch step, the Spickzettel and "Beleg".
import { describe, expect, it } from "vitest";
import { endsBeforeStart, roundName, showRounds, thanksKey } from "../src/lib/server/features/interview/rules.ts";
import {
  countdown,
  endMinutes,
  joinLink,
  nextInterview,
  phase,
  routeLink,
  whenLabel,
  whereLabel,
  whoLabel,
  type NextInterviewInput,
} from "../src/lib/features/interview/rounds.ts";
import { evidenceFor, openGaps, strongestEvidence } from "../src/lib/features/interview/evidence.ts";
import type { Passung } from "../src/lib/server/features/analysis/passung.ts";

const now = { day: "2026-12-09", time: "09:00" };
const at = (date: string | null, start: string | null = null, end: string | null = null, completed = false) => ({
  date,
  start,
  end,
  completed,
});

describe("rounds", () => {
  it("are named by position", () => {
    expect([0, 1, 2, 3].map(roundName)).toEqual(["Erstgespräch", "Fachgespräch", "Runde 3", "Runde 4"]);
    expect(thanksKey(7)).toBe("interview-thanks-7");
  });

  it("show their own appointment, else the earliest dated loose interview task; none without rounds", () => {
    const task = (id: number, dueDate: string | null, dueTime: string | null = null, dismissed = false) => ({
      id,
      dueDate,
      dueTime,
      dismissed,
    });
    const tasks = [
      task(1, "2026-12-12"),
      task(2, "2026-12-10", "14:00:00"),
      task(3, "2026-12-10", null),
      task(4, null),
      task(5, "2026-12-01", null, true),
    ];
    expect(showRounds([], tasks)).toEqual([{ round: null, shown: tasks[2] }]);
    const rounds = [
      { id: 11, position: 1, appointmentId: null },
      { id: 10, position: 0, appointmentId: 1 },
      { id: 12, position: 2, appointmentId: null },
      { id: 13, position: 3, appointmentId: null },
    ];
    expect(showRounds(rounds, tasks).map(({ round, shown }) => [round?.id, shown?.id ?? null])).toEqual([
      [10, 1],
      [11, 3],
      [12, 2],
      [13, null],
    ]);
    // A linked but dismissed appointment shows nothing.
    expect(showRounds([{ id: 1, position: 0, appointmentId: 5 }], tasks)[0]!.shown).toBeNull();
  });

  it("the end must be after the start", () => {
    expect(endsBeforeStart("11:00:00", "10:00:00")).toBe(true);
    expect(endsBeforeStart("10:00:00", "10:00:00")).toBe(true);
    expect(endsBeforeStart("10:00:00", "10:01:00")).toBe(false);
    expect(endsBeforeStart(null, "10:00:00")).toBe(false);
    expect(endsBeforeStart("10:00:00", null)).toBe(false);
  });
});

describe("phase and the Termin card", () => {
  it("follows the appointment", () => {
    expect(phase(at(null), now)).toBe("none");
    expect(phase(at("2026-12-10"), now)).toBe("before");
    expect(phase(at("2026-12-08"), now)).toBe("after");
    expect(phase(at("2026-12-14", null, null, true), now)).toBe("after");
    const today = at("2026-12-09", "10:00", "11:00");
    expect(phase(today, now)).toBe("today");
    expect(phase(today, { day: now.day, time: "11:30" })).toBe("after");
    expect(countdown(today, now)).toBe("Heute");
    // Without an end it lasts an hour; an end before the start counts as none.
    expect(phase(at("2026-12-09", "08:30"), now)).toBe("today");
    expect(phase(at("2026-12-09", "07:30", "07:00"), now)).toBe("after");
    // All day: today until midnight.
    expect(phase(at("2026-12-09"), { day: now.day, time: "23:59" })).toBe("today");
    expect(endMinutes(at("2026-12-09", "23:30"))).toBe(24 * 60 + 30);
  });

  it("countdown, when, where, who and the links", () => {
    expect(countdown(at("2026-12-10"), now)).toBe("Morgen");
    expect(countdown(at("2026-12-12"), now)).toBe("in 3 Tagen");
    expect(countdown(at("2026-12-01"), now)).toBe("Vorbei");
    expect(countdown(at(null), now)).toBe("");
    expect(whenLabel(at("2026-12-09", "10:00", "11:00"), now.day)).toBe("Heute, 10:00 bis 11:00");
    expect(whenLabel(at("2026-12-16", "10:00", "11:00"), now.day)).toBe("Mi, 16. Dezember, 10:00 bis 11:00");
    expect(whenLabel(at("2026-12-13", "10:00", "09:00"), now.day)).toBe("So, 13. Dezember, 10:00");
    expect(whenLabel(at("2027-03-01"), now.day)).toBe("Mo, 1. März");
    expect(whenLabel(at(null), now.day)).toBe("");
    expect(whereLabel({ mode: "video", location: "https://teams.example/abc" })).toBe("Video, teams.example");
    expect(whereLabel({ mode: "video", location: "" })).toBe("Video");
    expect(whereLabel({ mode: "phone", location: "Frau Keller ruft an" })).toBe("Telefon, Frau Keller ruft an");
    expect(whereLabel({ mode: "site", location: "" })).toBe("Vor Ort");
    expect(whereLabel({ mode: "site", location: "Einsteinstraße 1, München" })).toBe("Einsteinstraße 1, München");
    expect(joinLink({ mode: "video", location: "https://teams.example/abc" })).toBe("https://teams.example/abc");
    expect(joinLink({ mode: "video", location: "javascript:alert(1)" })).toBe("");
    expect(joinLink({ mode: "phone", location: "https://teams.example/abc" })).toBe("");
    const route = new URL(routeLink({ mode: "site", location: "Einsteinstraße 1, München" }));
    expect(route.origin + route.pathname).toBe("https://www.google.com/maps/dir/");
    expect(Object.fromEntries(route.searchParams)).toEqual({
      api: "1",
      destination: "Einsteinstraße 1, München",
      travelmode: "transit",
    });
    expect(routeLink({ mode: "video", location: "x" })).toBe("");
    expect(routeLink({ mode: "site", location: "" })).toBe("");
    expect(whoLabel({ name: "Miriam Keller", role: "Talent Acquisition" })).toBe("Miriam Keller, Talent Acquisition");
    expect(whoLabel({ name: "Ada", role: "" })).toBe("Ada");
    expect(whoLabel(undefined)).toBe("");
  });
});

describe("Als Nächstes at the Gespräch step", () => {
  const round = (fields: Partial<NextInterviewInput["rounds"][number]> = {}) => ({
    id: 7,
    contactId: null,
    mode: "video" as const,
    location: "",
    ...at(null),
    ...fields,
  });
  const input = (fields: Partial<NextInterviewInput> = {}): NextInterviewInput => ({
    rounds: [round()],
    items: [
      { round: 7, kind: "question", selected: true, prepared: true },
      { round: 7, kind: "question", selected: true, prepared: false },
      { round: 7, kind: "question", selected: false, prepared: false },
      { round: 7, kind: "ask", selected: true, prepared: false },
      { round: 8, kind: "question", selected: true, prepared: false },
    ],
    contacts: [{ id: 3, name: "Ada" }],
    commuteMinutes: 25,
    ...fields,
  });

  it("asks for the date, then prepares, attends and looks back", () => {
    expect(nextInterview(input(), now)).toMatchObject({
      phase: "none",
      title: "Wann ist das Gespräch?",
      when: "",
      sub: "Trag den Termin ein. jobklick plant dann die Vorbereitung und erinnert dich rechtzeitig.",
    });
    const before = nextInterview(input({ rounds: [round({ date: "2026-12-12", start: "10:00" })] }), now);
    expect(before).toMatchObject({ phase: "before", title: "Gespräch vorbereiten", when: "Sa, 12. Dezember, 10:00" });
    expect(before.sub).toBe(
      "1 von 2 Antworten vorbereitet. jobklick hat die wahrscheinlichen Fragen aus der Anzeige abgeleitet.",
    );
    expect(nextInterview(input({ items: [], rounds: [round({ date: "2026-12-12" })] }), now).sub).toBe(
      "Leg dir Antworten auf die wahrscheinlichen Fragen zurecht.",
    );
    const after = nextInterview(input({ rounds: [round({ date: "2026-12-08" })] }), now);
    expect(after).toMatchObject({
      phase: "after",
      when: "Gestern",
      title: "Wie lief’s?",
      sub: "Halte es kurz fest, solange es frisch ist.",
    });
  });

  it("on the day: who, the link or the route, the travel time on site; the latest round counts", () => {
    const video = nextInterview(
      input({ rounds: [round({ date: now.day, start: "10:00", contactId: 3, location: "https://teams.example/x" })] }),
      now,
    );
    expect(video).toMatchObject({
      phase: "today",
      title: "Gespräch mit Ada",
      when: "Heute, 10:00",
      sub: "Video-Gespräch. Dein Spickzettel ist bereit.",
      link: "https://teams.example/x",
      route: "",
    });
    const site = nextInterview(
      input({ rounds: [round(), round({ id: 8, date: now.day, mode: "site", location: "Hauptstr. 1" })] }),
      now,
    );
    expect(site).toMatchObject({
      title: "Gespräch heute",
      sub: "Vor Ort in Hauptstr. 1. Plane 25 Minuten Anfahrt ein.",
      link: "",
    });
    expect(site.route).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\//);
    expect(
      nextInterview(input({ commuteMinutes: null, rounds: [round({ date: now.day, mode: "site" })] }), now).sub,
    ).toBe("Vor Ort.");
    expect(nextInterview(input({ rounds: [round({ date: now.day, mode: "phone" })] }), now).sub).toBe(
      "Telefongespräch. Dein Spickzettel ist bereit.",
    );
  });
});

describe("Spickzettel and Beleg", () => {
  const skill = (name: string, fields: Record<string, unknown> = {}) => ({
    name,
    have: false,
    partial: false,
    optional: false,
    matched: [] as string[],
    ai: null as { evidence: string } | null,
    source: null as unknown,
    ...fields,
  });
  const groups = [
    {
      label: "Technologien",
      inline: false,
      skills: [
        skill("Docker", { have: true, matched: ["Docker"] }),
        skill("Python", { have: true, matched: ["Python"] }),
        skill("Go"),
        skill("SQL", {
          have: true,
          ai: { evidence: "Datenbankprojekt im Praktikum" },
          source: { kind: "skills" },
        }),
        skill("Rust", { have: true, optional: true, matched: ["Rust"] }),
        skill("Kafka", { partial: true, matched: ["Kafka Streams"] }),
      ],
    },
    { label: "Sprachen", inline: true, skills: [skill("Deutsch", { have: true })] },
  ] as unknown as Passung["groups"];

  it("the strongest evidences: covered required points, AI-quoted first", () => {
    const strongest = strongestEvidence(groups);
    expect(strongest.map((item) => item.name)).toEqual(["SQL", "Docker", "Python"]);
    expect(strongest[0]).toEqual({ name: "SQL", evidence: "Datenbankprojekt im Praktikum", source: "Bewerberprofil" });
    expect(strongest[1]).toEqual({ name: "Docker", evidence: "", source: "" });
    expect(openGaps({ missing: ["Go", "a", "b", "c", "d", "e", "f"] } as unknown as Passung["fit"])).toEqual([
      "Go",
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    expect(openGaps(null)).toEqual([]);
  });

  it("Beleg aus deinem Profil: only for a requirement the profile backs", () => {
    expect(evidenceFor(groups, "sql")).toMatchObject({ name: "SQL", evidence: "Datenbankprojekt im Praktikum" });
    expect(evidenceFor(groups, "Kafka")).toEqual({ name: "Kafka", evidence: "Kafka Streams", source: "Skills" });
    expect(evidenceFor(groups, "Go")).toBeNull();
    expect(evidenceFor(groups, "Kubernetes")).toBeNull();
    expect(evidenceFor(groups, "")).toBeNull();
  });
});
