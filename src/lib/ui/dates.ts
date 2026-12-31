// The app's one date style: "12.10.2026", "12.10.2026, 14:30". Always Berlin time
// (brief rule 11), so the server render and the browser agree.
const ZONE = "Europe/Berlin";
const date = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: ZONE });
const dateTime = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ZONE,
});

export const formatDate = (value: Date): string => date.format(value);
export const formatDateTime = (value: Date): string => dateTime.format(value);

const longDay = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: ZONE });

/** A calendar day ("YYYY-MM-DD") as "Donnerstag, 3. Dezember" (Start's date line). */
export const formatLongDay = (day: string): string => longDay.format(new Date(`${day}T12:00:00Z`));
