// Calendar boundaries of the weekly free tokens on the shared key: the week starts Monday 00:00
// in Europe/Berlin.
const ZONE = "Europe/Berlin";

const wallClock = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** Berlin's UTC offset at `instant`, in milliseconds. */
function offset(instant: number): number {
  const parts = Object.fromEntries(wallClock.formatToParts(instant).map((part) => [part.type, Number(part.value)]));
  const local = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return local - Math.floor(instant / 1000) * 1000;
}

/** `YYYY-MM-DD` of the Monday of `now`'s week in Europe/Berlin. */
export function weekStart(now = new Date()): string {
  const today = now.toLocaleDateString("sv-SE", { timeZone: ZONE });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** The instant a calendar day (`YYYY-MM-DD`) starts in Berlin. */
export function berlinMidnight(day: string): Date {
  const wall = new Date(`${day}T00:00:00Z`).getTime();
  // Berlin midnight is `wall` minus the offset that holds at that instant (it differs across a DST change).
  return new Date(wall - offset(wall - offset(wall)));
}

/** When the allowance of the week starting `period` is full again: the next Monday 00:00 in Berlin. */
export function resetsAt(period: string): Date {
  const monday = new Date(`${period}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() + 7);
  return berlinMidnight(monday.toISOString().slice(0, 10));
}
