// Formatting for the admin lists: German dates in Berlin time and numbers with "." thousands separators.
const dateFormat = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  dateStyle: "medium",
  timeStyle: "short",
});

export function dateTime(value: Date | string | null | undefined): string {
  return value ? dateFormat.format(new Date(value)) : "–";
}

export function number(value: number): string {
  return value.toLocaleString("de-DE");
}
