// The notes' relative dates: "heute", "gestern", "vor 5 Tagen", older
// ones as "29.10.". Calendar days in Berlin (brief rule 11), so the server render and the browser agree.
const ZONE = "Europe/Berlin";
const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", timeZone: ZONE });

/** The Berlin calendar day of `at` as "YYYY-MM-DD". */
export function berlinDay(at: Date): string {
  return at.toLocaleDateString("sv-SE", { timeZone: ZONE });
}

/** Whole calendar days from `at` to `today` ("YYYY-MM-DD"). */
function daysBefore(at: Date, today: string): number {
  const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
  return Math.round((utc(today) - utc(berlinDay(at))) / 86_400_000);
}

/** "heute", "gestern", "vor N Tagen" within a week, else "29.10.". */
export function relativeDay(at: Date, today: string): string {
  const days = daysBefore(at, today);
  if (days <= 0) return "heute";
  if (days === 1) return "gestern";
  return days < 7 ? `vor ${days} Tagen` : dayMonth.format(at);
}
