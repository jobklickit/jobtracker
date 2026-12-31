// How an interview round is shown:
// where it stands in time, its "Wann" / "Wo" lines, the links, and the job page's "Als
// Nächstes" card at the Gespräch step. Pure functions over the server's values and Berlin's "now", so the server
// render, the browser and the calendar file agree.
import { MODE_LABELS } from "../../copy/interview.ts";
import type { InterviewMode } from "../../schemas/interview.ts";
import { relativeDay } from "../planner/present.ts";

export type Phase = "none" | "before" | "today" | "after";

/** Berlin's current day ("YYYY-MM-DD") and time ("HH:MM"). */
export interface Now {
  day: string;
  time: string;
}

/** What the rules read of a round. `start`/`end` are "HH:MM"; `date` is the appointment's day. */
export interface RoundTime {
  date: string | null;
  start: string | null;
  end: string | null;
  /** The appointment task was ticked off. */
  completed: boolean;
}

export interface RoundPlace {
  mode: InterviewMode;
  location: string;
}

const MONTHS = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];
const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** When the appointment ends, in minutes after its day's midnight (may pass 24:00): the end time if it is after the
 *  start, else an hour after the start. Null without a start time. */
export function endMinutes(round: RoundTime): number | null {
  if (!round.date || !round.start) return null;
  const start = minutes(round.start);
  const end = round.end === null ? null : minutes(round.end);
  return end !== null && end > start ? end : start + 60;
}

/** none (no date), before, today (until it ended) or after (a past day, an ended or a ticked-off appointment). */
export function phase(round: RoundTime, now: Now): Phase {
  if (!round.date) return "none";
  if (round.completed || round.date < now.day) return "after";
  if (round.date > now.day) return "before";
  const end = endMinutes(round);
  return end !== null && minutes(now.time) >= end ? "after" : "today";
}

/** "Mi, 9. Dezember, 10:00 bis 11:00", "Heute, 10:00 bis 11:00"; the day alone without a time. */
export function whenLabel(round: RoundTime, today: string): string {
  if (!round.date) return "";
  const day = new Date(`${round.date}T12:00:00Z`);
  let label =
    round.date === today ? "Heute" : `${WEEKDAYS[day.getUTCDay()]}, ${day.getUTCDate()}. ${MONTHS[day.getUTCMonth()]}`;
  if (round.start) {
    label += `, ${round.start}`;
    if (round.end && minutes(round.end) > minutes(round.start)) label += ` bis ${round.end}`;
  }
  return label;
}

/** The Termin card's pill: "Morgen", "in 3 Tagen"; "Heute"; "Vorbei"; nothing without a date. */
export function countdown(round: RoundTime, now: Now): string {
  const current = phase(round, now);
  if (current === "before") return relativeDay(round.date, now.day);
  return current === "today" ? "Heute" : current === "after" ? "Vorbei" : "";
}

/** A video call's link, only http(s): it becomes a button's href. */
export function safeLink(value: string): string {
  return /^https?:\/\//i.test(value) ? value : "";
}

/** The Termin card's "Wo": the address on site (or "Vor Ort"), "Video, <host of the link>" or "Telefon, <who calls>". */
export function whereLabel(round: RoundPlace): string {
  const mode = MODE_LABELS[round.mode];
  if (round.mode === "site") return round.location || mode;
  const link = safeLink(round.location);
  let where = round.location;
  if (link)
    try {
      where = new URL(link).host;
    } catch {
      // not a parsable address: shown as typed
    }
  return where ? `${mode}, ${where}` : mode;
}

/** "Beitreten": the call's link (video, http(s) only). */
export function joinLink(round: RoundPlace): string {
  return round.mode === "video" ? safeLink(round.location) : "";
}

/** "Route öffnen": Google Maps directions to the address (on site), from wherever the phone is. */
export function routeLink(round: RoundPlace): string {
  if (round.mode !== "site" || !round.location) return "";
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: "1", destination: round.location, travelmode: "transit" })}`;
}

/** "Mit": "Name, Rolle". */
export function whoLabel(contact: { name: string; role: string } | null | undefined): string {
  return contact ? [contact.name, contact.role].filter(Boolean).join(", ") : "";
}

/** What the "Als Nächstes" card reads of the job's interview. */
export interface NextInterviewInput {
  rounds: readonly (RoundTime & RoundPlace & { id: number | null; contactId: number | null })[];
  items: readonly { round: number | null; kind: string; selected: boolean; prepared: boolean }[];
  contacts: readonly { id: number; name: string }[];
  /** The job's stored travel time ("Plane N Minuten Anfahrt ein."). */
  commuteMinutes: number | null;
}

export interface NextInterview {
  phase: Phase;
  title: string;
  when: string;
  sub: string;
  link: string;
  route: string;
}

/**
 * "Als Nächstes" at the Gespräch step: the latest round's appointment to enter, to prepare for, to attend or to look
 * back on. The round's own questions count (likely questions the user took).
 */
export function nextInterview(input: NextInterviewInput, now: Now): NextInterview {
  const current = input.rounds.at(-1)!;
  const stage = phase(current, now);
  const questions = input.items.filter(
    (item) => item.kind === "question" && item.selected && item.round === current.id,
  );
  const prepared = questions.filter((item) => item.prepared).length;
  const who = input.contacts.find((contact) => contact.id === current.contactId)?.name ?? "";
  let sub: string;
  if (stage === "today") {
    const minutes = current.mode === "site" ? input.commuteMinutes : null;
    sub = {
      site:
        `Vor Ort${current.location ? ` in ${current.location}` : ""}.` +
        (minutes ? ` Plane ${minutes} Minuten Anfahrt ein.` : ""),
      video: "Video-Gespräch. Dein Spickzettel ist bereit.",
      phone: "Telefongespräch. Dein Spickzettel ist bereit.",
    }[current.mode];
  } else
    sub = {
      none: "Trag den Termin ein. jobklick plant dann die Vorbereitung und erinnert dich rechtzeitig.",
      before: questions.length
        ? `${prepared} von ${questions.length} Antworten vorbereitet. jobklick hat die wahrscheinlichen ` +
          "Fragen aus der Anzeige abgeleitet."
        : "Leg dir Antworten auf die wahrscheinlichen Fragen zurecht.",
      after: "Halte es kurz fest, solange es frisch ist.",
    }[stage];
  return {
    phase: stage,
    title: {
      none: "Wann ist das Gespräch?",
      before: "Gespräch vorbereiten",
      today: who ? `Gespräch mit ${who}` : "Gespräch heute",
      after: "Wie lief’s?",
    }[stage],
    when:
      stage === "before" || stage === "today"
        ? whenLabel(current, now.day)
        : stage === "after"
          ? relativeDay(current.date, now.day)
          : "",
    sub,
    link: joinLink(current),
    route: routeLink(current),
  };
}
